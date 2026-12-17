"""Black-box stress test against a disposable PostgreSQL server on an isolated network."""
import os
from pathlib import Path
import secrets
import tempfile
import subprocess
import time

DOCKER = ['docker', '--context', 'desktop-linux']
ROOT = Path(__file__).resolve().parents[1]
NAME = 'ca-pool-test-' + secrets.token_hex(6)
ENV = {**os.environ, 'POSTGRES_PASSWORD': secrets.token_urlsafe(20), 'PGPASSWORD': secrets.token_urlsafe(20)}
TLS = os.getenv('TEST_RELEASE_TLS') == '1'


def run(*args, data=None):
    return subprocess.run([*DOCKER, *args], text=True, check=True, input=data, env=ENV,
                          stdout=subprocess.PIPE, timeout=120).stdout


def sql(statement):
    return run('exec', '-i', NAME, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
               '-d', 'coreanalytics', data=statement).strip()


def start():
    run('run', '--pull=never', '-d', '--rm', '--name', NAME, '--network', NAME,
        '--network-alias', 'postgres-db', '--tmpfs', '/var/lib/postgresql/data',
        '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=coreanalytics', 'postgres:16')
    for _ in range(60):
        if subprocess.call([*DOCKER, 'exec', NAME, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres',
                            '-d', 'coreanalytics'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
            break
        time.sleep(.4)
    else:
        raise RuntimeError('Test database startup timeout')
    password = ENV['PGPASSWORD']
    sql(f"""
        CREATE ROLE coreanalytics_app LOGIN PASSWORD '{password}';
        CREATE ROLE coreanalytics_pipeline_worker LOGIN PASSWORD '{password}' CONNECTION LIMIT 20;
        ALTER DATABASE coreanalytics CONNECTION LIMIT 30;
        ALTER ROLE coreanalytics_pipeline_worker SET idle_session_timeout='10min';
        ALTER ROLE coreanalytics_pipeline_worker SET idle_in_transaction_session_timeout='5min';
        CREATE TABLE pool_probe(i integer);
        GRANT SELECT,INSERT ON pool_probe TO coreanalytics_app;
    """)


def configure_tls(directory):
    cert = Path(directory)/'server.crt'
    key = Path(directory)/'server.key'
    subprocess.run(['openssl','req','-new','-x509','-nodes','-newkey','rsa:2048','-days','1',
                    '-subj','/CN=postgres-db','-keyout',str(key),'-out',str(cert)],
                   check=True, stderr=subprocess.DEVNULL)
    for path in (cert,key):
        run('cp', str(path), NAME+':/tmp/'+path.name)
    run('exec', NAME, 'chown','postgres:postgres','/tmp/server.key','/tmp/server.crt')
    run('exec', NAME, 'chmod','600','/tmp/server.key')
    sql("""ALTER SYSTEM SET ssl_cert_file='/tmp/server.crt';
           ALTER SYSTEM SET ssl_key_file='/tmp/server.key';
           ALTER SYSTEM SET ssl=on;
           SELECT pg_reload_conf();""")
    assert sql('SHOW ssl;')=='on'
    return ['-v',str(cert)+':/tmp/ca.crt:ro','-e','CORE_PG_POOL_PROFILE=production']


def stress(flags):
    fixture = (ROOT / 'voice-auth-backend/tests/local_pg_pool_probe.py').read_text()
    roles = ('studio-worker', 'studio-scheduler', 'historical-validation-worker', 'ea-invitation-worker', 'voice-auth')
    if TLS:
        # Exercise the SSH installer's real API probe against the isolated database.
        ENV['CORE_IDENTITY_PG_PASSWORD'] = ENV['PGPASSWORD']
        for service in ('voice-auth','ea-invitation-worker'):
            print(run('run','--pull=never','--rm','--platform=linux/amd64','--network',NAME,'-i',*flags,
                '-e','CORE_PG_POOL_SERVICE='+service,'-e','CORE_IDENTITY_PG_PASSWORD',
                '-e','CORE_IDENTITY_PG_HOST=postgres-db','-e','CORE_IDENTITY_PG_PORT=5432',
                '-e','CORE_IDENTITY_PG_SSLROOTCERT=/tmp/ca.crt','-e','CORE_API_URL=https://fixture.invalid',
                '-e','BEAM_X_CONNECTION=fixture','-e','BEAM_X_TOKEN=fixture',
                '-e','C1_STUDIO_NATIVE_CONNECTIONS_ENABLED=YES_LOCAL_ONLY','-e','STUDIO_PARQUET_STORAGE=oss',
                '-e','STUDIO_OSS_CANDIDATES=1','-e','STUDIO_PARQUET_OSS_BUCKET=fixture',
                '-e','STUDIO_PARQUET_OSS_PREFIX=fixture/parquet',
                '-e','STUDIO_PARQUET_OSS_ENDPOINT=https://oss-ap-southeast-5.aliyuncs.com',
                '-e','STUDIO_HISTORICAL_MODE=oss','-e','STUDIO_DATASET_REFRESH=oss','-e','STUDIO_FORENSIC_WINDOWS=oss',
                '--entrypoint','python','coreanalytics-windows-studio-api:candidate','-',
                data=(ROOT/'scripts/probe-134-windows.py').read_text()).strip())
    jobs = []
    try:
        for role in roles:
            repo = {'voice-auth':'studio-api','ea-invitation-worker':'studio-api',
                    'historical-validation-worker':'parquet-reader'}.get(role,'studio-worker')
            image = 'coreanalytics-windows-'+repo+':candidate' if TLS else 'coreanalytics-'+role+':pg-pool-local'
            cmd = [*DOCKER, 'run', '--pull=never', '--rm', '--platform=linux/amd64', '--network', NAME, '-i',
                   '-e', 'CORE_PG_POOL_SERVICE=' + role, '-e', 'PGPASSWORD', '--entrypoint', 'python',
                   *flags, image, '-u', '-c', fixture]
            jobs.append(subprocess.Popen(cmd, env=ENV, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE))
        for job in jobs:
            line = job.stdout.readline().strip()
            print(line, flush=True)
            if not line.startswith('READY'):
                raise RuntimeError('Pool test failed before saturation')
        # Exclude the temporary administrator observer from application counts.
        result = sql("""SELECT count(*), count(*) FILTER (WHERE usename='coreanalytics_pipeline_worker'),
                         count(*) FILTER (WHERE state LIKE 'idle in transaction%')
                         FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();""")
        assert result == '22|12|0', result
        print('PASS concurrent clients 22, worker role 12, idle transactions 0', flush=True)
        for job in jobs:
            job.stdin.write('release\n')
            job.stdin.flush()
        for job in jobs:
            output, _ = job.communicate(timeout=50)
            print(output.strip(), flush=True)
            if job.returncode:
                raise RuntimeError('Pool test failed')
    finally:
        for job in jobs:
            if job.poll() is None:
                job.stdin.close()
                job.wait(timeout=50)


if __name__ == '__main__':
    run('network', 'create', '--internal', NAME)
    try:
        start()
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            stress(configure_tls(tmp) if TLS else [])
        assert sql('SELECT count(*) FROM pool_probe;') == '1'
        print('PASS commit and rollback')
    finally:
        if subprocess.call([*DOCKER, 'inspect', NAME, '--type', 'container'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
            run('stop', '--time', '5', NAME)
        run('network', 'rm', NAME)
