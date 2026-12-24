"""Apply or revert the static login patch on the existing dedicated 1.4.0 dashboard."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys

BASE = Path('/root/coreanalytics-nd')
STAGE = Path(__file__).resolve().parent
OLD = '4fff4202e1a83392ec1bc490990fc853faf04a963de510a3709d2bfcd9b8255f'
NEW = 'f32863093a18add197b8d9383882dee20cafa5c36c2afb75ca435d91641b5e0b'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def update(mode, previous=OLD, revision=NEW, switch_service=None, asset_count=25):
    if STAGE.parent != BASE or os.geteuid() != 0 or mode not in ('--apply', '--rollback'):
        raise RuntimeError('Expected a staged PT dashboard update')
    active = Path((BASE/'active').read_text().strip()).resolve()
    if active != BASE/'release-gtj5548o':
        raise RuntimeError('Unexpected active release')
    sys.path.insert(0, str(active))
    import server as s

    os.chdir(s.ROOT)
    s.require((s.ROOT/'.env.native-mode').read_text().strip() == 'STUDIO_COMPOSE_TARGET=2'
              and str(s.OVERLAY) in s.HELPER.read_text(), 'Unexpected production configuration')
    before = s.baseline()
    web = s.container('voice-dashboard')
    mounts = json.loads(s.docker('inspect', '--format', '{{json .Mounts}}', web))
    s.require(not any(m['Destination'].startswith(s.HTML) for m in mounts), 'Mounted UI, stop')
    s.require(len(before) == 11 and web.startswith(before['coreanalytics-native-voice-dashboard-1']),
              'Unexpected services')
    roots = [BASE/'live', active/'web']
    backup = STAGE/'previous.html'
    patch = STAGE/'web/index.html'
    applying = mode == '--apply'
    expected = previous if applying else revision
    index = s.HTML+'/index.html'

    def running_hash():
        return s.docker('exec', web, 'sha256sum', index).split()[0]

    s.require(all(digest(root/'index.html') == expected for root in roots)
              and running_hash() == expected and digest(patch) == revision, 'Dashboard version mismatch')
    s.check_active()
    if applying:
        if not backup.exists():
            shutil.copyfile(roots[0]/'index.html', backup)
        assets = STAGE/'web/assets'
        extra = STAGE/'extra'
        extra.mkdir(exist_ok=True)
        extra.chmod(0o755)
        files = list(assets.iterdir())
        s.require(len(files) == asset_count, 'Incomplete dashboard')
        for src in files:
            s.require(src.is_file() and not src.is_symlink() and re.fullmatch(r'[\w.-]+', src.name)
                      and src.name[0] != '.', 'Invalid asset')
            if not (active/'web/assets'/src.name).exists():
                s.require(re.fullmatch(r'[\w.-]+-[\w-]{8}\.(js|css)', src.name), 'Not a hashed chunk')
                shutil.copyfile(src, extra/src.name)
                (extra/src.name).chmod(0o644)
            for root in roots:
                dst = root/'assets'/src.name
                if not dst.exists():
                    tmp = dst.with_suffix('.nd-new')
                    shutil.copyfile(src, tmp)
                    tmp.chmod(0o644)
                    tmp.replace(dst)
                s.require(digest(src) == digest(dst), 'Asset conflict')
        # Upload only new hashed chunks. Open tabs can continue to load the old ones.
        if any(extra.iterdir()):
            s.docker('cp', str(extra)+'/.', web+':'+s.HTML+'/assets/')
        hashes = s.docker('exec', web, 'sha256sum', *[s.HTML+'/assets/'+f.name for f in files])
        s.require([line.split()[0] for line in hashes.splitlines()] == [digest(f) for f in files],
                  'Running dashboard chunk mismatch')
        print('PASS all dashboard assets verified before switch')
    s.require(digest(backup) == previous and running_hash() == expected and s.baseline() == before,
              'Backup mismatch or concurrent release')

    def switch(page):
        if switch_service:
            switch_service(page == patch)
        for root in roots:
            s.atomic(root/'index.html', page.read_text())
        s.put(web, page, index)
        s.require(running_hash() == digest(page), 'Dashboard switch failed')
        s.check_active()
        s.require(s.baseline() == before, 'Native services changed')

    try:
        switch(patch if applying else backup)
    except BaseException:
        switch(backup if applying else patch)
        print('Previous dashboard restored')
        raise
    print('PASS', mode, len(before), 'native container IDs unchanged', running_hash())


if __name__ == '__main__':
    with open('/run/lock/coreanalytics-131.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        update(sys.argv[1])

