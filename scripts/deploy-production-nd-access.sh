#!/bin/bash
# Dedicated PT 1.4.0. The EA release has a separate, PT-only migration.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=1
mode=${1:---check}
release=access
if [[ ${2:-} == --architecture ]]; then release=architecture; fi
if [[ ${2:-} == --workspace ]]; then release=workspace; fi
case "$mode" in
  --connect) exec bash scripts/deploy-production-140.sh --connect ;;
  --local|--public|--check|--apply|--verify|--rollback) ;;
  *) echo 'Use --connect, --local, --public, --check, --apply, --verify or --rollback' >&2; exit 2 ;;
esac
cache=.release-backups/tenant-nd
archive="$cache/$release-ui.tgz"
sum=$(python3 -B - "$archive" "$release" <<'PY'
import hashlib,sys,tarfile,re
from pathlib import Path
sys.path.insert(0,'scripts/tenant-nd')
import update_access as patch
import update_architecture as ea
from update_login import digest
out=Path(sys.argv[1])
architecture=sys.argv[2]=='architecture'
workspace=sys.argv[2]=='workspace'
if workspace:
    import update_workspace as ws
version=ws if workspace else ea if architecture else patch
bundle=out.parent/(version.PACKAGE if architecture or workspace else 'release-0t4ybx9y')
scripts=Path('scripts/tenant-nd')
web=bundle/'web'
assert digest(bundle/'code/gateway.py')==version.NEW_GATE
assert digest(web/'index.html')==version.NEW_UI
assert digest(bundle/'code/tenant_service.py')==patch.STUDIO
assets=list((web/'assets').iterdir())
assert len(assets)==(version.ASSETS if architecture or workspace else 25) and all(f.is_file() and not f.is_symlink() and re.fullmatch(r'[\w.-]+',f.name) for f in assets)
assert all(any(key in f.read_bytes() for f in assets) for key in
           [b'PT administration',b'org-password-page',b'/voice-api/api/nd/',b'change-password'])
with tarfile.open(out,'w:gz',format=tarfile.GNU_FORMAT) as tar:
    if workspace:
        assert digest(bundle/'workspace.sql')==digest(scripts/'workspace.sql')==ws.MIGRATION
        assert digest(scripts/'gateway.py')==ws.NEW_GATE and digest(scripts/'mail_worker.py')==ws.WORKER
        assert all(any(k in f.read_bytes() for f in assets) for k in [b'External Guests',b'Organization features',b'Email Invitations',b'Presentation Designer'])
        for filename in ['update_workspace.py','update_architecture.py','mail_worker.py','workspace.sql']:
            tar.add(scripts/filename,arcname=filename)
    if architecture:
        assert digest(bundle/'architecture.sql')==digest(scripts/'architecture.sql')==ea.MIGRATION
        assert digest(scripts/'gateway.py')==ea.NEW_GATE
        assert all(any(k in f.read_bytes() for f in assets) for k in [b'Usage Dashboard',b'pt-usage-stats',b'ea-organization'])
        tar.add(scripts/'update_architecture.py',arcname='update_architecture.py')
        tar.add(bundle/'architecture.sql',arcname='architecture.sql')
    tar.add(bundle/'code/gateway.py',arcname='gateway.py')
    for name in ['update_access.py','update_login.py']:
        tar.add(scripts/name,arcname=name)
    tar.add(web/'index.html',arcname='web/index.html')
    tar.add(web/'assets',arcname='web/assets')
print(digest(out))
PY
)
echo 'PASS paket UI dan gateway PT, tanpa data pengguna atau konfigurasi privat'
if [[ $mode == --local ]]; then exit 0; fi
if [[ $mode != --public ]]; then
socket="$HOME/.ssh/coreanalytics-140-control"
target=root@192.167.10.5
[[ -S "$socket" && -O "$socket" && ! -L "$socket" ]] && ssh -S "$socket" -O check "$target" || {
  echo "Jalankan bash scripts/deploy-production-140.sh --connect dulu." >&2
  exit 1
}
remote_access() {
  ssh -T -S "$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false "$target" \
    "set -eu; umask 077; cd /root/project/coreanalytics; test \"\$(cat .env.native-mode)\" = STUDIO_COMPOSE_TARGET=2; cd /root/coreanalytics-nd; $1"
}
if [[ $mode == --apply || $mode == --check ]]; then
  remote_access "d=\$(mktemp -d /root/coreanalytics-nd/$release-XXXXXX)
    echo \"Stage \$d\"
    cat >\"\$d/patch.tgz\"
    echo \"$sum  \$d/patch.tgz\" | sha256sum -c -
    (umask 022; tar --no-same-owner -xzf \"\$d/patch.tgz\" -C \"\$d\")
    python3 -Bu \"\$d/update_$release.py\" '$mode'
    if test '$mode' = --apply; then printf '%s' \"\$d\" >\"\$d/marker\"; mv \"\$d/marker\" $release-active; fi" <"$archive"
else
  remote_access "d=\$(cat $release-active); test \"\$(dirname \"\$d\")\" = /root/coreanalytics-nd
    python3 -Bu \"\$d/update_$release.py\" '$mode'"
fi
fi
if [[ $mode == --apply || $mode == --verify || $mode == --public ]]; then
  python3 -B - "$release" <<'PY'
import subprocess,sys
from pathlib import Path
sys.path.insert(0,'scripts/tenant-nd')
import update_architecture as ea
if sys.argv[1]=='workspace':
    import update_workspace as ea
web=Path('.release-backups/tenant-nd')/(ea.PACKAGE if sys.argv[1] in ('architecture','workspace') else 'release-0t4ybx9y')/'web'
def get(path):
    return subprocess.check_output(['/usr/bin/curl','--max-time','30','--retry','2','-fsS','--compressed',
        '-H','Cache-Control: no-cache','https://coreanalytics.jec.co.id/'+path])
for route in ['?core_view=login&mode=manual','?core_view=organization']:
    if get(route)!=(web/'index.html').read_bytes():
        raise SystemExit('Periksa cache halaman publik. Jalankan --verify sebelum tindakan berikutnya.')
for pattern in ['index-*.js','App-*.js','OrganizationPortal-*.js','OrganizationPortal-*.css','organizationApi-*.js']:
    asset,=(web/'assets').glob(pattern)
    if get('assets/'+asset.name)!=asset.read_bytes():
        raise SystemExit('Aset publik berbeda. Jalankan --verify sebelum tindakan berikutnya.')
if sys.argv[1]=='workspace':
    code=subprocess.check_output(['/usr/bin/curl','--max-time','15','-sS','-o','/dev/null','-w','%{http_code}',
        '-H','X-Core-Organization: nitrasanata-dharma','https://coreanalytics.jec.co.id/voice-api/api/nd/registry'])
    if code!=b'401':
        raise SystemExit('Periksa akses layanan PT sebelum melanjutkan.')
    print('PASS registry PT menolak permintaan tanpa login')
print('PASS HTTPS login, organisasi dan aset UI production')
PY
fi
