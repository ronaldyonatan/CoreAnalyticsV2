"""Upgrade the existing dedicated PT from EA. Never import native data."""
import fcntl
import json
import os
import secrets
import sys
import update_access as release
import update_architecture as previous
from update_login import digest

PREVIOUS_GATE = previous.NEW_GATE
PREVIOUS_UI = previous.NEW_UI
PACKAGE = 'release-me93cppm'
NEW_GATE = '26d68220558b642f8d45d89045dc35bd487c6b6c25e282a25510e39c37169a05'
NEW_UI = 'b19c927952add8f3d974e979a5e5ede5546cf03fc6eb1abb24d60f2a9b3f9590'
MIGRATION = '9a08c6a9ec2b4cf940b27b17c5f7c37f36801053a50d760560ff85b16d746323'
WORKER = 'fbb4ee5115b617643756858f96495d04acbfd3149e9b5c6af27c99a2337acdf9'
ASSETS = 24

CHECK = """
SELECT count(*) FROM nd.installation JOIN public.studio_binding USING(tenant)
 JOIN nd.feature_policy USING(tenant) WHERE active;
SET LOCAL ROLE studio_directory;
SELECT count(*) FROM nd.feature_policy WHERE revision>0;
RESET ROLE;
SET LOCAL ROLE coreanalytics_app;
SELECT count(filter_settings) FROM ca_studio.presentation_revision WHERE false;
SELECT count(*) FROM ca_ea.meeting_invitation WHERE false;
RESET ROLE;
SET LOCAL ROLE nd_mailer;
SELECT count(*) FROM ca_ea.dispatchable WHERE false;
RESET ROLE;
SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('nd','ca_identity','ca_studio','ca_ea') AND c.relkind IN ('r','v','m')
 AND c.relname<>'dispatchable' AND has_table_privilege('nd_mailer',c.oid,'SELECT');
"""
SMTP_KEYS=['CORE_SMTP_'+name for name in ('HOST','PORT','USERNAME','PASSWORD','FROM','USE_SSL','USE_TLS')]
SMTP_TEST="""
import os,ssl,smtplib
from app.services.ea_invitation_worker import _enabled
secure=_enabled('CORE_SMTP_USE_SSL')
assert secure or _enabled('CORE_SMTP_USE_TLS',True)
host=os.getenv('CORE_SMTP_HOST','').strip()
user=os.getenv('CORE_SMTP_USERNAME','').strip()
password=os.getenv('CORE_SMTP_PASSWORD','')
assert host and (os.getenv('CORE_SMTP_FROM') or user) and bool(user)==bool(password)
port=int(os.getenv('CORE_SMTP_PORT') or (465 if secure else 587))
ctx=ssl.create_default_context()
with (smtplib.SMTP_SSL(host,port,timeout=12,context=ctx) if secure else smtplib.SMTP(host,port,timeout=12)) as conn:
    if not secure: conn.starttls(context=ctx)
    if user: conn.login(user,password)
    assert conn.noop()[0]==250
print('SMTP_READY')
"""
MAIL_CHECK="""
import runpy
m=runpy.run_path('/mail_worker.py')
with m['connect']() as db:
    assert db.execute('SELECT current_user').fetchone()[0]=='nd_mailer'
    db.execute('SELECT 1 FROM ca_ea.dispatchable LIMIT 0')
print('OUTBOX_READY')
"""
NAME='ca-nd-mail-courier-1'

def inspect_mail(s):
    s.require(s.docker('inspect','--format','{{.State.Running}} {{.RestartCount}} {{len .HostConfig.PortBindings}}',NAME)=='true 0 0',
              'PT mailer stopped or exposed')
    nets=json.loads(s.docker('inspect','--format','{{json .NetworkSettings.Networks}}',NAME))
    s.require(set(nets)=={'ca-nd_private','ca-nd-mail_default'},'Unexpected mail network')
    s.require(s.docker('exec',NAME,'sha256sum','/mail_worker.py').split()[0]==WORKER,'Unexpected mail worker')
    status=s.docker('exec','-i',NAME,'python','-B','-',data=(MAIL_CHECK+SMTP_TEST).encode())
    s.require(status.splitlines()==['OUTBOX_READY','SMTP_READY'],'PT mail not ready')
    print('PASS dedicated outbox permissions, TLS and SMTP NOOP, no test invitation')

