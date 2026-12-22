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
        self.g.update(compose=compose,verify_current=MagicMock(return_value={k:v[1] for k,v in refs.items()}),
                      preflight=MagicMock(),check_web=MagicMock(),validate_backup=MagicMock())
        self.old.update(verify=lambda ref,digest:digest,healthy=MagicMock(),migrate=MagicMock())
        for key,value in [('tempfile.mkdtemp',str(self.backup)),('getpass.getpass','fake'),('time.sleep',None),('sys.stdin.isatty',True)]:
            mock=patch(key,return_value=value)
            mock.start()
            self.addCleanup(mock.stop)

    def test_preflight(self):
        self.g['main']('--preflight')
        self.assertEqual(self.steps,[])
        self.assertFalse(self.old['migrate'].call_args.kwargs['commit'])
        self.assertEqual(self.profile.read_text(),self.before)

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
