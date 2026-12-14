"""Verify the exact Docker config digest when the daemon reports a manifest ID."""
import hashlib
import json
import sys
import tarfile


def verify(stream, expected):
    # Inspect only metadata, never extract any layer onto the host.
    config_paths = {expected[7:] + '.json', 'blobs/sha256/' + expected[7:]}
    configs = {}
    manifest = None
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for item in archive:
            if item.name not in config_paths and item.name != 'manifest.json':
                continue
            if not item.isfile() or item.size > 16 * 1024 * 1024:
                raise ValueError('metadata tidak valid')
            data = archive.extractfile(item).read()
            if item.name == 'manifest.json':
                if manifest is not None:
                    raise ValueError('manifest ganda')
                manifest = json.loads(data)
            elif item.name in configs:
                raise ValueError('konfigurasi ganda')
            elif 'sha256:' + hashlib.sha256(data).hexdigest() == expected:
                configs[item.name] = json.loads(data)
    while stream.read(1024 * 1024):
        pass
    if not isinstance(manifest, list) or len(manifest) != 1:
        raise ValueError('dibutuhkan satu manifest')
    config = configs.get(manifest[0]['Config'])
    if not config or (config.get('os'), config.get('architecture')) != ('linux', 'amd64'):
        raise ValueError('digest konfigurasi atau platform berbeda dari image yang diuji')


if __name__ == '__main__':
    try:
        verify(sys.stdin.buffer, sys.argv[1])
    except (ValueError, KeyError, TypeError, tarfile.TarError) as exc:
        raise SystemExit(f'Verifikasi arsip image gagal ({exc}).') from None
