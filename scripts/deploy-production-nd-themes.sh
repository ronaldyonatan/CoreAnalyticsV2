#!/bin/bash
# CoreAnalytics 1.4.0, Workspace -> themes. Static files only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=1
mode=${1:---local}
[[ $# -le 1 ]] || { echo 'Pilih satu opsi saja.' >&2; exit 2; }
case "$mode" in
  --connect) exec bash scripts/deploy-production-140.sh --connect ;;
  --deploy) mode=--auto ;;
  --local|--check|--apply|--auto|--verify|--public|--rollback) ;;
  *) echo 'Gunakan --deploy untuk SSH dan pembaruan, atau --local, --connect, --check, --apply, --verify, --public, --rollback.' >&2; exit 2 ;;
esac
cache=.release-backups/tenant-nd
archive="$cache/themes-cd70407bc5c1.tgz"
if [[ $mode == --local || $mode == --apply || $mode == --auto || $mode == --check ]]; then
  python3 -B - "$archive" <<'PY'
import runpy, shutil, sys, tarfile, tempfile
from pathlib import Path
scripts = Path('scripts/tenant-nd')
sys.path.insert(0, str(scripts))
from update_themes import NEW, validate
out = Path(sys.argv[1])
out.parent.mkdir(parents=True, exist_ok=True)
bundle = out.parent/('themes-'+NEW[:12])
if not bundle.exists():
    builder = runpy.run_path('scripts/build-production-134-windows.py')
    builder['CACHE'].mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        stage = Path(temp)/'release'
        for dist in builder['frontend'](briefing=True, studio_release=True, registry=True, tenant=True):
            shutil.copytree(dist/'assets', stage/'web/assets')
            shutil.copyfile(dist/'index.html', stage/'web/index.html')
        validate(stage/'web')
        stage.rename(bundle)
files = validate(bundle/'web')
with tarfile.open(out, 'w:gz', format=tarfile.GNU_FORMAT) as tar:
    for name in ('update_themes.py', 'update_login.py'):
        tar.add(scripts/name, arcname=name, recursive=False)
    tar.add(bundle/'web/index.html', arcname='web/index.html', recursive=False)
    for name in files:
        tar.add(bundle/'web/assets'/name, arcname='web/assets/'+name, recursive=False)
print('PASS paket tampilan production, 24 aset, tanpa konfigurasi lokal atau migrasi')
PY
fi
if [[ $mode == --local ]]; then exit 0; fi

public() {
  python3 -B - "$1" <<'PY'
import hashlib, subprocess, sys
from pathlib import Path
sys.path.insert(0, 'scripts/tenant-nd')
from update_themes import PREVIOUS, NEW, require, validate
expected = NEW if sys.argv[1] == 'new' else PREVIOUS
def get(path):
    data = subprocess.check_output(['/usr/bin/curl','--compressed','--max-time','25','--retry','1','-fsS',
        '-H','Cache-Control: no-cache','https://coreanalytics.jec.co.id/'+path])
    return hashlib.sha256(data).hexdigest()
for path in ('?core_view=login&mode=manual','?core_view=organization'):
    require(get(path) == expected, 'Versi publik berbeda. Periksa status sebelum mengulang deploy.')
if expected == NEW:
    web = Path('.release-backups/tenant-nd')/('themes-'+NEW[:12])/'web'
    for name, digest in validate(web).items():
        require(get('assets/'+name) == digest, 'Aset publik berbeda: '+name)
code = subprocess.check_output(['/usr/bin/curl','--max-time','15','-sS','-o','/dev/null','-w','%{http_code}',
        '-H','X-Core-Organization: nitrasanata-dharma','https://coreanalytics.jec.co.id/voice-api/api/nd/registry'])
require(code == b'401', 'Periksa akses PT tanpa sesi')
print('PASS HTTPS, organisasi dan akses registry tanpa login ditolak', expected[:12])
PY
}
if [[ $mode == --public ]]; then public new; exit 0; fi
socket="$HOME/.ssh/coreanalytics-140-control"
target=root@192.167.10.5
if [[ $mode == --auto || $mode == --verify ]]; then
  # Retry only the SSH handshake, never a transfer or a partially applied release.
  until bash scripts/deploy-production-140.sh --connect; do
    status=$?
    [[ $status == 255 && -t 0 ]] || exit "$status"
    echo 'Jika SSH timeout, periksa jaringan kantor atau VPN dan akses ke server.'
    IFS= read -rs -p 'Tekan Enter untuk mencoba SSH lagi atau Q lalu Enter untuk keluar. ' choice || exit 130
    printf '\n'
    [[ -z "$choice" ]] || exit 130
  done
fi
[[ -S "$socket" && -O "$socket" && ! -L "$socket" ]] && ssh -S "$socket" -O check "$target" || {
  echo 'Jalankan bash scripts/deploy-production-140.sh --connect di Terminal Mac.' >&2
  exit 1
}
remote() {
  ssh -T -S "$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false "$target" \
    "set -eu; umask 077; cd /root/project/coreanalytics; test \"\$(cat .env.native-mode)\" = STUDIO_COMPOSE_TARGET=2; cd /root/coreanalytics-nd; $1"
}
if [[ $mode == --auto ]]; then
  # Do not rely on a potentially cached public page to decide whether to upload.
  current=$(remote 'sha256sum live/index.html' </dev/null)
  mode=$(python3 -IB - "${current%% *}" <<'PY'
import sys
sys.path.insert(0, 'scripts/tenant-nd')
from update_themes import NEW, PREVIOUS
if sys.argv[1] == NEW:
    print('--verify')
elif sys.argv[1] == PREVIOUS:
    print('--apply')
else:
    raise SystemExit('Versi server tidak dikenali. Pembaruan dihentikan sebelum mengirim berkas.')
PY
)
  if [[ $mode == --verify ]]; then
    echo 'Versi ini sudah terpasang. Menjalankan verifikasi saja.'
  else
    echo 'Versi Workspace sesuai. Memeriksa, memasang, lalu memverifikasi tampilan.'
  fi
fi
case "$mode" in
  --check|--apply)
    public old
    sum=$(shasum -a 256 "$archive" | awk '{print $1}')
    [[ $sum =~ ^[0-9a-f]{64}$ ]]
    remote "stage=\$(mktemp -d /root/coreanalytics-nd/themes-XXXXXX)
      echo \"Stage \$stage\"
      cat >\"\$stage/patch.tgz\"
      echo \"$sum  \$stage/patch.tgz\" | sha256sum -c -
      tar --no-same-owner -xzf \"\$stage/patch.tgz\" -C \"\$stage\"
      python3 -Bu \"\$stage/update_themes.py\" --check
      if test '$mode' = --apply; then
        python3 -Bu \"\$stage/update_themes.py\" --apply
        python3 -Bu \"\$stage/update_themes.py\" --verify
      fi" < "$archive" ;;
  --verify|--rollback)
    remote "stage=\$(cat themes-active); test \"\$(dirname \"\$stage\")\" = /root/coreanalytics-nd
      python3 -Bu \"\$stage/update_themes.py\" '$mode'" ;;
esac
case "$mode" in
  --apply|--verify)
    public new
    echo 'BERHASIL — Tampilan production terpasang dan terverifikasi.' ;;
  --rollback) public old ;;
esac
