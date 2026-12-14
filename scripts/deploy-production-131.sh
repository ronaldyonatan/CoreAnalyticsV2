#!/usr/bin/env bash
# Run from the Mac. No secrets are copied from the developer machine.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
target=root@192.167.10.5
harbor=172.16.20.178/coreanalytics
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
stage=$(mktemp -d /tmp/ca131.XXXXXXXX)
socket=$stage/ssh
cleanup() {
  ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
  rm -rf -- "$stage"
}
trap cleanup EXIT
python3 scripts/migration-131.py > "$stage/migration.sql"
cp scripts/{server-131.sh,probe-oss-131.py,images-131.lock} docker-compose.forensics.prod.yml "$stage/"
images=()
while read -r repo tag expected; do
  [[ $repo =~ ^(voice-dashboard|studio-worker|parquet-reader)$ && $tag =~ ^v1\.3\.1-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
  source_image="$harbor/$repo:$tag"
  if [[ $(docker image inspect --format '{{.Id}}' "$source_image" 2>/dev/null || true) != "$expected" ]]; then
    docker pull --platform linux/amd64 "$source_image"
  fi
  [[ $(docker image inspect --format '{{.Id}}' "$source_image") == "$expected" ]] || { echo 'ID image Harbor berbeda.' >&2; exit 1; }
  images+=("$registry/$repo:$tag")
done < "$stage/images-131.lock"
[[ ${#images[@]} == 3 ]]
if [[ ${1:-} == --check ]]; then
  bash -n "$stage/server-131.sh"
  echo 'Tiga image Harbor dan paket migrasi siap. Belum terhubung ke server.'
  exit
fi
[[ $# == 0 ]] || exit 2
echo "Masukkan password SSH di terminal jika diminta."
ssh -o ConnectTimeout=15 -MNf -S "$socket" "$target"
remote=$(ssh -S "$socket" "$target" 'umask 077; mktemp -d /tmp/ca131.XXXXXXXX')
[[ $remote =~ ^/tmp/ca131\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$socket" "$stage/"{migration.sql,images-131.lock,server-131.sh,probe-oss-131.py,docker-compose.forensics.prod.yml} "$target:$remote/"
ssh -S "$socket" "$target" "bash '$remote/server-131.sh' check"
while read -r repo tag expected; do
  docker tag "$expected" "$registry/$repo:$tag"
done < "$stage/images-131.lock"
echo 'Transfer tiga image Harbor ke Aliyun. Biarkan terminal terbuka.'
docker save "${images[@]}" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
ssh -tt -S "$socket" "$target" "bash '$remote/server-131.sh' deploy '$migrator'"
