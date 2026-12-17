"""Overlay only the OSS trial modules onto existing local images. No registry or compose changes."""
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
reader = root / 'data-studio-worker/reader'
services = root / 'voice-auth-backend/app/services'
docker = ['docker', '--context', 'desktop-linux']
files = {
    'studio-worker': [
        (reader/'oss_parquet_storage.py', '/app'),
        (reader/'oss_parquet_storage.py', '/opt/studio-worker'),
        (reader.parent/'app/batch_storage.py', '/opt/studio-worker/app'),
        (services/'studio_dispatcher.py', '/app/app/services'),
        (services/'studio_forensic_window_worker.py', '/app/app/services'),
    ],
    'studio-api': [
        (reader/'oss_parquet_storage.py', '/app'),
        (services/'studio_historical_validation.py', '/app/app/services'),
    ],
    'parquet-reader': [
        (reader/'oss_parquet_storage.py', '/opt/reader'),
        (reader/'historical_validation_store.py', '/opt/reader'),
        (reader/'historical_diff.py', '/opt/reader'),
        (reader/'historical_review_artifact.py', '/opt/reader'),
    ],
}


def build():
    if (root/'.env.native-mode').read_text().strip() != 'STUDIO_COMPOSE_TARGET=1':
        raise SystemExit('LOCAL_DOCKER_REQUIRED')
    for name, sources in files.items():
        base = 'coreanalytics-windows-' + name
        subprocess.run([*docker, 'image', 'inspect', base+':candidate'], stdout=subprocess.DEVNULL, check=True)
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            lines = ['FROM ' + base + ':candidate']
            for source, target in sources:
                shutil.copyfile(source, Path(tmp)/source.name)
                lines.append(f'COPY --chmod=644 {source.name} {target}/')
            (Path(tmp)/'Dockerfile').write_text('\n'.join(lines)+'\n')
            subprocess.run([*docker, 'build', '--pull=false', '--network=none', '--platform=linux/amd64',
                            '--provenance=false', '--load', '-t', base+':oss-candidates-local', tmp], check=True)


if __name__ == '__main__':
    build()
