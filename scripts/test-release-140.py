"""Exercise release sequencing without SSH, a real database or running Docker."""
from pathlib import Path
from unittest.mock import MagicMock, patch
import json
import os
import runpy
import tempfile
import unittest


class Release(unittest.TestCase):
    def setUp(self):
        mod=runpy.run_path(str(Path(__file__).resolve().with_name('server-140.py')))
        self.g=mod['main'].__globals__
        self.old=self.g['old']
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(os.chdir,os.getcwd())
        os.chdir(self.tmp.name)
        stage=Path(self.tmp.name)/'stage'
        stage.mkdir()
        for name in ('images-140.lock','images-134-windows.lock','images-134-briefing.lock'):
            (stage/name).write_bytes((self.g['HERE']/name).read_bytes())
        overlay=self.g['overlay']
        (stage/overlay).write_bytes((self.g['HERE'].parent/overlay).read_bytes())
        self.g['HERE']=stage
        self.backup=Path(self.tmp.name)/'backup'
        self.backup.mkdir()
        self.profile=self.g['profile']
        self.helper=self.g['helper']
        self.helper.parent.mkdir()
        Path('.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=2')
        self.helper.write_text(self.g['anchor'])
        self.before='STUDIO_PARQUET_STORAGE=oss\n'+''.join(k+'=previous\n' for k in self.old['KEYS'].values())
        self.profile.write_text(self.before)
        refs=self.g['locked']()
        self.assertEqual(set(refs),set(self.g['baseline']()))
        self.steps=[]
        def compose(*args,**kwargs):
            self.steps.append(args)
            return json.dumps({'services':{s:{'image':refs[k][0]} for s,k in self.g['all_services'].items()}})
        self.verify_current=self.g['verify_current']
        self.g.update(compose=compose,verify_current=MagicMock(return_value={s:refs[k][1] for s,k in self.g['services'].items()}),
                      preflight=MagicMock(),check_web=MagicMock(),validate_backup=MagicMock())
        self.old.update(verify=lambda ref,digest:digest,healthy=MagicMock(),migrate=MagicMock())
        for key,value in [('tempfile.mkdtemp',str(self.backup)),('getpass.getpass','fake'),('time.sleep',None),('sys.stdin.isatty',True)]:
            mock=patch(key,return_value=value)
            mock.start()
            self.addCleanup(mock.stop)

    def test_probe_only(self):
        self.g['main']('--probe')
        self.g['preflight'].assert_called_once()
        self.g['getpass'].getpass.assert_not_called()
        self.old['migrate'].assert_not_called()
        self.assertEqual(self.steps,[])
        self.assertEqual(self.profile.read_text(),self.before)

    def test_preflight(self):
        self.g['main']('--preflight')
        self.assertEqual(self.steps,[])
        self.assertFalse(self.old['migrate'].call_args.kwargs['commit'])
        self.assertEqual(self.profile.read_text(),self.before)

    def test_menu_access_baseline_and_restore(self):
        refs=self.g['baseline']()
        actual={s:refs[k] for s,k in self.g['services'].items()}
        actual['ea-invitation-worker']=self.g['ea_previous']
        self.g['active']=actual.__getitem__
        before=self.verify_current(refs,upgrading=True)
        self.assertNotEqual(before['ea-invitation-worker'],before['voice-auth'])
        with self.assertRaises(SystemExit):
            self.verify_current(refs)
        actual['voice-auth']=self.g['ea_previous']
        with self.assertRaises(SystemExit):
            self.verify_current(refs,upgrading=True)
        self.g['verify_current'].return_value=before
        self.g['check_web'].side_effect=RuntimeError('web')
        with self.assertRaisesRegex(RuntimeError,'web'):
            self.g['main']('--deploy')
        override=self.backup/'previous-ea.json'
        self.assertEqual(self.steps[-1][:3],('-f',str(override),'up'))
        self.assertEqual(json.loads(override.read_text())['services'],
                         {'ea-invitation-worker':{'image':self.g['ea_previous'][0]}})
        self.assertEqual(self.old['healthy'].call_args.args[1],before)

    def test_failed_migration(self):
        self.old['migrate'].side_effect=[None,RuntimeError('busy')]
        with self.assertRaisesRegex(RuntimeError,'busy'):
            self.g['main']('--deploy')
        self.assertEqual(self.steps[-1][0],'start')
        self.assertEqual(self.profile.read_text(),self.before)
        self.assertFalse(self.g['overlay'].exists())

    def test_failed_web(self):
        self.g['check_web'].side_effect=RuntimeError('web')
        with self.assertRaisesRegex(RuntimeError,'web'):
            self.g['main']('--deploy')
        self.assertEqual(self.helper.read_text(),self.g['anchor'])
        self.assertEqual(self.profile.read_text(),self.before)
        self.assertFalse(self.g['overlay'].exists())
        self.assertEqual(self.old['healthy'].call_count,2)

    def test_success(self):
        self.g['main']('--deploy')
        self.assertEqual([c.kwargs['commit'] for c in self.old['migrate'].call_args_list],[False,True])
        self.assertIn('v1.4.0-native-',self.profile.read_text())
        self.assertIn('dataset-health-worker',self.steps[-1])
        self.assertEqual(self.old['healthy'].call_count,2)

    def test_reject_local(self):
        Path('.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=1')
        with self.assertRaises(SystemExit):
            self.g['main']('--deploy')
        self.old['migrate'].assert_not_called()

    def setup_organization(self):
        folder=self.g['HERE']
        (folder/'images-140.lock').rename(folder/'previous-140.lock')
        (folder/'images-140.lock').write_bytes(Path(__file__).resolve().with_name('images-140-org.lock').read_bytes())
        (folder/'probe-134-windows.py').touch()
        self.helper.write_text(self.g['anchor']+' -f '+str(self.g['overlay']))
        self.g['overlay'].touch()
        current=self.g['locked']('previous-140.lock')
        updated=self.g['locked']()
        self.initial=self.old['config'](self.before,current)
        self.profile.write_text(self.initial)
        def running():
            return current if self.profile.read_text()==self.initial else updated
        def compose(*args,**kwargs):
            self.steps.append(args)
            if 'run' in args:
                return 'PASS '+args[-3]+' TLS, pool mock'
            if 'exec' in args:
                return 'OK'
            refs=updated if '-f' in args else running()
            return json.dumps({'services':{s:{'image':refs[k][0]} for s,k in self.g['all_services'].items()}})
        self.g.update(compose=compose,run=MagicMock(return_value='401'),
                      active=lambda s: running()[self.g['all_services'][s]])

    def test_organization_probe_and_preflight(self):
        self.setup_organization()
        self.g['main']('--org-probe')
        self.old['migrate'].assert_not_called()
        self.g['main']('--org-preflight')
        self.assertEqual([c.kwargs['commit'] for c in self.old['migrate'].call_args_list],[False])
        self.assertEqual(self.profile.read_text(),self.initial)
        self.assertFalse(any('up' in step for step in self.steps))

    def test_organization_deploy_and_rollback(self):
        self.setup_organization()
        self.g['main']('--org-deploy')
        self.assertNotEqual(self.initial,self.profile.read_text())
        self.g['main']('--org-rollback',str(self.backup))
        self.assertEqual(self.initial,self.profile.read_text())
        self.assertEqual([c.kwargs['commit'] for c in self.old['migrate'].call_args_list],[False,True])
        for step in self.steps:
            if 'up' in step:
                self.assertEqual(set(step[len(self.g['up']):]),{'voice-dashboard','voice-auth','ea-invitation-worker','data-alert-worker'})

    def setup_sql(self,registry=False):
        self.setup_organization()
        stage=self.g['HERE']
        (stage/'images-140.lock').rename(stage/'registry-140.lock')
        (stage/'images-140.lock').write_bytes(Path(__file__).resolve().with_name('images-140-sql.lock').read_bytes())
        current=self.g['locked']('registry-140.lock' if registry else 'previous-140.lock')
        updated={**self.g['locked'](),'voice-dashboard':current['voice-dashboard']}
        self.initial=self.old['config'](self.before,current)
        self.profile.write_text(self.initial)
        def running():
            return current if self.profile.read_text()==self.initial else updated
        def compose(*args,**kwargs):
            self.steps.append(args)
            if 'run' in args:
                return 'PASS '+args[-3]+' TLS, pool mock'
            refs=updated if '-f' in args else running()
            return json.dumps({'services':{s:{'image':refs[k][0]} for s,k in self.g['all_services'].items()}})
        self.g.update(compose=compose,active=lambda s: running()[self.g['all_services'][s]],
                      run=MagicMock(return_value='PID COMMAND\n10 docker-init\n11 python'))

    def test_sql_probe_and_deploy(self):
        self.setup_sql()
        self.g['main']('--sql-probe')
        self.assertEqual(self.profile.read_text(),self.initial)
        self.g['main']('--sql-deploy')
        self.assertEqual(self.g['run'].call_args.args[-2:], ('-eo','pid,comm'))
        self.assertNotEqual(self.profile.read_text(),self.initial)
        self.g['main']('--sql-rollback',str(self.backup))
        self.assertEqual(self.profile.read_text(),self.initial)
        self.old['migrate'].assert_not_called()
        self.g['getpass'].getpass.assert_not_called()
        switches=[step[len(self.g['up']):] for step in self.steps if 'up' in step]
        self.assertEqual(len(switches),4)
        for worker,others in zip(switches[::2],switches[1::2]):
            self.assertEqual(worker,('--timeout','3600','studio-worker'))
            self.assertEqual(set(others),{'voice-auth','ea-invitation-worker','data-alert-worker','studio-scheduler'})

    def test_sql_preserves_registry(self):
        self.setup_sql(registry=True)
        self.g['main']('--sql-deploy')
        self.g['main']('--sql-rollback',str(self.backup))
        self.assertEqual(self.profile.read_text(),self.initial)

    def test_sql_stops_if_busy(self):
        self.setup_sql()
        self.g['run'].return_value='PID COMMAND\n10 docker-init\n11 python\n12 java'
        with self.assertRaisesRegex(SystemExit,'Worker busy'):
            self.g['main']('--sql-deploy')
        self.assertEqual(self.profile.read_text(),self.initial)

    def test_sql_rollback_on_health_failure(self):
        self.setup_sql()
        self.old['healthy'].side_effect=[RuntimeError('health'),None]
        with self.assertRaisesRegex(RuntimeError,'health'):
            self.g['main']('--sql-deploy')
        self.assertEqual(self.profile.read_text(),self.initial)

    def test_registry_check_failure_restores_native(self):
        self.setup_organization()
        self.g['run'].return_value='404'
        with self.assertRaisesRegex(SystemExit,'registry authentication'):
            self.g['main']('--org-deploy')
        self.assertEqual(self.initial,self.profile.read_text())


