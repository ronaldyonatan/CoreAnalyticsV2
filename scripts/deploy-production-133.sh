#!/usr/bin/env bash
# Run on the Mac. Only the frontend is transferred and replaced.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
target=root@192.167.10.5
read -r repo tag expected < scripts/images-133.lock
[[ $repo == voice-dashboard && $expected =~ ^sha256:[0-9a-f]{64}$ && $tag == "v1.3.3-${expected:7:12}" ]]
source_image=172.16.20.178/coreanalytics/$repo:$tag
image=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/$repo:$tag
if [[ $(docker image inspect --format '{{.Id}}' "$source_image" 2>/dev/null || true) != "$expected" ]]; then
  docker pull --platform linux/amd64 "$source_image"
fi
[[ $(docker image inspect --format '{{.Id}}' "$source_image") == "$expected" ]]
bash -n scripts/server-133.sh
if [[ ${1:-} == --check ]]; then echo "Dashboard $tag siap. Belum terhubung ke production."; exit 0; fi
[[ $# == 0 ]]
stage=$(mktemp -d /tmp/ca133.XXXXXXXX)
socket=$stage/ssh
cleanup() {
  ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
  rm -rf -- "$stage"
}
trap cleanup EXIT
echo 'Masukkan password SSH di terminal jika diminta.'
ssh -o ConnectTimeout=15 -MNf -S "$socket" "$target"
remote=$(ssh -S "$socket" "$target" 'umask 077; mktemp -d /tmp/ca133.XXXXXXXX')
[[ $remote =~ ^/tmp/ca133\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$socket" scripts/{server-133.sh,verify-image-131.py,images-133.lock} "$target:$remote/"
ssh -S "$socket" "$target" "bash '$remote/server-133.sh' check"
docker tag "$expected" "$image"
echo 'Mengirim satu image dashboard ke ECS.'
docker save "$image" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
ssh -S "$socket" "$target" "bash '$remote/server-133.sh' deploy"
