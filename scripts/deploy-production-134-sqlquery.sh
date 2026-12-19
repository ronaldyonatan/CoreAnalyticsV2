#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]]
target=root@192.167.10.5
socket=/tmp/coreanalytics-release-ssh
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
bash -n scripts/deploy-production-134-sqlquery-server.sh
images=()
while read -r repo tag expected; do
 [[ $repo =~ ^(voice-dashboard|studio-api|studio-worker)$ && $tag =~ ^v1\.3\.4-sqlquery-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
 [[ $(docker --context desktop-linux image inspect --format '{{.Id}}' "$expected") == "$expected" ]]
 dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker
 images+=("$registry/$dest:$tag")
done < scripts/images-134-sqlquery.lock
[[ ${#images[@]} == 3 ]]
dashboard_id=$(awk '$1=="voice-dashboard" {print $3}' scripts/images-134-sqlquery.lock)
[[ $(docker --context desktop-linux run --rm --platform linux/amd64 --network none --entrypoint cat "$dashboard_id" /usr/share/nginx/html/coreanalytics-version.txt) == 1.3.4 ]]
if [[ ${1:-} == --check ]]; then echo 'Kandidat image SQL Query dan skrip lokal siap; production belum diubah.'; exit 0; fi
if ! ssh -S "$socket" -O check "$target" 2>/dev/null; then ssh -MNf -S "$socket" "$target"; fi
remote=$(ssh -S "$socket" "$target" 'umask 077; mktemp -d /tmp/casql134.XXXXXXXX')
[[ $remote =~ ^/tmp/casql134\.[A-Za-z0-9]+$ ]]
stage=$(mktemp -d /tmp/casql134.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
cp scripts/deploy-production-134-sqlquery-server.sh "$stage/server.sh"
cp scripts/verify-image-131.py "$stage/"
cp scripts/images-134-sqlquery.lock "$stage/images.lock"
# Save the current ingest authorization definition before applying changes.
cat > "$stage/migration.sql" <<'SQL'
\pset format unaligned
\pset tuples_only on
\o /release/rollback-input.sql
SELECT pg_get_functiondef('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure) || ';';
\o
\pset tuples_only off
BEGIN;
LOCK TABLE ca_studio.job_run IN ACCESS EXCLUSIVE MODE;
DO $check$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED')) THEN
   RAISE EXCEPTION 'Masih ada job berjalan atau menunggu; migrasi dibatalkan.';
 END IF;
END $check$;
SQL
cat voice-auth-backend/migrations/112_c1_native_sqlserver_query_create.sql voice-auth-backend/migrations/113_c1_native_sqlserver_query_authorization.sql voice-auth-backend/migrations/114_c1_native_sqlserver_query_edit.sql >> "$stage/migration.sql"
printf '\nCOMMIT;\n' >> "$stage/migration.sql"
scp -o "ControlPath=$socket" "$stage/"{server.sh,verify-image-131.py,images.lock,migration.sql} "$target:$remote/"
while read -r repo tag expected; do dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker; docker --context desktop-linux tag "$expected" "$registry/$dest:$tag"; done < scripts/images-134-sqlquery.lock
echo 'Mengirim image kandidat; container production belum diganti.'
docker --context desktop-linux save "${images[@]}" | gzip -1 | ssh -S "$socket" "$target" 'set -o pipefail; gunzip | docker load'
ssh -S "$socket" "$target" "bash '$remote/server.sh' check"
echo 'Preflight berhasil. Password PostgreSQL akan diminta di terminal.'
ssh -tt -S "$socket" "$target" "bash '$remote/server.sh' deploy '$migrator'"
