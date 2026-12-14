#!/usr/bin/env bash
# Executed only on ECS via scripts/deploy-production-131.sh.
set -Eeuo pipefail
phase='pemeriksaan target'
trap 'rc=$?; echo "Gagal pada $phase (ECS, baris $LINENO, status $rc)." >&2' ERR
umask 077
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/ca131\.[A-Za-z0-9]+$ ]]
cd /root/project/coreanalytics
exec 9>/run/lock/coreanalytics-131.lock
flock -n 9 || { echo 'Ada deployment lain yang berjalan.' >&2; exit 1; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 ]]
profile=studio-compose-prod.env
value() { awk -v key="$1" 'index($0,key "=")==1 { value=substr($0,length(key)+2) } END { print value }' "$profile"; }
compose() { bash scripts/compose-native.sh "$@"; }
[[ $(value STUDIO_PARQUET_STORAGE) == oss ]]
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
declare -A images ids verified
while read -r repo tag expected; do
  [[ $repo =~ ^(voice-dashboard|studio-worker|parquet-reader)$ && $tag =~ ^v1\.3\.1-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
  images[$repo]=$registry/$repo:$tag
  ids[$repo]=$expected
done < "$stage/images-131.lock"
[[ ${#images[@]} == 3 ]]
db_host=$(value CORE_STUDIO_DOCKER_PG_HOST)
db_address=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR)
db_port=$(value CORE_STUDIO_DOCKER_PG_PORT)
db_ca=$(value CORE_STUDIO_PG_CA_FILE)
[[ -n $db_host && -n $db_address && -f $db_ca && -r $db_ca ]]
running_image() {
  local cid
  cid=$(compose ps -q "$1")
  [[ -n $cid ]] || return 1
  docker inspect --format '{{.Config.Image}}' "$cid"
}
check_base() {
  local current
  current=$(running_image "$1")
  [[ $current == "$registry/$2:$3" || $current == "${images[$2]}" ]] || {
    echo "Image $1 tidak sesuai preflight. Deployment dihentikan." >&2
    exit 1
  }
}
check_base voice-auth studio-worker v1.3.0-ea-95c87f6
check_base voice-dashboard voice-dashboard v1.3.0-ea-95c87f6
check_base parquet-reader parquet-reader v1.2.0
compose config --quiet
grep -q 'CORE_VOICE_AUTH_RUNTIME_IMAGE' docker-compose.native.yml
grep -q 'CORE_PARQUET_READER_IMAGE' docker-compose.native.yml
grep -q -- '-f docker-compose.native.prod.yml' scripts/compose-native.sh
if [[ $1 == check ]]; then
  echo 'Target dan versi awal terverifikasi.'
  exit 0
fi
[[ $1 == deploy && $2 =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
migrator=$2
verify_image() {
  local name=$1 ref=${images[$1]} expected=${ids[$1]} actual
  echo "Memeriksa $ref"
  actual=$(docker image inspect --format '{{.Id}}' "$ref") || {
    echo "Image $ref belum tersedia di ECS." >&2
    return 1
  }
  [[ $actual =~ ^sha256:[0-9a-f]{64}$ ]]
  if [[ $actual != "$expected" && $actual != "${verified[$name]:-}" ]]; then
    echo "ID Docker $actual berbeda dari $expected. Memeriksa digest konfigurasi arsip di ECS."
    docker image save "$ref" | python3 "$stage/verify-image-131.py" "$expected"
    [[ $(docker image inspect --format '{{.Id}}' "$ref") == "$actual" ]]
  fi
  verified[$name]=$actual
  echo "Image $name terverifikasi."
}
phase='verifikasi tiga image'
for repo in studio-worker voice-dashboard parquet-reader; do
  verify_image "$repo"
done
for repo in studio-worker voice-dashboard parquet-reader; do
  phase="push dan pull registry Aliyun ($repo)"
  image=${images[$repo]}
  [[ $(docker image inspect --format '{{.Id}}' "$image") == "${verified[$repo]}" ]]
  # A resumed deployment may already have published this exact manifest.
  digests=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image")
  if grep -Fxq "$registry/$repo@${verified[$repo]}" <<< "$digests"; then
    echo "Manifest $repo sudah tercatat di Aliyun. Memverifikasi ulang melalui pull."
  else
    docker push "$image"
  fi
  docker pull --platform linux/amd64 "$image"
  verify_image "$repo"
done
phase='konfigurasi Compose'
root=/var/lib/coreanalytics/forensics
uid=$(value CORE_STUDIO_UID)
gid=$(value CORE_STUDIO_GID)
uid=${uid:-185}
gid=${gid:-185}
[[ $uid =~ ^[1-9][0-9]*$ && $gid =~ ^[1-9][0-9]*$ ]]
for dir in reader scratch audit review; do
  [[ ! -L $root/$dir ]]
  install -d -m 0700 -o "$uid" -g "$gid" "$root/$dir"
done
backup=$(mktemp -d /root/coreanalytics-rollback-131.XXXXXXXX)
cp -p "$profile" scripts/compose-native.sh "$backup/"
overlay=docker-compose.forensics.prod.yml
if [[ -f $overlay ]]; then cp -p "$overlay" "$backup/"; fi
services=(parquet-reader voice-auth voice-dashboard)
if [[ -n $(compose ps -q ea-invitation-worker 2>/dev/null || true) ]]; then services+=(ea-invitation-worker); fi
started=false
migration_started=false
rollback() {
  local rc=$?
  trap - EXIT ERR
  set +e
  echo "Rilis dihentikan. Memulihkan konfigurasi dari $backup." >&2
  if [[ $migration_started == true ]]; then
    echo 'Migrasi yang telah commit tetap tersimpan.' >&2
  else
    echo 'Belum ada migrasi atau pergantian layanan pada percobaan ini.' >&2
  fi
  if [[ $started == true && ! -f $backup/$overlay ]]; then
    compose stop historical-validation-worker
    compose rm -f historical-validation-worker
  fi
  cp -p "$backup/$profile" ./
  cp -p "$backup/compose-native.sh" scripts/
  if [[ -f $backup/$overlay ]]; then cp -p "$backup/$overlay" ./; else rm -f -- "$overlay"; fi
  if [[ $started == true ]]; then
    if [[ -f $backup/$overlay ]]; then services+=(historical-validation-worker); fi
    compose up -d --no-deps --no-build --pull never --force-recreate "${services[@]}" || echo 'Pemulihan layanan perlu diperiksa.' >&2
    compose ps
  fi
  exit "$rc"
}
trap rollback EXIT
cp "$stage/$overlay" ./
python3 - "${images[studio-worker]}" "${images[voice-dashboard]}" "${images[parquet-reader]}" "$root" <<'PY'
from pathlib import Path
import sys
script = Path("scripts/compose-native.sh")
s = script.read_text()
anchor = '-f docker-compose.native.prod.yml'
override = '-f docker-compose.forensics.prod.yml'
if s.count(anchor) != 1:
    sys.exit("Compose production tidak dikenali.")
if override not in s:
    script.write_text(s.replace(anchor, anchor+' '+override))
profile = Path("studio-compose-prod.env")
settings = dict(zip(('CORE_VOICE_AUTH_RUNTIME_IMAGE','CORE_VOICE_DASHBOARD_IMAGE','CORE_PARQUET_READER_IMAGE','CORE_FORENSICS_ROOT'), sys.argv[1:]))
lines = [line for line in profile.read_text().splitlines() if line.partition('=')[0] not in settings]
profile.write_text('\n'.join(lines+[k+'='+v for k,v in settings.items()])+'\n')
PY
compose config --quiet
phase='uji akses PostgreSQL dan OSS'
if ! result=$(compose run --rm --no-deps -T --entrypoint python historical-validation-worker - < "$stage/probe-oss-131.py"); then
  echo 'Uji worker gagal. Migrasi belum dijalankan.' >&2
  exit 1
fi
case "$result" in
  CA131_OSS=ok)
    echo 'OSS kandidat baca, tulis, dan hapus OK.' ;;
  CA131_OSS=delete-denied)
    echo 'OSS dapat dibaca dan ditulis, tetapi penghapusan bagian Parquet kandidat ditolak.' >&2
    echo 'Kandidat lama dapat menumpuk di OSS. Worker akan mencoba kembali. Izin tidak diubah.' >&2
    read -r -p 'Ketik LANJUT untuk rilis dengan kendala ini, atau Enter untuk berhenti sebelum migrasi. ' answer
    [[ $answer == LANJUT ]] || exit 1 ;;
  *) echo 'Hasil uji OSS tidak dikenali. Migrasi dibatalkan.' >&2; exit 1 ;;
esac
phase='migrasi PostgreSQL'
echo "Masukkan password PostgreSQL untuk $migrator saat diminta."
migration_started=true
docker run --rm -it --network bridge \
  --mount "type=bind,src=$db_ca,dst=/tmp/postgres-ca.crt,readonly" \
  --mount "type=bind,src=$stage/migration.sql,dst=/tmp/migration.sql,readonly" \
  -e "PGHOST=$db_host" -e "PGHOSTADDR=$db_address" -e "PGPORT=${db_port:-5432}" \
  -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt postgres:16-alpine \
  psql -X -W -v ON_ERROR_STOP=1 -U "$migrator" -d coreanalytics -f /tmp/migration.sql
# Check the migration as the restricted logins before replacing the existing web service.
phase='verifikasi izin setelah migrasi'
compose run --rm --no-deps -T --entrypoint python historical-validation-worker - <<'PY'
import os, psycopg
from historical_validation_main import oss_configuration, configured_storage, check_privileges
options, _, _ = oss_configuration(os.environ,configured_storage())
with psycopg.connect(**options) as conn:
    check_privileges(conn)
PY
compose run --rm --no-deps -T --entrypoint python voice-auth - <<'PY'
from app.services.studio_historical_validation import enabled, overview
from uuid import uuid4
if not enabled() or not overview(uuid4()).get('success'):
    raise SystemExit('Pemeriksaan tanda tangan dan fungsi ringkasan gagal.')
PY
started=true
phase='startup worker forensik'
compose up -d --no-deps --no-build --pull never historical-validation-worker
worker=$(compose ps -q historical-validation-worker)
healthy() { [[ $(docker inspect --format '{{.State.Health.Status}}' "$worker") == healthy ]]; }
for attempt in {1..30}; do
  if healthy; then break; fi
  sleep 2
done
healthy || { echo 'Worker forensik belum sehat.' >&2; exit 1; }
phase='startup layanan dan pemeriksaan HTTP'
compose up -d --no-deps --no-build --pull never --force-recreate "${services[@]}"
port=$(value CORE_DASHBOARD_PORT)
url=http://127.0.0.1:${port:-18080}
ready=false
for attempt in {1..40}; do
  if [[ $(curl -fsS --max-time 4 "$url/coreanalytics-version.txt" 2>/dev/null) == 1.3.1 &&
        $(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "$url/voice-api/api/enterprise-architecture/access") == 401 &&
        $(curl -s --max-time 4 "$url/voice-api/api/studio/historical-validation/overview") == *VALIDATION_ACCESS_DENIED* ]]; then
    ready=true
    break
  fi
  sleep 2
done
[[ $ready == true ]] || { echo 'Pemeriksaan HTTP gagal.' >&2; exit 1; }
docker exec -i "$(compose ps -q voice-auth)" python - <<'PY'
import os, requests
from pathlib import Path
with requests.Session() as session:
    session.trust_env=False
    response=session.post(os.environ['STUDIO_PARQUET_READER_URL']+'/internal/historical-audit-page',
        headers={'X-Studio-Reader-Token':Path(os.environ['STUDIO_PARQUET_READER_TOKEN_FILE']).read_text().strip()},
        json={},timeout=10)
    if response.status_code!=400 or response.json().get('code')!='VALIDATION_AUDIT_INVALID':
        raise SystemExit('Reader audit belum siap.')
PY
for service in "${services[@]}" historical-validation-worker; do
  case "$service" in
    voice-auth|ea-invitation-worker) repo=studio-worker ;;
    voice-dashboard) repo=voice-dashboard ;;
    *) repo=parquet-reader ;;
  esac
  running_id=$(docker inspect --format '{{.Image}}' "$(compose ps -q "$service")")
  [[ $running_id == "${ids[$repo]}" || $running_id == "${verified[$repo]}" ]]
done
healthy
compose ps
trap - EXIT
if [[ $result == CA131_OSS=delete-denied ]]; then
  echo 'PERHATIAN — Pembersihan kandidat OSS tertunda. Periksa izin DeleteObject khusus bagian Parquet kandidat.' >&2
fi
echo "LIVE CoreAnalytics 1.3.1. Konfigurasi sebelumnya di $backup"
