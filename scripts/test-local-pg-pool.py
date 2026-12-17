"""Black-box stress test against a disposable PostgreSQL server on an isolated network."""
import os
from pathlib import Path
import secrets
import subprocess
import time

DOCKER = ['docker', '--context', 'desktop-linux']
ROOT = Path(__file__).resolve().parents[1]
NAME = 'ca-pool-test-' + secrets.token_hex(6)
ENV = {**os.environ, 'POSTGRES_PASSWORD': secrets.token_urlsafe(20), 'PGPASSWORD': secrets.token_urlsafe(20)}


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


def stress():
    fixture = (ROOT / 'voice-auth-backend/tests/local_pg_pool_probe.py').read_text()
    roles = ('studio-worker', 'studio-scheduler', 'historical-validation-worker', 'ea-invitation-worker', 'voice-auth')
    jobs = []
    try:
        for role in roles:
            cmd = [*DOCKER, 'run', '--pull=never', '--rm', '--platform=linux/amd64', '--network', NAME, '-i',
                   '-e', 'CORE_PG_POOL_SERVICE=' + role, '-e', 'PGPASSWORD', '--entrypoint', 'python',
                   'coreanalytics-' + role + ':pg-pool-local', '-u', '-c', fixture]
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
        stress()
        assert sql('SELECT count(*) FROM pool_probe;') == '1'
        print('PASS commit and rollback')
    finally:
        if subprocess.call([*DOCKER, 'inspect', NAME, '--type', 'container'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
            run('stop', '--time', '5', NAME)
        run('network', 'rm', NAME)
