#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]]
target=root@192.167.10.5
socket=/tmp/coreanalytics-release-ssh
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
bash -n scripts/deploy-production-134-forensic-input-server.sh
images=()
while read -r repo tag expected; do
 [[ $repo =~ ^(voice-dashboard|studio-api)$ && $tag =~ ^v1\.3\.4-forensic-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
 [[ $(docker --context desktop-linux image inspect --format '{{.Id}}' "$expected") == "$expected" ]]
 dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker
 images+=("$registry/$dest:$tag")
done < scripts/images-134-forensic-input.lock
[[ ${#images[@]} == 2 ]]
dashboard_id=$(awk '$1=="voice-dashboard" {print $3}' scripts/images-134-forensic-input.lock)
[[ $(docker --context desktop-linux run --rm --platform linux/amd64 --network none --entrypoint cat "$dashboard_id" /usr/share/nginx/html/coreanalytics-version.txt) == 1.3.4 ]]
if [[ ${1:-} == --check ]]; then echo 'Image dan skrip perbaikan Forensics siap; production belum diubah.'; exit 0; fi
if ! ssh -S "$socket" -O check "$target" 2>/dev/null; then ssh -MNf -S "$socket" "$target"; fi
remote=$(ssh -S "$socket" "$target" 'umask 077; mktemp -d /tmp/caforensic134.XXXXXXXX')
[[ $remote =~ ^/tmp/caforensic134\.[A-Za-z0-9]+$ ]]
stage=$(mktemp -d /tmp/caforensic134.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
cp scripts/deploy-production-134-forensic-input-server.sh "$stage/server.sh"
cp scripts/verify-image-131.py "$stage/"
cp scripts/images-134-forensic-input.lock "$stage/images.lock"
scp -o "ControlPath=$socket" "$stage/"{server.sh,verify-image-131.py,images.lock} "$target:$remote/"
while read -r repo tag expected; do dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker; docker --context desktop-linux tag "$expected" "$registry/$dest:$tag"; done < scripts/images-134-forensic-input.lock
echo 'Mengirim image kandidat; container production belum diganti.'
docker --context desktop-linux save "${images[@]}" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
ssh -S "$socket" "$target" "bash '$remote/server.sh' check"
ssh -tt -S "$socket" "$target" "bash '$remote/server.sh' deploy"
