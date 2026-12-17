"""Install bounded pools on the existing Docker Desktop stack only.

Run with 'build', then 'apply'. 'restore' reuses the exact pre-pool images.
Only the listed connection adapters and the pinned wheel enter build contexts.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.release-backups/pg-pool-local'
SERVICES = ROOT / 'voice-auth-backend/app/services'
HISTORY = 'historical-validation-worker'
MODULES = {
    'voice-auth': ['identity_pg_connection', 'identity_pg_repository', 'management_pg_read_repository'],
    'studio-worker': ['studio_native_pipeline_worker_main'],
    'studio-scheduler': ['studio_native_scheduler_worker'],
    'ea-invitation-worker': ['identity_pg_connection'],
    HISTORY: ['historical_validation_main'],
}
DOCKER = ['docker', '--context', 'desktop-linux']
WHEEL = 'psycopg_pool-3.3.0-py3-none-any.whl'
SHA256 = '2e44329155c410b5e8666372db44276a8b1ebd8c90f1c3026ebba40d4bc81063'


def docker(*args, content=None, env=None):
    return subprocess.check_output([*DOCKER, *args], cwd=ROOT, env=env, input=content, text=True)


def db(sql):
    return docker('exec', '-i', 'postgres-db', 'sh', '-c',
                  'PGPASSWORD="$POSTGRES_PASSWORD" psql -qXAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics',
                  content=sql).strip()


def tag(service, original=False):
    return 'coreanalytics-' + service + (':pre-pool-local' if original else ':pg-pool-local')


def container(service):
    return 'coreanalyticsv2-' + service + '-1'


def config():
    containers = json.loads(docker('inspect', *(container(s) for s in MODULES)))
    instances = dict(zip(MODULES, containers, strict=True))
    for name, obj in instances.items():
        values = dict(s.split('=', 1) for s in obj['Config']['Env'])
        prefix = 'CORE_IDENTITY_PG' if name in ('voice-auth', 'ea-invitation-worker') else 'C1_PIPELINE_WORKER'
        if (values.get(prefix + '_HOST') != 'postgres-db' or values.get(prefix + '_PORT') != '5432'
                or values.get('STUDIO_PARQUET_STORAGE', 'local') != 'local'
                or values.get('CORE_IDENTITY_PG_DATABASE', 'coreanalytics') != 'coreanalytics'
                or obj['Config']['Labels']['com.docker.compose.project'] != 'coreanalyticsv2'):
            raise ValueError('Expected local profile for ' + name)
    return instances


def source(name, module):
    # Older local layers intentionally retain older password reset and local-only
    # storage code. Carry just the connection change across, without upgrading them.
    filename = module + '.py'
    local = name == HISTORY
    base = ROOT / 'data-studio-worker/reader' if local else SERVICES
    path = filename if local else 'app/services/' + filename
    active = docker('exec', container(name), 'cat', path)
    updated = (base / filename).read_text()
    if active == updated:
        return updated
    if module == 'identity_pg_connection':
        if active[active.index('    user = os.getenv') :].replace('psycopg.connect(', 'pg_connect(') != updated[updated.index('    user = os.getenv') :]:
            raise ValueError('Unexpected connection settings')
        return updated
    if local:
        start = updated.index("    if os.getenv('CORE_PG_POOL_SERVICE'):")
        end = updated.index('    storage = None', start)
        patched = active.replace('    import psycopg\n', updated[start:end]).replace('psycopg.connect(**options)', 'connect(**options)')
        if 'from core_pg_pool import connect' not in patched or 'lambda: connect(**options)' not in patched:
            raise ValueError('Unexpected history adapter')
        return patched
    patched = active.replace('import psycopg\n', 'from app.services.core_pg_pool import connect as pg_connect\n').replace('psycopg.connect(', 'pg_connect(')
    if 'pg_connect(' not in patched:
        raise ValueError('Unexpected connection adapter ' + module)
    if module == 'identity_pg_repository':
        if patched.split('def _uuid(')[0] != updated.split('def _uuid(')[0]:
            raise ValueError('Unexpected identity connection profile')
        return patched
    if module == 'studio_native_pipeline_worker_main':
        if patched.split('def main():')[0] != updated.split('def main():')[0]:
            raise ValueError('Unexpected pipeline configuration')
        return patched
    if patched != updated:
        raise ValueError('Unexpected adapter drift for ' + module)
    return updated


def build(instances):
    wheel = CACHE / WHEEL
    if not wheel.exists():
        subprocess.run([sys.executable, '-m', 'pip', 'download', '--only-binary=:all:', '--no-deps',
                        '--dest', str(CACHE), 'psycopg-pool==3.3.0'], check=True)
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != SHA256:
        raise ValueError('Unexpected psycopg-pool wheel')
    for name, obj in instances.items():
        if obj['Config']['Image'] != tag(name):
            docker('tag', obj['Image'], tag(name, True))
        base = tag(name, True)
        platform = docker('image', 'inspect', base, '--format', '{{.Os}}/{{.Architecture}}').strip()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / WHEEL).write_bytes(wheel.read_bytes())
            (path / 'core_pg_pool.py').write_bytes((SERVICES / 'core_pg_pool.py').read_bytes())
            for module in MODULES[name]:
                (path / (module + '.py')).write_text(source(name, module))
            target = '/opt/reader/' if name == HISTORY else '/app/app/services/'
            (path / 'Dockerfile').write_text(f"""FROM {base}
