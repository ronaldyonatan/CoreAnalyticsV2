#!/bin/bash
# Dedicated, empty Nitrasanata database on the pinned 1.4.0 SQL release.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=1
cache=.release-backups/tenant-nd
mode=$1
case "$mode" in
  --connect) exec bash scripts/deploy-production-140.sh --connect ;;
  --build) exec python3 -B scripts/tenant-nd/build.py ;;
  --trial)
    python3 -B scripts/tenant-nd/trial.py
    python3 -B scripts/tenant-nd/test_local.py
    exit ;;
  --prepare|--publish|--status|--rollback) ;;
  *) echo 'Use --connect, --build, --trial, --prepare, --publish, --status or --rollback' >&2; exit 2 ;;
esac
socket="$HOME/.ssh/coreanalytics-140-control"
target=root@192.167.10.5
[[ -S "$socket" && -O "$socket" && ! -L "$socket" ]] && ssh -S "$socket" -O check "$target" || {
  echo "Jalankan bash scripts/deploy-production-140.sh --connect dahulu." >&2; exit 1;
}
remote_nd() {
  ssh -T -S "$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false "$target" \
    "set -eu; umask 077; cd /root/project/coreanalytics; test \"\$(cat .env.native-mode)\" = STUDIO_COMPOSE_TARGET=2; $1"
}
root=/root/coreanalytics-nd
if [[ $mode == --prepare ]]; then
  name=$(cat "$cache/current")
  [[ "$name" =~ ^release-[a-zA-Z0-9_-]+$ ]]
  python3 - "$cache" "$name" <<'PY'
import pathlib,tarfile,sys
cache=pathlib.Path(sys.argv[1])
name=sys.argv[2]
valid={'code','web','images.lock','services.json','gateway.py','runtime.py','server.py','location.conf',
       'probe.py','verify-image-131.py','structure.sql','directory.sql','architecture.sql','workspace.sql'}
with tarfile.open(cache/(name+'.tgz'),'w:gz',format=tarfile.GNU_FORMAT) as dest:
    for f in (cache/name).rglob('*'):
        path=f.relative_to(cache/name)
        if f.is_symlink() or path.parts[0] not in valid or '..' in path.parts: raise SystemExit('Unexpected release file')
        if not f.is_file(): continue
        if len(path.parts)>1 and path.parts[0]=='code' and path.parts[1] not in ('tenant_service.py','gateway.py','waitress','waitress-3.0.2.dist-info'):
            raise SystemExit('Unexpected service file')
        if path.parts[0]=='web' and path.parts[1] not in ('index.html','assets'): raise SystemExit('Unexpected web file')
        dest.add(f,arcname=str(path),recursive=False)
PY
  sha=$(shasum -a 256 "$cache/$name.tgz" | awk '{print $1}')
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]]
  remote_nd "mkdir -p $root; cd $root; test ! -e active; test ! -e '$name'; cat >'$name.tgz'; echo '$sha  $name.tgz' | sha256sum -c -; mkdir '$name'; umask 022; tar --no-same-owner -xzf '$name.tgz' -C '$name'; umask 077; python3 -Bu '$name/server.py' --prepare" < "$cache/$name.tgz"
elif [[ $mode == --publish ]]; then
  name=$(cat "$cache/current")
  [[ "$name" =~ ^release-[a-zA-Z0-9_-]+$ ]]
  remote_nd "python3 -Bu $root/$name/server.py --publish"
else
  remote_nd "cd $root; if test -f active; then f=\$(cat active); else f=\$(python3 -c 'import json;print(json.load(open(\"prepared\"))[\"release\"])'); fi; test \"\$(dirname \"\$f\")\" = '$root'; python3 -Bu \"\$f/server.py\" $mode"
fi
