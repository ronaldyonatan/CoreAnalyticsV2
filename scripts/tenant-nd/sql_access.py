"""Opt-in SQL egress for the dedicated Nitrasanata installation only."""
import fcntl,json,os,shutil,subprocess as sp,tempfile,time
from pathlib import Path
base=Path('/root/coreanalytics-nd')
manifest=base/'state/compose.json'
unit=Path('/etc/systemd/system/ca-nd-sql.service')
rules=base/'sql-egress.nft'
ip='172.16.20.174'
bridge='ca-nd-sql'
services=['studio-worker','nd-gateway']
compose=['docker','compose','-p','ca-nd','-f',str(manifest)]
def run(*args,stdin=None):
    return sp.check_output(args,input=stdin,text=True,timeout=65).strip()
def check(ok):
    if not ok:raise RuntimeError('Unexpected deployment state')
def replace(content):
    path=manifest.with_suffix('.sql.tmp')
    path.write_bytes(content)
    path.replace(manifest)
def up():
    run(*compose,'up','-d','--no-deps','--no-build','--pull','never',*services)
def verify():
    for service in services:
        c='ca-nd-'+service+'-1'
        run('docker','exec','-i',c,'python','-B','-',stdin="""
import socket,os
from app.connectors.sqlserver import validate_sqlserver_host,trial_sql_private_ips,SqlTargetPolicyError
host='172.16.20.174'
with trial_sql_private_ips(os.environ['C1_STUDIO_NATIVE_SQL_PRIVATE_IPS'].split(',')):
    assert validate_sqlserver_host(host,1433)==(host,host)
    for dest,port in [('192.0.2.1',1433),(host,1434)]:
        try: validate_sqlserver_host(dest,port)
        except SqlTargetPolicyError: continue
        raise AssertionError('unexpected destination')
with socket.create_connection((host,1433),timeout=5) as conn: assert conn.getpeername()==(host,1433)
""")
        print('PASS',service,'SQL TCP and host/port policy',flush=True)
    for _ in range(15):
        try:
            run('python3','-B','-c',"""import sys,os
sys.path.insert(0,'/root/coreanalytics-nd/release-gtj5548o')
import server
os.chdir(server.ROOT)
server.check_active()""")
            return
        except sp.CalledProcessError:time.sleep(2)
    raise RuntimeError('PT health check failed')
def apply():
    check((base/'active').read_text().strip()==str(base/'release-gtj5548o'))
    check(not unit.exists() and not rules.exists() and not Path('/sys/class/net/'+bridge).exists())
    check('table inet ca_nd_sql' not in run('nft','list','tables'))
    check('ca-nd_sql' not in run('docker','network','ls','--format','{{.Name}}').split())
    old=manifest.read_bytes()
    cfg=json.loads(old)
    check(all(cfg['networks'][n]['internal'] for n in ('private','entry')))
    cfg['networks']['sql']={'driver':'bridge','driver_opts':{'com.docker.network.bridge.name':bridge,'com.docker.network.bridge.enable_icc':'false'}}
    hashes=dict(line.split() for line in run(*compose,'config','--hash=*').splitlines())
    for name in services:
        check(hashes[name]==run('docker','inspect','ca-nd-'+name+'-1','--format','{{index .Config.Labels "com.docker.compose.config-hash"}}'))
        svc=cfg['services'][name]
        env=svc['environment']
        check(env['STUDIO_SQL_HOST_POLICY']=='allowlist' and not env['STUDIO_ALLOWED_SQL_HOSTS'])
        env.update(STUDIO_ALLOWED_SQL_HOSTS=ip,STUDIO_SQL_ALLOWED_NETWORKS=ip+'/32',STUDIO_SQL_ALLOWED_PORTS='1433',
                   C1_STUDIO_NATIVE_SQL_PRIVATE_IPS=ip,C1_PIPELINE_ALLOWED_IPS=ip)
        if name=='studio-worker':env['STUDIO_SQL_ALLOW_PRIVATE']='true'
        svc['networks'].append('sql')
    backup=Path(tempfile.mkdtemp(prefix='before-sql-',dir=base))
    shutil.copyfile(manifest,backup/'compose.json')
    print('Backup',backup,flush=True)
    changed=False
    try:
        rules.write_text("""table inet ca_nd_sql {
 chain outgoing {
  type filter hook forward priority -10; policy accept;
  iifname "ca-nd-sql" ip daddr 172.16.20.174 tcp dport 1433 counter accept
  iifname "ca-nd-sql" counter drop
 }
 chain host {
  type filter hook input priority -10; policy accept;
  iifname "ca-nd-sql" counter drop
 }
}
""")
        run('nft','-c','-f',str(rules))
        unit.write_text("""[Unit]
Description=Dedicated PT SQL network boundary
Before=docker.service
After=local-fs.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /root/coreanalytics-nd/sql-egress.nft
[Install]
WantedBy=multi-user.target
""")
        run('systemctl','daemon-reload')
        run('systemctl','enable','--now',unit.name)
        run('nft','list','table','inet','ca_nd_sql')
        replace(json.dumps(cfg).encode())
        changed=True
        up()
        time.sleep(6)
        verify()
        check('packets 0 bytes 0 accept' not in run('nft','list','table','inet','ca_nd_sql'))
        print('PASS PT and internal health checks')
    except BaseException:
        if changed:
            replace(old)
            up()
            if 'ca-nd_sql' in run('docker','network','ls','--format','{{.Name}}').split():
                run('docker','network','rm','ca-nd_sql')
        if unit.exists():
            run('systemctl','disable','--now',unit.name)
            unit.unlink()
            run('systemctl','daemon-reload')
        if 'table inet ca_nd_sql' in run('nft','list','tables'):
            run('nft','delete','table','inet','ca_nd_sql')
        rules.unlink(missing_ok=True)
        raise
if __name__=='__main__':
    os.umask(0o077)
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        apply()
