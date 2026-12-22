"""Two isolated disposable networks with matching run IDs and different Parquet data."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
import time
from unittest.mock import patch
from uuid import UUID,uuid4

import reader_pool as pool
from local import HERE, STATE, check_local, docker, service_templates

RUN='1aa2bb03-2233-4444-8aaa-aaaa00000001'
FIXTURE="""
import json,os,sys,pathlib,pyarrow as pa,pyarrow.parquet as pq
run,marker=sys.argv[1:]
for root in ('/pq','/audit'):
    os.chown(root,185,185)
    os.chmod(root,0o700)
folder=pathlib.Path('/pq')/run
out=folder/'output-0'
out.mkdir(parents=True)
(out/'_SUCCESS').touch()
pq.write_table(pa.table({'branch':[marker,marker],'amount':[1,2]}),out/'part-0.parquet')
schema=dict(type='struct',fields=[dict(name='branch',type='string'),dict(name='amount',type='long')])
(folder/'manifest.json').write_text(json.dumps(dict(version=1,run_id=run,outputs=[
    dict(id='output',name='QA',path='output-0',row_count=2,schema=schema)])))
"""
CLIENT="""
import sys,os,time,requests
from uuid import UUID
from pathlib import Path
import reader_proxy
key,other,run=sys.argv[1:]
folder=Path('/test')/('unified'+key)
config=Path('/test')/key
os.environ['CA_SHARED_SLOT']=key
url=reader_proxy.start(UUID(key),config)
secret=(folder/'reader.key').read_text()
wrong=(Path('/test')/('unified'+other)/'reader.key').read_text()
def call(action,data,token=secret,base=url):
    return requests.post(base+'/internal/'+action,json=data,headers={'X-Studio-Reader-Token':token},timeout=24)
payload=dict(run_id=run,node_id='output',page=1)
assert call('output-page',payload,wrong).status_code==403
result=call('output-page',payload)
assert result.ok and key in result.text and other not in result.text,(result.status_code,result.text[:140])
host='http://ca-local-reader-'+key+':8090'
assert call('output-page',payload,wrong,host).status_code==403
chart=dict(dimension='branch',aggregation='count',chart_type='column',limit=30,sort='dimension_asc')
r=call('output-aggregate',dict(run_id=run,node_id='output',spec=chart))
assert r.ok and key in r.text and other not in r.text and r.json()['data']['rows'][0]['value']==2,(r.status_code,r.text[:140])
base=dict(run_id=run,node_id='output',version=run,row_count=2)
spec=dict(mode='pivot',filters=[],rows=[dict(name='branch',unit='raw')],columns=[],values=[dict(name='amount',agg='sum')])
r=call('analyze',dict(base,spec=spec))
assert r.ok and key in r.text and other not in r.text,(r.status_code,r.text[:140])
for i in range(12):
    r=call('duplicates',dict(base,keys=['branch'],group=1,groups=1,page=1,field_page=1))
    if r.status_code!=202:break
    time.sleep(.15)
assert r.status_code==200 and r.json()['data']['positions']==[1,2] and key in r.text and other not in r.text,(r.status_code,r.text[:140])
print('PASS preview, chart, pivot, duplicate rows and mismatched token rejection')
"""


def main():
    check_local()
    slots={uuid4().hex:uuid4() for _ in range(2)}
    with TemporaryDirectory(dir=STATE) as temp, ExitStack() as cleanup:
        root=Path(temp)
        demand=root/'requests'
        demand.mkdir()
        networks=[]
        for key,tenant in slots.items():
            slot=UUID(key)
            name='unified'+key
            path=root/name
            path.mkdir()
            (root/key).mkdir()
            token=secrets.token_hex(32)
            for target in (path,root/key):
                (target/'reader.key').write_text(token)
            project=dict(services=service_templates(slot,path,{},['parquet-reader','dataset-health-reader']),
                         networks={'private':{'internal':True}})
            pool.configure(project,slot,tenant)
            network=name+'_private'
            networks.append(network)
            docker('network','create','--internal',network)
            cleanup.callback(docker,'network','rm',network)
            for kind in ('parquet','audit'):
                volume=name+'_'+kind
                assert not docker('volume','ls','-q','--filter','name=^'+volume+'$')
                docker('volume','create','--label','local.qa='+key,volume)
                cleanup.callback(docker,'volume','rm',volume)
            docker('run','--rm','--pull=never','--network','none','--platform','linux/amd64',
                   '-v',name+'_parquet:/pq','-v',name+'_audit:/audit','--entrypoint','python3',
                   project['services'][pool.SERVICE]['image'],'-c',FIXTURE,RUN,key)
            file=path/'compose.json'
            file.write_text(json.dumps(project))
            pool.verify(slot,tenant,file)
        client=docker('run','-d','--rm','--pull=never','--platform','linux/amd64','--network',networks[0],
               '-v',str(root)+':/test:ro','-v',str(demand)+':/run/reader-demand',
               '-v',str(HERE/'reader_proxy.py')+':/app/reader_proxy.py:ro','--entrypoint','sleep',
               'coreanalytics-voice-auth:presentation-local','180')
        cleanup.callback(docker,'stop',client)
        docker('network','connect',networks[1],client)
        def inventory():
            return pool.running().intersection(slots)
        def ask(slot):
            import subprocess
            try:
                return docker('exec','-e','PYTHONDONTWRITEBYTECODE=1',client,'python','-c',CLIENT,slot,
                              next(k for k in slots if k!=slot),RUN)
            except subprocess.CalledProcessError:
                raise RuntimeError('Test request failed') from None
        manager=pool.Manager(demand,lambda:slots,inventory)
        def revoke():
            for key in inventory():
                manager.stop(key)
        cleanup.callback(revoke)
        with patch.object(pool,'STATE',root), ThreadPoolExecutor(2) as executor:
            checks=[executor.submit(ask,k) for k in slots]
            while not all(item.done() for item in checks):
                manager.step()
                time.sleep(.1)
            for item in checks:
                print(item.result())
            assert inventory()==set(slots)
            with patch.object(pool,'IDLE',0):
                manager.step()
            assert not inventory()
            print('PASS two separate readers with identical object IDs and idle release')


if __name__=='__main__':
    with patch.object(pool,'LABEL','local.coreanalytics.qa-reader'):
        main()
