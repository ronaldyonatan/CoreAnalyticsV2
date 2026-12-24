"""Build a self-contained macOS command using only the verified production UI."""
import base64
import hashlib
import io
from pathlib import Path
import subprocess
import tempfile
import zipfile

from update_themes import NEW, validate

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUTPUT = ROOT/'output/CoreAnalytics-1.4.0-Update-Production.command'
DEPLOY = 'scripts/deploy-production-nd-themes.sh'


def build():
    marker = (ROOT/'.env.native-mode').read_bytes()
    if marker != b'STUDIO_COMPOSE_TARGET=1\n':
        raise SystemExit('Build on the local Mac only')
    subprocess.run(['/bin/bash', DEPLOY, '--local'], cwd=ROOT, check=True)
    web = ROOT/'.release-backups/tenant-nd'/('themes-'+NEW[:12])/'web'
    assets = validate(web)
    scripts = [DEPLOY, 'scripts/deploy-production-140.sh',
               'scripts/tenant-nd/update_login.py', 'scripts/tenant-nd/update_themes.py']
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('.env.native-mode', marker)
        for path in [*(ROOT/name for name in scripts), web/'index.html',
                     *(web/'assets'/name for name in assets)]:
            if path.is_symlink() or not path.is_file():
                raise ValueError(path)
            archive.write(path, str(path.relative_to(ROOT)))
    content = payload.getvalue()
    header = (HERE/'themes.command.in').read_bytes().replace(
        b'@PACKAGE_HASH@', hashlib.sha256(content).hexdigest().encode())
    encoded = base64.b64encode(content)
    OUTPUT.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT.parent) as tmp:
        candidate = Path(tmp)/OUTPUT.name
        with candidate.open('wb') as out:
            out.write(header.rstrip()+b'\n# PACKAGE DATA\n')
            for i in range(0, len(encoded), 4096):
                out.write(b'#'+encoded[i:i+4096]+b'\n')
        candidate.chmod(0o700)
        subprocess.run(['/bin/bash', '-n', candidate], check=True)
        subprocess.run([candidate, '--local'], cwd=tmp, check=True)
        candidate.replace(OUTPUT)
    print(OUTPUT)


if __name__ == '__main__':
    build()
