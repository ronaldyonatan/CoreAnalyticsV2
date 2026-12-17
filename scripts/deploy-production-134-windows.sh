#!/usr/bin/env bash
# Mac entry point. No arguments = strictly local check, no SSH.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:---check}
if [[ $# -gt 1 || ! $mode =~ ^--(check|oss-info|preflight|deploy)$ ]]; then
  echo 'Usage: bash scripts/deploy-production-134-windows.sh [--check|--oss-info|--preflight|--deploy]' >&2
  exit 2
fi
target=root@192.167.10.5
socket=/tmp/coreanalytics-release-ssh
if [[ $mode == --oss-info ]]; then
  echo 'Contoh kebijakan untuk ditinjau admin OSS. Tidak ada izin yang diubah.' >&2
  echo 'Hanya untuk kandidat terpisah dan berkas uji. Tinjau izin lain pada role, terutama izin hapus lama.' >&2
  ssh -T -S "$socket" "$target" 'set -e; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; bash scripts/compose-native.sh exec -T historical-validation-worker python3 - --oss-info' < scripts/probe-oss-131.py
  exit 0
fi
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
local_docker() { docker --context desktop-linux "$@"; }
stage=$(mktemp -d /tmp/cawindows134.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
cp scripts/{server-134-windows.py,probe-134-windows.py,probe-oss-131.py,probe-window-oss-134.py,verify-image-131.py} "$stage/"
cp scripts/images-134-windows.lock "$stage/images.lock"
python3 -m py_compile "$stage/"*.py
python3 scripts/migration-134-windows.py > "$stage/migration.sql"
[[ $(tail -1 "$stage/migration.sql") == 'COMMIT;' ]]
images=()
digests=()
seen=' '
while read -r repo tag hash; do
  [[ $repo =~ ^(voice-dashboard|studio-api|studio-worker|parquet-reader)$ && $seen != *" $repo "* ]]
  [[ $hash =~ ^sha256:[a-f0-9]{64}$ && $tag == "v1.3.4-windows-${hash:7:12}" ]]
  seen="$seen$repo "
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
[[ ${#images[@]} == 4 ]]
grep -q 'oss_candidate_verified' "$stage/migration.sql"
echo 'Pemeriksaan lokal selesai. Empat image amd64 dan migrasi 120–123 siap.'
if [[ $mode == --check ]]; then exit 0; fi

if ! ssh -S "$socket" -O check "$target" 2>/dev/null; then ssh -MNf -S "$socket" "$target"; fi
remote=$(ssh -S "$socket" "$target" 'set -e; umask 077; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; mktemp -d /tmp/cawindows134.XXXXXXXX')
[[ $remote =~ ^/tmp/cawindows134\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$socket" "$stage/"{*.py,images.lock,migration.sql} "$target:$remote/"
missing=()
for i in "${!images[@]}"; do
  image=${images[$i]}
  if ! ssh -S "$socket" "$target" "docker image inspect '$image' >/dev/null 2>&1"; then
    local_docker tag "${digests[$i]}" "$image"
    missing+=("$image")
  fi
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Mengirim ${#missing[@]} image ke cache Docker server."
  local_docker save "${missing[@]}" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
fi
ssh -tt -S "$socket" "$target" "python3 -u '$remote/server-134-windows.py' '$mode' '$migrator'"
