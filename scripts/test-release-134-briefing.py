"""Rehearse the production overlay in the Windows fixture. No SSH, DB or service changes."""
import importlib.util
import json
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

scripts = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('briefing',scripts/'server-134-briefing.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
windows_tests = runpy.run_path(str(scripts/'test-release-134-windows.py'))


class BriefingTest(unittest.TestCase):
    def setUp(self):
        fixture = windows_tests['ReleaseTest']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.folder = fixture.work
        lock = 'images-134-briefing.lock'
        (self.folder/lock).write_bytes((scripts/lock).read_bytes())
        self.refs = release.locked()
        self.text = fixture.next_text
        self.helper = fixture.next_helper
        release.HELPER.write_text(self.helper)
        release.PROFILE.write_text(self.text)
        release.windows['OVERLAY'].write_text(release.windows['overlay']())
        self.old = (self.text,self.helper,18080,release.OLD)
        self.enterContext(patch.object(release,'STAGE',self.folder))
        self.enterContext(patch.object(release,'DATA',self.folder))
        for key in release.FILES:
            (self.folder/key).write_text('{"checkedAt":"before"}')
        self.enterContext(patch.dict(os.environ,{'DOCKER_CONTEXT':'desktop-linux'}))

    def test_compose(self):
        settings,helper = release.candidate(self.refs,self.text,self.helper)
        release.HELPER.write_text(helper)
        release.PROFILE.write_text(settings)
        release.OVERLAY.write_text(release.overlay(self.refs))
        services = json.loads(release.compose('config','--format','json'))['services']
        self.assertEqual(services['voice-dashboard']['image'],self.refs['voice-dashboard'][0])
        self.assertTrue(services['voice-dashboard']['volumes'][0]['read_only'])
        for name in release.JOBS:
            job = services[name]
            self.assertEqual(job['image'],self.refs[release.SYNC][0])
            self.assertEqual(job['user'],'65532:65532')
            self.assertTrue(job['read_only'])
            self.assertEqual(list(job['networks']),['briefing-public'])
            self.assertEqual(len(job['volumes']),1)
            self.assertEqual(job['volumes'][0]['target'],'/out')

    def test_failed_health_restores_only_frontend(self):
        new = (release.windows['config'](self.text,{release.DASH:self.refs[release.DASH]}),
               self.helper.replace(release.ANCHOR,release.ANCHOR+release.EXTRA))
        backup = self.folder/'backup'
        backup.mkdir()
        with patch.object(release,'seed'),patch.object(release.tempfile,'mkdtemp',return_value=str(backup)), \
             patch.object(release,'compose') as cmd,patch.object(release,'healthy',side_effect=[SystemExit('health'),None]):
            with self.assertRaisesRegex(SystemExit,'health'):
                release.switch(self.refs,self.old,new,{})
            self.assertEqual(release.PROFILE.read_text(),self.text)
            self.assertEqual(release.HELPER.read_text(),self.helper)
            self.assertFalse(release.OVERLAY.exists())
            self.assertNotIn('voice-auth',str(cmd.call_args_list))
            cmd.assert_any_call('rm','-s','-f',*release.JOBS)
            self.assertEqual(cmd.call_args.args,(*release.UP,release.DASH))

    def test_seed_alone_does_not_pass_deploy_health(self):
        def fake(*args):
            url=args[-1]
            if url.endswith('.txt'):return '1.3.4'
            if url.endswith('/'):return '<div id="root">'
            if url.endswith('/access'):return '401'
            return json.dumps({'schema':1,'checkedAt':'before','reports':{'JECX':{}},
                               'checks':{'JECX':'current'},'sources':[{'pages':1}]})
        with patch.object(release,'run',side_effect=fake),patch.object(release.time,'sleep'), \
             patch.object(release,'active') as active:
            with self.assertRaisesRegex(SystemExit,'Verifikasi HTTP'):
                release.healthy(18080,self.refs,{key:'before' for key in release.FILES})
            active.assert_not_called()

    def test_preflight_never_switches(self):
        with patch.object(release,'inspect_config',return_value=self.old),patch.object(release,'healthy'), \
             patch.object(release,'preflight') as probe,patch.object(release,'switch') as switch:
            release.main('--preflight')
            probe.assert_called_once()
            switch.assert_not_called()
            self.assertEqual(release.PROFILE.read_text(),self.text)
            self.assertFalse(release.OVERLAY.exists())

    def test_unknown_dashboard_blocked(self):
        with patch.object(release,'inspect_config',return_value=(*self.old[:3],'other')),patch.object(release,'switch') as switch:
            with self.assertRaises(SystemExit):
                release.main('--deploy')
            switch.assert_not_called()


if __name__=='__main__':
    unittest.main(verbosity=2)
