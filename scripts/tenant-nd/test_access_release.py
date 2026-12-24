"""Offline rehearsal of the package on disposable copies, with a simulated Docker/SSH host."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import update_access as release
import update_architecture as ea
import update_workspace as ws
workspace='--workspace' in sys.argv
upgrade=ws if workspace else ea if '--architecture' in sys.argv else None
def deploy(mode):
    return release.deploy(mode,upgrade)

import update_login as ui

cache=Path('.release-backups/tenant-nd').resolve()
with tempfile.TemporaryDirectory(dir=cache) as tmp:
    base=Path(tmp)
    active=base/'release-gtj5548o'
    stage=base/'access-test'
    previous=cache/(ea.PACKAGE if workspace else 'release-0t4ybx9y' if upgrade else 'release-wgfj_el9')
    candidate=cache/(upgrade.PACKAGE if upgrade else 'release-0t4ybx9y')
    if upgrade:
        stage.mkdir()
        shutil.copyfile(candidate/'architecture.sql',stage/'architecture.sql')
    if workspace:
        (base/'state').mkdir()
        shutil.copyfile(candidate/'workspace.sql',stage/'workspace.sql')
        shutil.copyfile(Path(__file__).with_name('mail_worker.py'),stage/'mail_worker.py')
    (base/'active').write_text(str(active))
    (base/'.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=2')
    (base/'helper').write_text(str(base/'dashboard.json'))
    shutil.copytree(previous/'web',active/'web')
    shutil.copytree(previous/'web',base/'live')
    shutil.copytree(previous/'web',base/'nginx')
    shutil.copytree(previous/'code',active/'code')
    shutil.copytree(candidate/'web',stage/'web')
    shutil.copyfile(candidate/'code/gateway.py',stage/'gateway.py')

    def require(ok,message):
        if not ok:
            raise RuntimeError(message)

    running=False
    def docker(*args,**kwargs):
        global running
        if workspace:
            if args[0]=='ps':return 'mailer' if running else ''
            if args[0]=='compose':
                running='up' in args
                config=json.loads(kwargs['data'])['services']['courier']
                assert config['read_only'] and 'ports' not in config and 'nd' in config['container_name']
                if running:assert config['environment']['ND_MAIL_PASSWORD']
                return ''
            if args[0]=='exec' and args[-1]=='-':return 'OUTBOX_READY\nSMTP_READY' if ws.NAME in args else 'SMTP_READY'
            if args[0]=='exec' and args[-2]=='-c':return '{"CORE_SMTP_HOST":"smtp.invalid"}'
            if ws.NAME in args:
                assert running
                if args[0]=='inspect':
                    return '{"ca-nd_private":{}, "ca-nd-mail_default":{}}' if 'Networks' in args[2] else 'true 0 0'
                return ws.WORKER
        if args[0]=='inspect':
            return json.dumps([dict(Destination='/code',Source=str(active/'code'),RW=False)])
        if args[0]=='cp':
            shutil.copytree(args[1],base/'nginx/assets',dirs_exist_ok=True)
            return ''
        if args[0]=='restart':
            assert args[-1]=='gateway'
            return ''
        assert args[:1]==('exec',) and args[2]=='sha256sum'
        return '\n'.join(ui.digest(active/f[1:] if f.startswith('/code/') else base/f[1:])+'  '+f for f in args[3:])

    failed=False
    def check():
        global failed
        assert ui.digest(base/'nginx/index.html')==ui.digest(active/'web/index.html')
        if failed and ui.digest(base/'nginx/index.html')==(upgrade or release).NEW_UI:
            failed=False
            raise RuntimeError('simulated UI health failure')

    def compose(*args,**kwargs):
        return 'gateway' if args[0]=='ps' else 'PASS PT binding'
    native={'coreanalytics-native-voice-dashboard-1':'cafe',**{str(i):str(i) for i in range(10)}}
    def sql(query):
        if workspace:
            if query.startswith('SELECT obj_description'):return 'nd-ea-'+ea.MIGRATION
            if query.startswith('SELECT coalesce'):return 'nd-workspace-'+ws.MIGRATION if (base/'state/mail.pass').is_file() else ''
            if query.startswith('SELECT NOT EXISTS'):return 't'
            if 'SET LOCAL ROLE' in query:return '1\n1\n0\n0\n0\n0'
        if query.startswith('SELECT coalesce'):
            return 'nd-ea-'+ea.MIGRATION if ui.digest(active/'web/index.html')==ea.NEW_UI else ''
        if 'SET LOCAL ROLE' in query:
            return '1\n0\n0\n0\n0\n1\n1\n1'
        return 'unchanged'
    fake=SimpleNamespace(ROOT=base,OVERLAY=base/'dashboard.json',HELPER=base/'helper',require=require,
          SERVICE=SimpleNamespace(verify=lambda:None,compose=compose,project='ca-nd',pg='ca-nd-postgres-db-1',path=base/'state',image=lambda n:'trial',sql=sql),
          docker=docker,run=lambda *a,**k:'401',HOST='offline',PORT='offline',check_active=check,
          baseline=lambda:native,container=lambda n:'cafe',HTML='/nginx',
          atomic=lambda path,content:path.write_text(content),put=lambda cid,src,dst:shutil.copyfile(src,base/dst[1:]))

    old_cwd=Path.cwd()
    try:
        with patch.dict(sys.modules,server=fake), patch.object(os,'geteuid',return_value=0), \
                patch.multiple(ui, BASE=base,STAGE=stage),patch.multiple(release,BASE=base,ACTIVE=active,STAGE=stage):
            deploy('--check')
            failed=True
            try:
                deploy('--apply')
                raise AssertionError('expected rollback')
            except RuntimeError as exc:
                assert str(exc)=='simulated UI health failure'
            deploy('--check')
            deploy('--apply')
            deploy('--verify')
            deploy('--rollback')
            deploy('--check')
            print('PASS offline release, automatic recovery, verify and rollback')
    finally:
        os.chdir(old_cwd)
