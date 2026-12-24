"""Exercise the packaged static update and its recovery using only temporary files."""
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import update_login as ui
import update_themes as theme
import update_workspace as workspace


def run(base):
    cache = base.parent
    stage = base/'themes-test'
    active = base/'release-gtj5548o'
    previous = cache/workspace.PACKAGE
    assert (theme.PREVIOUS, theme.GATEWAY) == (workspace.NEW_UI, workspace.NEW_GATE)
    with tarfile.open(cache/('themes-'+theme.NEW[:12]+'.tgz')) as archive:
        for item in archive:
            assert item.isfile() and (item.name in ('update_themes.py', 'update_login.py', 'web/index.html')
                or Path(item.name).parent == Path('web/assets'))
            archive.extract(item, stage, filter='data')
    for script in ('update_themes.py','update_login.py'):
        assert ui.digest(stage/script) == ui.digest(Path(__file__).with_name(script))
    for root in (active/'web', base/'live', base/'nginx'):
        shutil.copytree(previous/'web', root)
    (active/'code').mkdir()
    shutil.copyfile(previous/'code/gateway.py', active/'code/gateway.py')
    (base/'active').write_text(str(active))
    (base/'helper').write_text(str(base/'dashboard.json'))
    (base/'.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=2')
    native = {'coreanalytics-native-voice-dashboard-1':'cafe', **{str(i):str(i) for i in range(10)}}

    def docker(*args):
        if args[0] == 'inspect':
            return '[]'
        if args[0] == 'cp':
            shutil.copytree(args[1], base/'nginx/assets', dirs_exist_ok=True)
            return ''
        assert args[:3] == ('exec', 'cafe', 'sha256sum')
        return '\n'.join(ui.digest(base/f[1:])+'  '+f for f in args[3:])

    fail = True
    def check():
        nonlocal fail
        current = ui.digest(base/'nginx/index.html')
        assert current == ui.digest(base/'live/index.html') == ui.digest(active/'web/index.html')
        if fail and current == theme.NEW:
            fail = False
            raise RuntimeError('simulated health failure')

    fake = SimpleNamespace(ROOT=base, OVERLAY=base/'dashboard.json', HELPER=base/'helper',
        require=theme.require, docker=docker, baseline=lambda:native, container=lambda n:'cafe',
        HTML='/nginx', check_active=check, atomic=lambda path,content:path.write_text(content),
        put=lambda cid,src,dst:shutil.copyfile(src, base/dst[1:]))
    with patch.dict(sys.modules, server=fake), patch.object(os, 'geteuid', return_value=0), \
            patch.multiple(ui, BASE=base, STAGE=stage):
        theme.deploy('--check')
        try:
            theme.deploy('--apply')
            raise AssertionError('Expected automatic recovery')
        except RuntimeError as ex:
            assert str(ex) == 'simulated health failure'
        theme.deploy('--check')
        theme.deploy('--apply')
        theme.deploy('--verify')
        assert (base/'themes-active').read_text() == str(stage)
        theme.deploy('--rollback')
        theme.deploy('--check')
        asset = next((stage/'web/assets').glob('*.js'))
        asset.write_bytes(b'corrupt')
        try:
            theme.deploy('--apply')
            raise AssertionError('Corrupted archive accepted')
        except RuntimeError as ex:
            assert str(ex) == 'Asset digest mismatch'
        assert ui.digest(base/'nginx/index.html') == theme.PREVIOUS
        print('PASS local simulation, automatic recovery, rollback and corrupted asset rejection')


if __name__ == '__main__':
    cwd = Path.cwd()
    with tempfile.TemporaryDirectory(dir=cwd/'.release-backups/tenant-nd') as tmp:
        try:
            run(Path(tmp))
        finally:
            os.chdir(cwd)
