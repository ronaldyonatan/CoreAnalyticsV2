"""Local production overlay and rollback rehearsal, with no SSH or service mutation."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('release',ROOT/'scripts/server-134-windows.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name).resolve()
        self.addCleanup(os.chdir,Path.cwd())
        os.chdir(self.work)
        release.STAGE = self.work
        Path('scripts').mkdir()
        for name in ('docker-compose.native.yml','docker-compose.native.prod.yml','docker-compose.forensics.prod.yml'):
            shutil.copyfile(ROOT/name,name)
        shutil.copyfile(ROOT/'scripts/images-134-windows.lock','images.lock')
        self.refs = release.locked()
        self.expected = {s:self.refs[r][1] for s,r in release.SERVICES.items()}
        self.old = {s:{'image':release.repo_path(r)+release.PREVIOUS[s][0]} for s,r in release.SERVICES.items()}
        Path('.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=2\n')
        Path('empty').touch()
        self.helper = (ROOT/release.HELPER).read_text().replace('-f docker-compose.native.prod.yml',
                        '-f docker-compose.native.prod.yml '+release.ANCHORED)
        release.HELPER.write_text(self.helper)
        self.next_helper = self.helper.replace(release.ANCHORED,release.ANCHORED+' '+release.EXTRA)
        values = {'CORE_STUDIO_DOCKER_PG_HOST':'fixture.invalid','CORE_STUDIO_DOCKER_PG_HOSTADDR':'192.0.2.1',
                  'STUDIO_PARQUET_STORAGE':'oss', 'STUDIO_PARQUET_OSS_BUCKET':'fixture',
                  'STUDIO_PARQUET_OSS_ENDPOINT':'https://oss-ap-southeast-5.aliyuncs.com',
                  'CORE_FORENSICS_ROOT':self.work, 'STUDIO_PARQUET_HOST_PATH':self.work}
        for key in ('CORE_STUDIO_WORKER_ENV_FILE','CORE_STUDIO_APP_ENV_FILE','CORE_STUDIO_PG_CA_FILE',
                    'CORE_STUDIO_VAULT_KEY_FILE','CORE_STUDIO_PREVIEW_KEY_FILE','STUDIO_PARQUET_READER_SECRET_FILE'):
            values[key] = self.work/'empty'
        for svc,repo in release.SERVICES.items():
            values.setdefault(release.KEYS[repo],self.old[svc]['image'])
        self.text = ''.join(f'{k}={v}\n' for k,v in values.items())
        release.PROFILE.write_text(self.text)
        self.next_text = release.config(self.text,self.refs)

    def test_compose(self):
        # Only config is allowed; use dummy files and a disposable project directory.
        def resolved(*args):
            env = {k:v for k,v in os.environ.items() if k in ('HOME','PATH','TMPDIR')}
            env['DOCKER_CONTEXT']='desktop-linux'
            return json.loads(subprocess.check_output(['bash',str(release.HELPER),*args,
                                      'config','--format','json'],env=env))['services']
        Path('candidate.json').write_text(release.overlay(self.refs))
        candidate = resolved('-f',str(self.work/'candidate.json'))
        release.HELPER.write_text(self.next_helper)
        release.PROFILE.write_text(self.next_text)
        release.OVERLAY.write_text(release.overlay())
        actual = resolved()
        for service,repo in release.SERVICES.items():
            self.assertEqual(candidate[service],actual[service])
            self.assertEqual(actual[service]['image'],self.refs[repo][0])
            env = actual[service].get('environment',{})
            self.assertEqual(env.get('STUDIO_OSS_CANDIDATES'),
                             '1' if service in ('voice-auth','studio-worker','historical-validation-worker') else None)
            if service not in ('parquet-reader','voice-dashboard'):
                self.assertEqual(env['CORE_PG_POOL_PROFILE'],'production')
                self.assertEqual(env['CORE_PG_POOL_SERVICE'],service)
            if service in ('voice-auth','studio-worker'):
                self.assertEqual((env['STUDIO_DATASET_REFRESH'],env['STUDIO_FORENSIC_WINDOWS']),('oss','oss'))
            if service in ('voice-auth','parquet-reader','historical-validation-worker'):
                self.assertEqual(env['STUDIO_HISTORICAL_MODE'],'oss')

    def test_migration_input(self):
        Path('migration.sql').write_bytes(subprocess.check_output([sys.executable,str(ROOT/'scripts/migration-134-windows.py')]))
        env = dict(line.split('=',1) for line in self.text.splitlines())
        for commit,action in [(False,'ROLLBACK'),(True,'COMMIT')]:
            with patch.object(release,'run',return_value=action+'\nDONE_'+action) as fake:
                release.migrate(env,'tester','fake-password',commit=commit)
                self.assertNotIn('fake-password',str(fake.call_args[0]))
            sql = Path('transaction.sql').read_text()
            self.assertEqual(sql.count('\nCOMMIT;'),int(commit))
            self.assertTrue(sql.endswith(action+';\n\\echo DONE_'+action+'\n'))

    def test_group_upgrade_from_installed_release(self):
        release.HELPER.write_text(self.next_helper)
        release.OVERLAY.write_text(release.overlay())
        baseline = dict(self.refs)
        for service in release.GROUP_SERVICES:
            repo = release.SERVICES[service]
            baseline[repo] = (release.repo_path(repo)+release.PREVIOUS[service][-1], 'previous')
        previous = release.config(self.text,baseline)
        active = {svc:{'image':baseline[repo][0]} for svc, repo in release.SERVICES.items()}
        release.PROFILE.write_text(previous)
        shutil.copyfile(ROOT/'scripts/probe-134-windows.py','probe-134-windows.py')
        def compose(*args,**kwargs):
            if 'run' in args:
                self.assertEqual(args[-2:], ('voice-auth','-'))
                return 'PASS voice-auth TLS, pool 8'
            if 'up' in args:
                self.assertEqual(args,(*release.UP,*release.GROUP_SERVICES))
            else:
                self.assertIn('config',args)
            return ''
        backup = self.work/'group-backup'
        backup.mkdir()
        with patch.object(release,'compose',side_effect=compose), patch.object(release,'current',return_value=active), \
             patch.object(release,'verify',side_effect=lambda ref,digest:digest), patch.object(release,'migrate') as migrate, \
             patch.object(release.sys.stdin,'isatty',return_value=True), patch.object(release.getpass,'getpass',return_value='fixture'), \
             patch.object(release.subprocess,'run') as commands, patch.object(release,'healthy') as healthy, \
             patch.object(release.tempfile,'mkdtemp',return_value=str(backup)):
            release.main('--preflight','tester','groups')
            self.assertEqual(release.PROFILE.read_text(),previous)
            commands.assert_not_called()
            healthy.assert_not_called()
            release.main('--deploy','tester','groups')
            self.assertEqual([c.kwargs['commit'] for c in migrate.call_args_list],[False,False,True])
            self.assertEqual(set(healthy.call_args.args[1]),set(release.GROUP_SERVICES))
            self.assertEqual([c.args[0][-1] for c in commands.call_args_list],
                [self.refs[release.SERVICES[s]][0] for s in release.GROUP_SERVICES for _ in range(2)])
            self.assertEqual(release.PROFILE.read_text(),self.next_text)
            self.assertEqual((backup/release.PROFILE).read_text(),previous)

    def test_group_rollback_leaves_workers_untouched(self):
        backup = self.work/'group-backup'
        backup.mkdir()
        with patch.object(release.tempfile,'mkdtemp',return_value=str(backup)), \
             patch.object(release,'compose') as compose, patch.object(release,'healthy',side_effect=RuntimeError('unhealthy')):
            with self.assertRaisesRegex(RuntimeError,'unhealthy'):
                release.switch_groups({},self.old,self.next_text,18080,lambda:None)
            compose.assert_called_with('-f',str(backup/'active.json'),*release.UP,'voice-auth','voice-dashboard')
            self.assertEqual(release.PROFILE.read_text(),self.text)
            self.assertEqual(set(json.loads((backup/'active.json').read_text())['services']),set(release.GROUP_SERVICES))

    def test_group_preflight_private_ssh_session(self):
        # Run the actual Mac launcher. All Docker and SSH commands are local fixtures.
        for name in ('ssh','scp','docker'):
            tool = self.work/name
            tool.write_text("""#!/bin/bash