COPY {WHEEL} /tmp/
RUN python -m pip install --no-cache-dir --no-index /tmp/{WHEEL} && python -c 'from psycopg_pool import ConnectionPool'
COPY --chmod=644 *.py {target}
""")
            docker('build', '--platform', platform, '--network', 'none', '--pull=false', '-q', '-t', tag(name), str(path))
            print('Built', tag(name), flush=True)


def compose(instances, restore):
    data = {name: {'image': tag(name, restore), 'environment': {} if restore else {'CORE_PG_POOL_SERVICE': name}}
            for name in MODULES}
    # Preserve the older scheduler's environment when using today's Compose file.
    scheduler = 'studio-scheduler'
    values = dict(v.split('=', 1) for v in instances[scheduler]['Config']['Env'])
    old_settings = CACHE / 'scheduler.yml'
    keys = ('CORE_STUDIO_UID','CORE_STUDIO_GID','CORE_STUDIO_RUNTIME_ROLE',
            'C1_PIPELINE_WORKER_HOST','C1_PIPELINE_WORKER_PORT','C1_PIPELINE_WORKER_ENABLED',
            'C1_PIPELINE_DIRECT_SOURCES','C1_SCHEDULER_ENABLED','C1_PIPELINE_WORKER_SSLROOTCERT',
            'C1_STUDIO_CONNECTION_VAULT_KEY_FILE','STUDIO_BATCH_STORAGE_ROOT',
            'STUDIO_SQL_ALLOW_PRIVATE','STUDIO_PARQUET_STORAGE')
    scheduler_env = {k: values[k] for k in keys if k in values}
    scheduler_env.update(data[scheduler]['environment'])
    old_settings.write_text('services:\n  studio-scheduler:\n    environment: !override '
                            + json.dumps(scheduler_env) + '\n')
    overlay = CACHE / ('restore.json' if restore else 'compose.json')
    overlay.write_text(json.dumps({'services': data}, indent=2))
    files = ['docker-compose.native.yml', '.env.voice-dns.yml', 'docker-compose.historical-validation.local.yml',
             '.release-backups/forensic-windows-local/compose.json', str(overlay)]
    files.append(str(old_settings))
    cmd = ['compose', '-p', 'coreanalyticsv2', '--env-file', 'studio-compose.env']
    for f in files:
        cmd += ['-f', f]
    paths = {item['Destination']: item['Source'] for item in instances[HISTORY]['Mounts']}
    env = dict(os.environ, STUDIO_HISTORICAL_AUDIT_HOST_PATH=paths['/var/lib/coreanalytics/audit'],
               STUDIO_HISTORICAL_SCRATCH_HOST_PATH=paths['/tmp'])
    spec = json.loads(docker(*cmd, 'config', '--format', 'json', env=env))['services']
    for name, obj in instances.items():
        actual = dict(s.split('=', 1) for s in obj['Config']['Env'])
        planned = spec[name]
        diff = [k for k, v in planned['environment'].items() if k != 'CORE_PG_POOL_SERVICE' and actual.get(k) != v]
        if diff:
            raise ValueError('Unexpected local setting changes: ' + name + ' ' + ','.join(diff))
        for vol in planned['volumes']:
            if vol['type'] == 'bind' and not any(item['Source'].removeprefix('/host_mnt') == vol['source'] and item['Destination'] == vol['target']
                                                 for item in obj['Mounts']):
                raise ValueError('Unexpected volume change for ' + name)
    return cmd, env


def status(instances):
    limits = runpy.run_path(str(SERVICES / 'core_pg_pool.py'))['LIMITS']
    clients = db("""SELECT host(client_addr), count(*), count(*) FILTER (WHERE state='active'),
                           count(*) FILTER (WHERE state='idle'),
                           count(*) FILTER (WHERE state LIKE 'idle in transaction%')
                    FROM pg_stat_activity
                    WHERE datname=current_database() AND backend_type='client backend'
                          AND pid<>pg_backend_pid() GROUP BY client_addr""")
    by_ip = {ip: list(map(int, counts)) for ip, *counts in
             (row.split('|') for row in clients.splitlines())}
    print(f"{'Local service':31} {'Open':>4} {'Max':>4} {'Active':>6} {'Idle':>4} {'Idle TX':>7}   Status")
    total = bound = 0
    for name, obj in instances.items():
        net = obj['NetworkSettings']['Networks'].get('coreanalyticsv2_default', {})
        ip = net.get('IPAddress')
        count, active, idle, tx = by_ip.get(ip or '-', (0, 0, 0, 0))
        enabled = 'CORE_PG_POOL_SERVICE=' + name in obj['Config']['Env']
        capacity = limits[name] if enabled else '-'
        state = obj['State']['Status'] if enabled else 'pool off'
        print(f"{name:31} {count:4} {capacity:>4} {active:6} {idle:4} {tx:7}   {state}")
        total += count
        if enabled:
            bound += limits[name]
    print(f"{'Total':31} {total:4} {bound:4}")
    print('Other sessions on coreanalytics:', sum(v[0] for v in by_ip.values()) - total)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('check', 'build', 'apply', 'restore', 'status'))
    action = parser.parse_args().action
    instances = config()
    if action == 'status':
        status(instances)
        return
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    cmd, env = compose(instances, action == 'restore')
    if action == 'build':
        build(instances)
    elif action in ('apply', 'restore'):
        if db("""SELECT (SELECT count(*) FROM ca_studio.job_run WHERE run_status IN ('QUEUED','RUNNING'))
                        + (SELECT count(*) FROM ca_studio.historical_validation_policy WHERE lease_expires_at > now())
                        + (SELECT count(*) FROM ca_studio.historical_validation_setup WHERE lease_expires_at > now())
                        + (SELECT count(*) FROM ca_ea.meeting_invitation WHERE state in ('sending','pending'));""") != '0':
            raise RuntimeError('Local jobs still active')
        docker(*cmd, 'up', '-d', '--no-deps', '--pull', 'never', *MODULES, env=env)
    print('Local pool', action, 'OK')


if __name__ == '__main__':
    main()