def mail(s,enable):
    svc=s.SERVICE
    key=svc.path/'mail.pass'
    manifest=dict(services={'courier':dict(image=svc.image('nd-gateway'),container_name=NAME,
        platform='linux/amd64',user='185:185',read_only=True,cap_drop=['ALL'],security_opt=['no-new-privileges:true'],
        entrypoint=['python','-B','/mail_worker.py'],command=[],environment={'PYTHONPATH':'/app'},
        volumes=[str(svc.path/'pg-ca.crt')+':/pg-ca.crt:ro',str(release.STAGE/'mail_worker.py')+':/mail_worker.py:ro'],
        networks=['default','private'],mem_limit='160m',cpus=0.25,pids_limit=32,restart='unless-stopped',
        logging=dict(driver='json-file',options={'max-size':'2m','max-file':'2'}))},
        networks=dict(private=dict(external=True,name='ca-nd_private'),default={}))
    if enable:
        # The release bundle and logs never receive SMTP credentials.
        src='import os,json;print(json.dumps({k:os.environ[k] for k in '+repr(SMTP_KEYS)+' if k in os.environ}))'
        env=json.loads(s.docker('exec',s.container('ea-invitation-worker'),'python','-c',src))
        s.require(set(env)<=set(SMTP_KEYS) and env.get('CORE_SMTP_HOST'),'Unexpected SMTP configuration')
        env['ND_MAIL_PASSWORD']=key.read_text().strip()
        manifest['services']['courier']['environment'].update({k:v.replace('$','$$') for k,v in env.items()})
        (release.STAGE/'mail_worker.py').chmod(0o644)
    args=['up','-d','--pull','never'] if enable else ['down','--timeout','25']
    s.docker('compose','-p','ca-nd-mail','-f','-',*args,data=json.dumps(manifest).encode())
    if enable:
        inspect_mail(s)

def schema(s,mode):
    svc=s.SERVICE
    ddl=release.STAGE/'workspace.sql'
    s.require(svc.project=='ca-nd' and svc.pg=='ca-nd-postgres-db-1' and svc.path==release.BASE/'state'
              and digest(ddl)==MIGRATION and digest(release.STAGE/'mail_worker.py')==WORKER,'Unexpected PT target')
    s.require(svc.sql("SELECT obj_description('ca_ea.workspace'::regclass,'pg_class')")=='nd-ea-'+previous.MIGRATION,
              'Unexpected PT schema')
    installed=svc.sql("SELECT coalesce(obj_description(to_regclass('nd.feature_policy'),'pg_class'),'')")
    marker='nd-workspace-'+MIGRATION
    key=svc.path/'mail.pass'
    s.require((installed==marker and key.is_file()) or (not installed and mode in ('--check','--apply')),
              'Verify dedicated release and mail role')
    if mode=='--rollback':
        s.require(svc.sql("""SELECT NOT EXISTS(SELECT FROM nd.feature_policy WHERE disabled<>'{}')
            AND NOT EXISTS(SELECT FROM ca_ea.meeting_invitation WHERE state IN ('pending','sending'))
            AND NOT EXISTS(SELECT FROM nd.team WHERE routes && ARRAY['Workspace','Presentation Designer',
            'Meeting Presentation','Email Invitations','External Guests'])""")=='t','Check suspended grants, new routes or pending mail first')
    if mode in ('--check','--apply'):
        s.require(s.docker('exec','-i',s.container('ea-invitation-worker'),'python','-B','-',data=SMTP_TEST.encode())=='SMTP_READY',
                  'Verify existing mail transport')
        s.require(not s.docker('ps','-aq','--filter','label=com.docker.compose.project=ca-nd-mail'),'Inspect existing mailer')
        print('PASS SMTP TLS and NOOP, no email sent')
    def run(commit):
        script='BEGIN READ ONLY;' if installed else 'BEGIN;\n'+ddl.read_text()+f"\nCOMMENT ON TABLE nd.feature_policy IS '{marker}';"
        if commit:
            secret=secrets.token_hex(32)
            s.atomic(key,secret)
            key.chmod(0o600)
            script+="\nALTER ROLE nd_mailer LOGIN PASSWORD '"+secret+"';"
        out=svc.sql(script+CHECK+('COMMIT;' if commit else 'ROLLBACK;'))
        s.require(out.splitlines()==['1','1','0','0','0','0'],'Unexpected PT privileges or bindings')
    run(False)
    if not installed and mode=='--apply':
        run(True)
    if mode=='--verify':
        inspect_mail(s)
    print('PASS workspace, deck access and mail permissions', 'rehearsal rolled back' if not installed and mode=='--check' else mode)

if __name__=='__main__':
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        release.deploy(sys.argv[1],sys.modules[__name__])