set -eu
echo "${0##*/} $*" >> "$TRACE"
case "${0##*/} $*" in
  docker*'image inspect'*)
    repo=${!#}
    repo=${repo#coreanalytics-windows-}
    awk -v repo="${repo%:candidate}" '$1 == repo { print $3, "linux/amd64" }' scripts/images-134-windows.lock ;;
  docker*' run '*) echo 1.3.4 ;;
  docker*' tag '*|docker*' save '*) exit 0 ;;
  'ssh -MNf '*|'ssh -S '*|scp*) exit 0 ;;
  ssh*'mktemp -d '*) echo /tmp/cawindows134.fixture ;;
  ssh*'docker image ls '*)
    if [[ $CACHE == lost ]]; then exit 255; fi
    if [[ $CACHE == hit ]]; then echo cached; fi ;;
  ssh*'docker load') cat >/dev/null ;;
  'ssh -tt '*'--preflight'*"'groups'") echo 'Preflight lulus.' ;;
  *) exit 99 ;;
esac
""")
            tool.chmod(0o700)
        trace = self.work/'trace'
        sockets = set()
        for cache in ('hit','lost','miss'):
            with self.subTest(cache=cache):
                trace.write_text('')
                env = dict(PATH=str(self.work)+os.pathsep+os.environ['PATH'], TRACE=str(trace), CACHE=cache)
                result = subprocess.run(['bash',str(ROOT/'scripts/deploy-production-134-groups.sh'),'--preflight'],
                                        env=env,text=True,capture_output=True)
                self.assertEqual(result.returncode,255 if cache=='lost' else 0,result.stderr)
                calls = [s for s in trace.read_text().splitlines() if s.startswith(('ssh ','scp '))]
                self.assertEqual(sum(s.startswith('ssh -MNf ') for s in calls),1)
                socket = calls[0].split(' -S ')[1].split()[0]
                self.assertTrue(socket.startswith('/tmp/cawindows134.'))
                self.assertNotIn(socket,sockets)
                sockets.add(socket)
                self.assertIn(' -O exit ',calls[-1])
                self.assertFalse(Path(socket).parent.exists())
                for call in calls:
                    self.assertIn(socket,call)
                    if ' -O ' not in call and ' -MNf ' not in call:
                        self.assertIn('BatchMode=yes',call)
                        self.assertIn('ProxyCommand=false',call)
                self.assertEqual(any('docker load' in s for s in calls),cache=='miss')
                self.assertEqual(any('server-134-windows.py' in s and ' -tt ' in s for s in calls),cache!='lost')
                if cache=='lost':
                    self.assertIn('Ulangi --preflight',result.stderr)

    def test_packaged_oss_policy(self):
        env = dict(STUDIO_PARQUET_STORAGE='oss',STUDIO_PARQUET_OSS_BUCKET='coreanalytics',
                   STUDIO_PARQUET_OSS_PREFIX='coreanalytics/parquet')
        rendered = subprocess.check_output([sys.executable,str(ROOT/'scripts/probe-oss-131.py'),'--oss-info'],env=env)
        policy = json.loads((ROOT/'scripts/oss-134-candidate-delete-policy.json').read_text())
        self.assertEqual(json.loads(rendered),policy)
        self.assertEqual(policy['Statement'][0]['Action'],['oss:DeleteObject'])

    def test_read_only_oss_info(self):
        # A fake SSH executable runs only the stdin renderer with synthetic settings.
        ssh = self.work/'ssh'
        ssh.write_text("""#!/bin/sh
