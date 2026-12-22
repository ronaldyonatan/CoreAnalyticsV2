"""End-to-end exercise for check-scheduler.py --workers, temporary cluster only."""
from unittest.mock import patch
import time
import json
import secrets
from uuid import UUID, uuid4

import shared
import worker_pool as pool
from local import service_templates,docker


def manifest(folder, slot, tenant, password):
    path = folder/('unified'+slot.hex)
    for name in ('progress','parquet','audit'):
        (path/name).mkdir()
        (path/name).chmod(0o777)  # private temporary parent, writable by container UID 185
    vault = path/'vault.key'
    vault.write_text(secrets.token_hex(32))
    vault.chmod(0o644)
    services = service_templates(slot,path,{'coreanalytics_pipeline_worker':password},list(pool.LIMITS))
    project = dict(services=services)
    shared.configure_workers(project,slot,tenant,path/'progress',folder/'pg-ca.crt')
    for service in services.values():
        service['volumes']=[str(path/m.split(':')[0])+m[m.index(':'):] if m.startswith(('parquet:','audit:'))
                            else m for m in service['volumes'] if not m.startswith('audit:')]
        if 'tmpfs' in service:
            service['tmpfs'].append('/var/lib/coreanalytics/audit:mode=0700,uid=185,gid=185')
    services['studio-worker']['volumes'].append(str(path/'audit')+':/var/lib/coreanalytics/audit:ro')
    project['networks']={'private':{'external':True,'name':shared.PG+'-'+slot.hex}}
    file = path/'compose.json'
    file.write_text(json.dumps(project))
    return file


def exercise_workers(folder,profiles,worker_keys,run,prelude,stack):
    assert shared.PG.startswith('ca-qa5c-')
    a,b=profiles
    owners={key:UUID(p['tenant']) for key,p in profiles.items()}
    files = {}
    for slot,tenant in owners.items():
        network = shared.PG+'-'+slot
        docker('network','create','--internal',network)
        stack.callback(docker,'network','rm',network)
        docker('network','connect','--alias','postgres-db',network,shared.PG)
        stack.callback(docker,'network','disconnect',network,shared.PG)
        files[slot]=manifest(folder,UUID(slot),tenant,worker_keys[slot])
        graph=dict(sources=[dict(id='src',kind='fixed',columns=['marker'],rows=[[slot]])],nodes=[],
                   outputs=[dict(id='out',name='Result',input=dict(node='src',port='main'))])
        doc=dict(nodes=[dict(type='pipeline',id=n,position=dict(x=0,y=0),data=dict(label=n))
                        for n in ('src','out')],edges=[],graph=graph)
        shared.psql(f"""UPDATE ca_studio.object_document SET document=jsonb_set(document,'{{definition}}','{json.dumps(doc)}'::jsonb);
            UPDATE ca_studio.job_run SET run_status='CANCELLED' WHERE run_id=(
                SELECT run_id FROM ca_studio.job_run ORDER BY submitted_at DESC LIMIT 1);
            """,'studio_'+slot)
    def turn(slot,kind,limit=10*1024**3):
        cmd=pool.command(UUID(slot),kind,files[slot],limit=limit)
        cmd.remove('-d')
        result=docker(*cmd)
        assert 'POOL_TURN_COMPLETE' in result
    hints = json.loads(run(prelude+"""
items={}
for slot,profile in profiles.items():
    s.poll(slot,profile)
    path=s.Path('/tmp/work-'+slot)
    items[slot]=[path.stat().st_mtime_ns,json.loads(path.read_text())]
print(json.dumps(items))
"""))
    assert sorted(hints)==sorted(profiles) and all(kinds==['studio-worker'] for stamp,kinds in hints.values())
    print('PASS worker requests originate in the assigned Studio database')
    calls = []
    served = {}
    requests = {slot:(1,['studio-worker']) for slot in [a,b,uuid4().hex]}
    pool.dispatch(requests,owners,{a+'-studio-worker'},served,lambda s,t,k:calls.append((s.hex,k)))
    assert calls==[(b,'studio-worker')]
    pool.dispatch(requests,owners,set(),served,lambda s,t,k:calls.append((s.hex,k)))
    assert calls==[(b,'studio-worker'),(a,'studio-worker')]
    print('PASS busy slots, stale requests and unknown organizations excluded')
    for kind in ('historical-validation-worker','dataset-health-worker'):
        turn(a,kind)
    with patch.object(pool,'STATE',folder), patch.object(pool,'storage_limit',return_value=10*1024**3):
        launched={}
        pool.dispatch(hints,owners,pool.running(),launched,pool.launch)
        names={slot+'-studio-worker' for slot in profiles}
        assert names.issubset(pool.running()),'Both test workers must start'
        for _ in range(120):
            if not names.intersection(pool.running()):
                break
            time.sleep(1)
        else:
            raise RuntimeError('Worker did not exit')
    print('PASS agent launches two transient workers and Docker releases both')
    for slot in profiles:
        status = shared.psql("SELECT run_status FROM ca_studio.job_run WHERE run_status<>'CANCELLED'",'studio_'+slot)
        if status!='SUCCEEDED':
            print(shared.psql("SELECT run_status,error_code FROM ca_studio.job_run",'studio_'+slot))
        assert status=='SUCCEEDED',status
        directory = files[slot].parent/'parquet'
        result=docker('run','--rm','--pull=never','--network','none','--platform','linux/amd64',
            '-v',str(directory)+':/pq:ro','--entrypoint','python3',
            'coreanalytics-historical-validation-worker:pg-pool-local','-c',
            """import duckdb,glob
files=glob.glob('/pq/**/*.parquet',recursive=True)
print(duckdb.read_parquet(files).fetchall())""")
        assert result==repr([(slot,)]),result
    print('PASS two concurrent Spark runs, distinct Parquet files and verified contents')
    assert shared.psql("SELECT count(*) FROM ca_studio.historical_validation_worker_health",'studio_'+a)=='1'
    assert shared.psql("SELECT count(*) FROM ca_studio.historical_validation_worker_health",'studio_'+b)=='0'
    print('PASS validation heartbeat isolated and idle health worker')

    before = sorted((f.name,f.stat().st_size) for f in (files[a].parent/'parquet').rglob('*.parquet'))
    assert before
    shared.psql("UPDATE ca_studio.scheduler_state SET next_fire_at=now()-interval '1 minute'",'studio_'+a)
    run(prelude+"s.poll(a,pa)")
    turn(a,'studio-worker',limit=1)
    assert shared.psql("SELECT count(*) FROM ca_studio.job_run WHERE run_status='FAILED' AND error_code='STORAGE_QUOTA'",'studio_'+a)=='1'
    assert before == sorted((f.name,f.stat().st_size) for f in (files[a].parent/'parquet').rglob('*.parquet'))
    assert shared.psql("SELECT count(*) FROM ca_studio.job_run WHERE run_status='FAILED'",'studio_'+b)=='0'
    print('PASS storage limit stops scheduled job, prior Parquet and other tenant unchanged')
