#!/usr/bin/env bash
# Run interactively on the Mac. Production changes occur only in the deploy stage.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]]
target=root@192.167.10.5
socket=/tmp/coreanalytics-release-ssh
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
bash -n scripts/deploy-production-134-refresh-server.sh
images=()
while read -r repo tag expected; do
  [[ $repo =~ ^(voice-dashboard|studio-worker|parquet-reader)$ && $tag =~ ^v1\.3\.4-refresh-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
  [[ $(docker --context desktop-linux image inspect --format '{{.Id}}' "$expected") == "$expected" ]]
  images+=("$registry/$repo:$tag")
done < scripts/images-134-refresh.lock
[[ ${#images[@]} == 3 ]]
dashboard_id=$(awk '$1=="voice-dashboard" {print $3}' scripts/images-134-refresh.lock)
[[ $(docker --context desktop-linux run --rm --platform linux/amd64 --network none --entrypoint cat "$dashboard_id" /usr/share/nginx/html/coreanalytics-version.txt) == 1.3.4 ]]
if [[ ${1:-} == --check ]]; then echo 'Ketiga image lokal dan skrip rilis siap. Production belum diubah.'; exit 0; fi
if ! ssh -S "$socket" -O check "$target" 2>/dev/null; then ssh -MNf -S "$socket" "$target"; fi
remote=$(ssh -S "$socket" "$target" 'umask 077; mktemp -d /tmp/ca134refresh.XXXXXXXX')
[[ $remote =~ ^/tmp/ca134refresh\.[A-Za-z0-9]+$ ]]
stage=$(mktemp -d /tmp/ca134refresh.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
cp scripts/deploy-production-134-refresh-server.sh "$stage/server.sh"
cp scripts/verify-image-131.py "$stage/"
cp scripts/images-134-refresh.lock "$stage/images.lock"
cp voice-auth-backend/migrations/120_local_user_avatar.sql "$stage/migration.sql"
scp -o "ControlPath=$socket" "$stage/"{server.sh,verify-image-131.py,images.lock,migration.sql} "$target:$remote/"
while read -r repo tag expected; do docker --context desktop-linux tag "$expected" "$registry/$repo:$tag"; done < scripts/images-134-refresh.lock
echo 'Mengirim image kandidat ke server; ini belum mengganti container production.'
docker --context desktop-linux save "${images[@]}" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
ssh -S "$socket" "$target" "bash '$remote/server.sh' check"
echo 'Preflight berhasil. Password PostgreSQL akan diminta di terminal untuk migrasi avatar.'
ssh -tt -S "$socket" "$target" "bash '$remote/server.sh' deploy '$migrator'"
