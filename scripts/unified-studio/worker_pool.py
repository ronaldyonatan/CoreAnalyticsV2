"""Bounded local Docker worker pool. Only the existing host agent launches containers."""
import json
import logging
import time
from uuid import UUID

from local import HERE, ROOT, STATE, docker, sql
from scheduler_setup import SCHEDULER

LIMITS = {'studio-worker':2, 'historical-validation-worker':2, 'dataset-health-worker':2}
LABEL = 'local.coreanalytics.pool'
PREFIX = 'ca-local-pool-'


def configure(project, slot, tenant):
    for kind in LIMITS:
        svc = project['services'][kind]
        if svc['environment']['CA_SHARED_SLOT']!=slot.hex or svc['networks']!=['private']:
            raise RuntimeError('Invalid pool profile')
        svc['environment'].update(CA_POOL_KIND=kind,CA_POOL_TENANT=str(tenant))
        svc.update(profiles=['pool'],restart='no',labels={LABEL:kind})
        pipeline = kind=='studio-worker'
        script = '/app/pool_worker.py' if pipeline else '/opt/reader/pool_worker.py'
        mount = str(HERE/'pool_worker.py')+':'+script+':ro'
        if mount not in svc['volumes']:
            svc['volumes'].append(mount)
        if not pipeline:
            svc['entrypoint']=['python3',script]
            svc['command']=[]
        else:
            # Retain the native privilege-dropping entrypoint before launching Spark.
            svc['command']=['python',script]


def command(slot, kind, manifest, check=False, limit=None):
    if kind not in LIMITS:
        raise ValueError('Invalid worker')
    args = ['compose','-p','unified'+slot.hex,'-f',str(manifest),
            'run','--rm','--no-deps','--pull','never','-T']
    if kind=='studio-worker':
        for name in ('studio_dispatcher','studio_forensic_window_worker'):
            source = ROOT/'voice-auth-backend/app/services'/(name+'.py')
            args += ['-v',str(source)+':/app/app/services/'+name+'.py:ro']
        # Use the validation worker's own audit volume, read-only.
        services = json.loads(manifest.read_text())['services']
        audit = next(m for k in ('studio-worker','historical-validation-worker') for m in services[k]['volumes']
                     if ':/var/lib/coreanalytics/audit' in m)
        if audit.startswith('audit:'):
            audit = 'unified'+slot.hex+'_'+audit
        if not any(':/var/lib/coreanalytics/audit' in m for m in services[kind]['volumes']):
            args += ['-v',audit.split(':')[0]+':/var/lib/coreanalytics/audit:ro']
    if check:
        # Binding/measurement check only, never claims a job.
        args += ['-e','CA_QUOTA_BYTES=1']
    elif kind!='dataset-health-worker':
        if not isinstance(limit,int) or limit<=0:
            raise RuntimeError('Missing organization quota')
        args += ['-e','CA_QUOTA_BYTES='+str(limit)]
    if check:
        return args+[kind]+(['python','/app/pool_worker.py'] if kind=='studio-worker' else [])+['--check']
    return args+['-d','--name',PREFIX+slot.hex+'-'+kind,kind]


def check_workers(slot, manifest):
    for kind in LIMITS:
        if 'POOL_CHECK_OK' not in docker(*command(slot,kind,manifest,check=True)):
            raise RuntimeError('Worker preflight failed')


def adopt(slot,tenant):
    from shared import psql, write
    project = 'unified'+slot.hex
    manifest = STATE/project/'compose.json'
    config = json.loads(manifest.read_text())
    if all(config['services'][k].get('profiles')==['pool'] for k in LIMITS):
        return
    configure(config,slot,tenant)
    staged = manifest.with_name('pool-stage.json')
    write(staged,json.dumps(config))
    check_workers(slot,staged)
    # Never interrupt an active job. Stop only old steady-state worker services.
    if psql("""SELECT EXISTS(SELECT FROM ca_studio.job_run WHERE run_status IN ('QUEUED','RUNNING'))
      OR EXISTS(SELECT FROM ca_studio.historical_validation_setup WHERE status IN ('queued','checking'))
      OR EXISTS(SELECT FROM ca_studio.historical_validation_policy WHERE state='checking')
      OR EXISTS(SELECT FROM ca_studio.historical_validation_retired_candidate WHERE lease_expires_at>now())
      OR EXISTS(SELECT FROM ca_studio.dataset_health_scan WHERE token IS NOT NULL AND expires_at>now())""",
        'studio_'+slot.hex)!='f':
        raise RuntimeError('Retry cutover when workers idle')
    docker('compose','-p',project,'-f',str(manifest),'stop',*LIMITS)
    staged.replace(manifest)