set -eu
case "$*" in
  *'exec -T historical-validation-worker python3 - --oss-info') ;;
  *) exit 2 ;;
esac
exec python3 - --oss-info
""")
        ssh.chmod(0o700)
        env = dict(PATH=str(self.work)+os.pathsep+os.environ['PATH'], STUDIO_PARQUET_STORAGE='oss',
                   STUDIO_PARQUET_OSS_BUCKET='test-bucket', STUDIO_PARQUET_OSS_PREFIX='tenant/parquet',
                   C1_PIPELINE_WORKER_PASSWORD='should-not-appear')
        result = subprocess.run(['bash',str(ROOT/'scripts/deploy-production-134-windows.sh'),'--oss-info'],
                                env=env,check=True,text=True,capture_output=True)
        self.assertNotIn('should-not-appear',result.stdout+result.stderr)
        resources = json.loads(result.stdout)['Statement'][0]['Resource']
        self.assertEqual(resources, ['acs:oss:*:*:test-bucket/tenant/parquet/_candidates/*',
                                     'acs:oss:*:*:test-bucket/tenant/parquet/_preflight/134/*'])

    def test_delete_denied_blocks_migration_and_switch(self):
        for name in ('probe-134-windows.py','probe-oss-131.py'):
            shutil.copyfile(ROOT/'scripts'/name,name)
        def compose(*args, **kwargs):
            if 'config' in args:
                return ''
            if args[-1]=='--release-134':
                return 'CA131_OSS=delete-denied'
            service = next(s for s in release.SERVICES if s in args)
            return f'PASS {service} TLS, pool 2'
        for mode in ('--preflight','--deploy'):
            with patch.object(release,'compose',side_effect=compose), patch.object(release,'current'), \
                 patch.object(release,'verify'), patch.object(release,'migrate') as migrate, \
                 patch.object(release,'switch') as switch:
                with self.assertRaisesRegex(SystemExit,'DeleteObject'):
                    release.main(mode,'tester')
                migrate.assert_not_called()
                switch.assert_not_called()

    def test_failure_recovery(self):
        for failed_migration in (True,False):
            backup = self.work/('before' if failed_migration else 'after')
            backup.mkdir()
            def migration():
                if failed_migration:
                    raise RuntimeError('busy')
            with patch.object(release.tempfile,'mkdtemp',return_value=str(backup)), \
                 patch.object(release,'compose',return_value='\n'.join(v[0] for v in self.refs.values())) as mocked, \
                 patch.object(release,'healthy',side_effect=RuntimeError('unhealthy')):
                with self.assertRaisesRegex(RuntimeError,'busy' if failed_migration else 'unhealthy'):
                    release.switch(self.refs,self.expected,self.old,self.next_text,self.next_helper,18080,migration)
                if failed_migration:
                    mocked.assert_called_with('start','voice-auth','studio-scheduler')
                else:
                    mocked.assert_called_with('-f',str(backup/'active.json'),*release.UP,*release.SERVICES)
            self.assertEqual(release.PROFILE.read_text(),self.text)
            self.assertEqual(release.HELPER.read_text(),self.helper)
            self.assertFalse(release.OVERLAY.exists())
            self.assertEqual(json.loads((backup/'active.json').read_text())['services'],self.old)


if __name__ == '__main__':
    unittest.main(verbosity=2)