class ComposeTest(unittest.TestCase):
    def test_upgrade_from_briefing(self):
        scripts=Path(__file__).resolve().parent
        fixture=runpy.run_path(str(scripts/'test-release-134-briefing.py'))['BriefingTest']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        fixture.test_compose()
        mod=runpy.run_path(str(scripts/'server-140.py'))
        g=mod['main'].__globals__
        stage=fixture.folder/'stage'
        stage.mkdir()
        g['HERE']=stage
        overlay=mod['overlay']
        (stage/overlay).write_bytes((scripts.parent/overlay).read_bytes())
        for name in ('images-140.lock','probe-134-windows.py'):
            (stage/name).write_bytes((scripts/name).read_bytes())
        refs=mod['locked']()
        compose=mod['compose']
        def check_compose(*args,**kwargs):
            if 'run' in args:
                return 'PASS '+next(s for s in args if s in mod['all_services'])+' TLS, pool mock'
            self.assertIn('config',args)
            return compose(*args,**kwargs)
        g['compose']=check_compose
        mod['preflight'](refs)
        helper,profile=mod['helper'],mod['profile']
        helper.write_text(helper.read_text().replace(mod['anchor'],mod['anchor']+' -f '+str(overlay)))
        profile.write_text(mod['old']['config'](profile.read_text(),refs))
        overlay.write_bytes((stage/overlay).read_bytes())
        deployed=json.loads(compose('config','--format','json'))['services']
        for service,repo in mod['all_services'].items():
            self.assertEqual(deployed[service]['image'],refs[repo][0])
        for service in mod['added']:
            self.assertTrue(deployed[service]['read_only'])
            self.assertFalse(deployed[service].get('ports'))
            self.assertEqual(deployed[service]['environment']['CORE_PG_POOL_SERVICE'],service)


if __name__=='__main__':
    unittest.main()