def running():
    # Docker keeps the assignments across an agent restart. Unique names prevent
    # two concurrent containers for the same (slot, kind).
    names = docker('ps','-a','--filter','label='+LABEL,'--format','{{.Names}}').splitlines()
    return {name[len(PREFIX):] for name in names if name.startswith(PREFIX)}


def dispatch(requests, active, occupied, served, start):
    # Oldest successful attempt first, independently for each worker class.
    for kind,limit in LIMITS.items():
        available = limit-sum(name.endswith('-'+kind) for name in occupied)
        for slot in sorted(requests,key=lambda s:served.get((s,kind),(0,0))[0]):
            if available<=0:
                break
            stamp,kinds = requests[slot]
            if (slot not in active or kind not in kinds or slot+'-'+kind in occupied
                    or stamp<=served.get((slot,kind),(0,0))[1]):
                continue
            served[slot,kind]=(time.monotonic(),stamp)
            try:
                start(UUID(hex=slot),active[slot],kind)
            except Exception as exc:
                logging.warning('Worker start failed %s %s %s',slot[:8],kind,type(exc).__name__)
            available-=1


def storage_limit(slot, tenant):
    # Resolve afresh at each dispatch, not from the UI or an old usage sample.
    value = sql(f"""SELECT coalesce(p.gib,10) FROM ca_saas.studio_instance i
        JOIN ca_saas.organization o ON o.id=i.tenant
        LEFT JOIN LATERAL (SELECT gib FROM ca_saas.plan_history WHERE org_id=i.tenant
                           ORDER BY revision DESC LIMIT 1) p ON true
        WHERE i.slot='{slot}' AND i.tenant='{tenant}' AND i.state='ready' AND i.deployment='shared'""")
    return int(value)*1024**3


def launch(slot, tenant, kind):
    manifest = STATE/('unified'+slot.hex)/'compose.json'
    svc = json.loads(manifest.read_text())['services'][kind]
    env = svc['environment']
    if (svc.get('profiles')!=['pool'] or env.get('CA_POOL_TENANT')!=str(tenant)
            or env.get('CA_SHARED_SLOT')!=slot.hex or env.get('CA_POOL_KIND')!=kind):
        raise RuntimeError('Pool assignment changed')
    docker(*command(slot, kind, manifest, limit=storage_limit(slot,tenant)))
    logging.info('Worker dispatched %s %s',slot.hex[:8],kind)


def serve():
    served = {}
    while True:
        try:
            if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1':
                raise RuntimeError('Not in local mode')
            requests = json.loads(docker('exec',SCHEDULER,'python','-B','-c',"""
import json,time,pathlib
items={}
for path in pathlib.Path('/tmp').glob('work-*'):
    info=path.stat()
    if time.time()-info.st_mtime<40:
        kinds=json.loads(path.read_text())
        if kinds: items[path.name[5:]]=[info.st_mtime_ns,kinds]
print(json.dumps(items))
"""))
            if requests:
                active = {}
                for row in sql("""SELECT i.slot,i.tenant FROM ca_saas.studio_instance i
                        JOIN ca_saas.organization o ON o.id=i.tenant
                        WHERE i.state='ready' AND i.deployment='shared'""").splitlines():
                    slot, tenant = map(UUID,row.split('|'))
                    active[slot.hex]=tenant
                dispatch(requests,active,running(),served,launch)
            time.sleep(3)
        except Exception as exc:
            logging.warning('Worker pool waiting (%s)',type(exc).__name__)
            time.sleep(10)
