#!/usr/bin/env bash
# Mac entry point. No arguments = strictly local check, no SSH.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
scope=windows
if [[ ${1:-} == --groups-only ]]; then
  scope=groups
  shift
fi
mode=${1:---check}
if [[ $# -gt 1 || ! $mode =~ ^--(check|oss-info|preflight|deploy)$ ]]; then
  echo 'Usage: bash scripts/deploy-production-134-windows.sh [--check|--oss-info|--preflight|--deploy]' >&2
  exit 2
fi
target=root@192.167.10.5
if [[ $mode == --oss-info ]]; then
  echo 'Contoh kebijakan untuk ditinjau admin OSS. Tidak ada izin yang diubah.' >&2
  echo 'Hanya untuk kandidat terpisah dan berkas uji. Tinjau izin lain pada role, terutama izin hapus lama.' >&2
  ssh -T -S none "$target" 'set -e; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; bash scripts/compose-native.sh exec -T historical-validation-worker python3 - --oss-info' < scripts/probe-oss-131.py
  exit 0
fi
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
local_docker() { docker --context desktop-linux "$@"; }
stage=$(mktemp -d /tmp/cawindows134.XXXXXXXX)
socket="$stage/ssh"
master_started=0
cleanup() {
  local status=$?
  if [[ $master_started == 1 ]]; then
    ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
  fi
  rm -rf "$stage"
  if [[ $status == 255 ]]; then
    if [[ $mode == --preflight ]]; then
      echo 'SSH gagal. Preflight belum terkonfirmasi. Ulangi --preflight sebelum deploy.' >&2
    elif [[ $mode == --deploy ]]; then
      echo 'SSH gagal. Periksa status layanan dan migrasi sebelum mengulangi deploy.' >&2
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
cp scripts/{server-134-windows.py,probe-134-windows.py,probe-oss-131.py,probe-window-oss-134.py,verify-image-131.py} "$stage/"
cp scripts/images-134-windows.lock "$stage/images.lock"
python3 -m py_compile "$stage/"*.py
if [[ $scope == groups ]]; then
  python3 scripts/migration-134-windows.py --groups-only > "$stage/migration.sql"
else
  python3 scripts/migration-134-windows.py > "$stage/migration.sql"
fi
[[ $(tail -1 "$stage/migration.sql") == 'COMMIT;' ]]
images=()
digests=()
seen=' '
while read -r repo tag hash; do
  [[ $repo =~ ^(voice-dashboard|studio-api|studio-worker|parquet-reader)$ && $seen != *" $repo "* ]]
  [[ $hash =~ ^sha256:[a-f0-9]{64}$ && $tag == "v1.3.4-windows-${hash:7:12}" ]]
  seen="$seen$repo "
  if [[ $scope == groups && $repo != studio-api && $repo != voice-dashboard ]]; then continue; fi
  candidate="coreanalytics-windows-$repo:candidate"
  actual=$(local_docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$candidate")
  if [[ $actual != "$hash linux/amd64" ]]; then echo "Image $repo tidak cocok dengan lock." >&2; exit 1; fi
  if [[ $repo == voice-dashboard ]]; then
    [[ $(local_docker run --rm --platform linux/amd64 --network none --entrypoint cat "$hash" /usr/share/nginx/html/coreanalytics-version.txt) == 1.3.4 ]]
  fi
  echo "OK $repo $tag"
  images+=("$registry/${repo/studio-api/studio-worker}:$tag")
  digests+=("$hash")
done < "$stage/images.lock"
grep -q 'ca_identity.create_access_group' "$stage/migration.sql"
grep -q 'ca_identity.sync_studio_menu_parent' "$stage/migration.sql"
if [[ $scope == groups ]]; then
  [[ ${#images[@]} == 2 ]]
  echo 'Menu Access siap. Dua image amd64 dan migrasi 124–125 terverifikasi lokal.'
else
  [[ ${#images[@]} == 4 ]]
  grep -q 'oss_candidate_verified' "$stage/migration.sql"
  echo 'Pemeriksaan lokal selesai. Empat image amd64 dan migrasi 120–125 siap.'
fi
if [[ $mode == --check ]]; then exit 0; fi

# One private master per invocation. A stale shared socket can pass -O check
# even though the remote connection is already dead.
ssh -MNf -S "$socket" -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ControlPersist=300 "$target"
master_started=1
ssh -S "$socket" -O check "$target"
# Only the master may open a connection. Fail closed if it disappears between
# commands, including scp and the final interactive PostgreSQL prompt.
client=(-o "ControlPath=$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false)
remote=$(ssh "${client[@]}" "$target" 'set -e; umask 077; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; mktemp -d /tmp/cawindows134.XXXXXXXX')
[[ $remote =~ ^/tmp/cawindows134\.[A-Za-z0-9]+$ ]]
scp "${client[@]}" "$stage/"{*.py,images.lock,migration.sql} "$target:$remote/"
missing=()
for i in "${!images[@]}"; do
  image=${images[$i]}
  cached=$(ssh "${client[@]}" "$target" "docker image ls --no-trunc --quiet '$image'")
  if [[ -z $cached ]]; then
    local_docker tag "${digests[$i]}" "$image"
    missing+=("$image")
  fi
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Mengirim ${#missing[@]} image ke cache Docker server."
  local_docker save "${missing[@]}" | gzip -1 | ssh "${client[@]}" "$target" 'set -o pipefail; gunzip | docker load'
fi
ssh -tt "${client[@]}" "$target" "python3 -u '$remote/server-134-windows.py' '$mode' '$migrator' '$scope'"
