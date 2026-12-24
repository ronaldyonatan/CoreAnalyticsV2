"""Pinned static dashboard update on top of the dedicated PT Workspace release."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys

import update_login as ui

PREVIOUS = 'b19c927952add8f3d974e979a5e5ede5546cf03fc6eb1abb24d60f2a9b3f9590'
GATEWAY = '26d68220558b642f8d45d89045dc35bd487c6b6c25e282a25510e39c37169a05'
NEW = 'cd70407bc5c199796221fe1d656690109e24ec80869a953df89064abd441e87c'
ASSETS = 'f115efbb0f8dfc88f0674d880b8761415b96eed3fc79b1b8f40ed372401b9f5d'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def validate(web):
    index = web/'index.html'
    require(not index.is_symlink() and ui.digest(index) == NEW, 'Unexpected UI version')
    paths = sorted((web/'assets').iterdir())
    require(len(paths) == 24 and all(
        p.is_file() and not p.is_symlink() and re.fullmatch(r'[\w-]+-[\w-]{8}\.(js|css|png)', p.name)
        for p in paths), 'Unexpected dashboard files')
    files = {p.name: ui.digest(p) for p in paths}
    manifest = ''.join(f'{name} {digest}\n' for name, digest in files.items())
    require(hashlib.sha256(manifest.encode()).hexdigest() == ASSETS, 'Asset digest mismatch')
    return files


def deploy(mode):
    base, stage = ui.BASE, ui.STAGE
    active = base/'release-gtj5548o'
    require(mode in ('--check', '--apply', '--verify', '--rollback') and os.geteuid() == 0
            and stage.parent == base and (base/'active').read_text().strip() == str(active)
            and ui.digest(active/'code/gateway.py') == GATEWAY, 'Expected dedicated PT Workspace')
    files = validate(stage/'web')
    sys.path.insert(0, str(active))
    import server as s
    os.chdir(s.ROOT)
    require((s.ROOT/'.env.native-mode').read_text().strip() == 'STUDIO_COMPOSE_TARGET=2'
            and str(s.OVERLAY) in s.HELPER.read_text(), 'Expected native production overlay')
    web = s.container('voice-dashboard')
    roots = [base/'live', active/'web']
    mounts = json.loads(s.docker('inspect', '--format', '{{json .Mounts}}', web))
    require(not any(m['Destination'].startswith(s.HTML) for m in mounts), 'Mounted UI, stop')
    before = s.baseline()
    require(len(before) == 11 and web.startswith(before['coreanalytics-native-voice-dashboard-1']),
            'Unexpected native services')
    expected = NEW if mode in ('--rollback', '--verify') else PREVIOUS
    require(all(ui.digest(root/'index.html') == expected for root in roots)
            and s.docker('exec', web, 'sha256sum', s.HTML+'/index.html').split()[0] == expected,
            'Unexpected dashboard version. Verify the active release before continuing.')
    for root in roots:
        for name, digest in files.items():
            path = root/'assets'/name
            if path.exists() or expected == NEW:
                require(not path.is_symlink() and ui.digest(path) == digest, 'Asset conflict: '+name)
    if expected == NEW:
        require(ui.digest(stage/'previous.html') == PREVIOUS, 'Missing previous UI')
        running = s.docker('exec', web, 'sha256sum', *[s.HTML+'/assets/'+n for n in files])
        require([line.split()[0] for line in running.splitlines()] == list(files.values()),
                'Running assets mismatch')
    s.check_active()
    require(s.baseline() == before, 'Concurrent deployment')
    if mode == '--apply':
        # Record the backup location before switching, including on SSH interruption.
        s.atomic(base/'themes-active', str(stage))
    if mode in ('--apply', '--rollback'):
        ui.update(mode, previous=PREVIOUS, revision=NEW, asset_count=len(files))
    print('PASS dashboard', mode)


if __name__ == '__main__':
    with open('/run/lock/coreanalytics-131.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(sys.argv[1])
