"""Verify the JDBC guard against an authorized local connection without data writes.

Run only against the explicitly selected, independently audited read-only
connection. Credentials are passed through private process pipes, never printed.
"""
import argparse
import subprocess
import tempfile
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND = 'coreanalyticsv2-voice-auth-1'
WORKER = 'coreanalyticsv2-studio-worker-1'

GET_TARGET = r'''
import json, sys
from app.routes.c1_studio_native_connections_api import runtime_call, _runtime_body, _source_policy
from app.routes.studio_connections_api import _target
from app.connectors.sqlserver import validate_target
actor, connection = sys.argv[1:]
record = runtime_call(actor, 'SOURCE_TARGET', connection)
if record.get('success') is not True:
    raise SystemExit(1)
target = _target(_runtime_body(record, connection))
with _source_policy():
    host, address = validate_target(target)
print(json.dumps({'host':host,'address':address,'port':target.port,'database':target.database,
    'username':target.username,'password':target.password,'encrypt':target.encrypt,
    'trust':target.trust_server_certificate,'timeout':target.timeout}))
'''

SPARK_CHECK = r'''
import json, os, sys
from pyspark.sql import SparkSession
target=json.load(sys.stdin)
guard=sys.argv[1]
jdbc=os.environ['STUDIO_SQLSERVER_JDBC_JAR']
os.environ['SPARK_LOCAL_IP']='127.0.0.1'
escape=lambda s:'{'+s.replace('}','}}')+'}'
address=target['address']
if ':' in address: address='['+address+']'
url=('jdbc:sqlserver://'+address+':'+str(target['port'])+';databaseName='+escape(target['database'])
    +';encrypt='+str(target['encrypt']).lower()+';trustServerCertificate='+str(target['trust']).lower()
    +';hostNameInCertificate='+escape(target['host'])+';loginTimeout='+str(target['timeout']))
spark=(SparkSession.builder.master('local[1]').appName('CoreAnalytics read-only JDBC check')
    .config('spark.ui.enabled','false').config('spark.jars',guard+','+jdbc).getOrCreate())
try:
    queries=['SELECT 1 AS value', 'SELECT a.id AS value FROM (SELECT 1 AS id) a JOIN (SELECT 1 AS id) b ON a.id=b.id']
    for query in queries:
        result=(spark.read.format('jdbc').option('url',url)
            .option('driver','com.coreanalytics.jdbc.GuardedSqlServerDriver')
            .option('user',target['username']).option('password',target['password'])
            .option('coreanalyticsExecutionLogin',target['username'])
            .option('coreanalyticsIdentityMode','connection')
            .option('dbtable','('+query+') AS ca_source').load().collect())
        if len(result)!=1 or result[0].value!=1: raise ValueError('unexpected result')
    print('SQL Server: SELECT dan JOIN JDBC baca-saja berhasil')
finally:
    spark.stop()
'''


def run(command, *, data=None, timeout=60):
    result = subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        raise RuntimeError('LOCAL_JDBC_TEST_FAILED')
    return result.stdout


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--actor', required=True, type=uuid.UUID)
    parser.add_argument('--connection', required=True, type=uuid.UUID)
    args = parser.parse_args()
    if run(['docker', 'context', 'show']).strip() != b'desktop-linux':
        raise RuntimeError('LOCAL_DOCKER_CONTEXT_REQUIRED')
    remote = '/tmp/coreanalytics-jdbc-check-' + uuid.uuid4().hex + '.jar'
    with tempfile.TemporaryDirectory(prefix='coreanalytics-jdbc-check-') as folder:
        build = Path(folder) / 'classes'
        build.mkdir()
        jar = Path(folder) / 'guard.jar'
        run(['javac', '--release', '11', '-d', str(build), str(ROOT / 'src/main/java/com/coreanalytics/jdbc/GuardedSqlServerDriver.java')])
        run(['jar', 'cf', str(jar), '-C', str(build), '.'])
        target = run(['docker', 'exec', BACKEND, 'python', '-c', GET_TARGET, str(args.actor), str(args.connection)])
        try:
            run(['docker', 'cp', str(jar), WORKER + ':' + remote])
            result = run(['docker', 'exec', '-i', WORKER, 'python', '-c', SPARK_CHECK, remote], data=target, timeout=90)
            if result.strip() != b'SQL Server: SELECT dan JOIN JDBC baca-saja berhasil':
                raise RuntimeError('LOCAL_JDBC_TEST_INVALID_RESPONSE')
            print(result.decode().strip())
        finally:
            subprocess.run(['docker', 'exec', WORKER, 'rm', '-f', remote], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        raise SystemExit('Pengujian JDBC lokal gagal; tidak ada rincian kredensial yang ditampilkan.') from None
