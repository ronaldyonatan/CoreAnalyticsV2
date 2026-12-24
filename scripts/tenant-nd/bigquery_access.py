import json,subprocess as sp,time,os,shutil,fcntl
from pathlib import Path
from sql_access import run,check,compose,replace,manifest,verify
here=Path(__file__).resolve().parent
probe="""import requests
from google.auth.credentials import AnonymousCredentials
from google.cloud import bigquery
from google.api_core.exceptions import Unauthorized, Forbidden
for host in ('oauth2.googleapis.com','bigquery.googleapis.com'):
 r=requests.get('https://'+host+'/',timeout=10,allow_redirects=False)
 print(host,r.status_code)
try:
 requests.get('https://example.invalid/',timeout=3)
 raise RuntimeError('unexpected destination')
except requests.exceptions.ProxyError as exc:
 assert '403' in str(exc)
 print('PASS blocked non-Google destination')
client=bigquery.Client(project='sample-project', credentials=AnonymousCredentials())
client._http._max_refresh_attempts=0
try:
 next(iter(client.list_datasets(max_results=1,timeout=6,retry=None)),None)
except (Unauthorized,Forbidden) as exc:
 print('PASS BigQuery SDK HTTP',exc.code)
finally:client.close()
"""
def apply():
    old=manifest.read_bytes()
    cfg=json.loads(old)
    gateway=cfg['services']['nd-gateway']
    check(gateway['networks']==['private','entry','sql'] and 'HTTPS_PROXY' not in gateway['environment'])
    check('bq-relay' not in cfg['services'] and not {'bq_link','bq_out'}.intersection(cfg['networks']))
    check(dict(line.split() for line in run(*compose,'config','--hash=*').splitlines())['nd-gateway']==run('docker','inspect','ca-nd-nd-gateway-1','--format','{{index .Config.Labels "com.docker.compose.config-hash"}}'))
    check(not (here/'previous.json').exists())
    shutil.copyfile(manifest,here/'previous.json')
    cfg['networks'].update(bq_link={'internal':True},bq_out={'driver':'bridge'})
    cfg['services']['bq-relay']=dict(image=gateway['image'],networks=['bq_link','bq_out'],
        restart='unless-stopped',user='185:185',cap_drop=['ALL'],security_opt=['no-new-privileges:true'],
        read_only=True,mem_limit='96m',pids_limit=24,cpus=0.4,environment={},command=[],
        entrypoint=['python','-IB','/relay.py'],volumes=[str(here/'bigquery_relay.py')+':/relay.py:ro'],
        logging={'driver':'json-file','options':{'max-size':'1m','max-file':'2'}})
    gateway['networks'].append('bq_link')
    gateway['environment']['HTTPS_PROXY']='http://bq-relay:8443'
    def up(name):
        run(*compose,'up','-d','--no-deps','--no-build','--pull','never',name)
    try:
        replace(json.dumps(cfg).encode())
        run(*compose,'config','--quiet')
        up('bq-relay')
        time.sleep(2)
        print(run('docker','run','--rm','-i','--pull','never','--network','ca-nd_bq_link','-e','HTTPS_PROXY=http://bq-relay:8443','--entrypoint','python',gateway['image'],'-B','-',stdin=probe))
        up('nd-gateway')
        time.sleep(6)
        print(run('docker','exec','-i','ca-nd-nd-gateway-1','python','-B','-',stdin=probe))
        verify()
        print('PASS PT HTTP, internal and SQL')
    except BaseException:
        replace(old)
        up('nd-gateway')
        sp.run(['docker','rm','-f','ca-nd-bq-relay-1'])
        sp.run(['docker','network','rm','ca-nd_bq_link','ca-nd_bq_out'])
        raise
if __name__=='__main__':
    os.umask(0o077)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        apply()

