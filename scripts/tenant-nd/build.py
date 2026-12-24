"""Assemble a clean, non-secret release. No runtime files, local accounts or private .env files."""
import hashlib
import os
from pathlib import Path
import re
import runpy
import shutil
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CACHE = ROOT/'.release-backups/tenant-nd'
sys.path.insert(0, str(HERE.parent/'unified-studio'))
import local

def package():
    local.check_local()
    stage = Path(tempfile.mkdtemp(dir=CACHE, prefix='release-'))
    wheel = CACHE/'waitress-3.0.2-py3-none-any.whl'
    if hashlib.sha256(wheel.read_bytes()).hexdigest()!='c56d67fd6e87c2ee598b76abdd4e96cfad1f24cacdea5078d382b1f9d7b5ed2e':
        raise RuntimeError('Invalid pinned WSGI wheel')
    shutil.copyfile(HERE.parent/'verify-image-131.py',stage/'verify-image-131.py')
    code = stage/'code'
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(code)
    shutil.copyfile(HERE.parent/'unified-studio/service.py', code/'tenant_service.py')
    shutil.copyfile(HERE/'gateway.py',code/'gateway.py')
    for file in ['runtime.py','services.json','directory.sql','architecture.sql','workspace.sql','images.lock','location.conf','server.py','probe.py']:
        shutil.copyfile(HERE/file, stage/file)
    ddl, suffix, roles = local.schema({'preview':'__PREVIEW__'})
    if re.search(r"(?im)^(?:copy|insert|update|delete|set role|create database|alter database)\b|ronald|@jec\.co\.id|https?://|password\s+'",ddl):
        raise RuntimeError('Review template before packaging')
    (stage/'structure.sql').write_text('CREATE EXTENSION pgcrypto;\n'+''.join('CREATE ROLE '+r+' NOLOGIN;\n' for r in roles)+ddl+'\n'+suffix)
    base = runpy.run_path(str(HERE.parent/'build-production-134-windows.py'))
    for dist in base['frontend'](briefing=True,studio_release=True,registry=True,tenant=True):
        bundle = b''.join(p.read_bytes() for p in (dist/'assets').glob('*.js'))
        if not all(k.encode() in bundle for k in ['nitrasanata-dharma','/voice-api/api/nd/','/briefing-data/idx.json','/briefing-data/lasik.json','1.4.0']):
            raise RuntimeError('Missing organization or native release features')
        shutil.copytree(dist/'assets',stage/'web/assets')
        shutil.copyfile(dist/'index.html',stage/'web/index.html')
    for file in stage.rglob('*'):
        file.chmod(0o755 if file.is_dir() else 0o644)
    (CACHE/'current').write_text(stage.name)
    print(stage)

if __name__=='__main__':
    package()
