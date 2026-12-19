#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/casql134\.[A-Za-z0-9]+$ ]]
cd /root/project/coreanalytics
exec 9>/run/lock/coreanalytics-131.lock
flock -n 9 || { echo 'Deployment lain sedang berjalan.' >&2; exit 1; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 ]]
profile=studio-compose-prod.env
value() { awk -v k="$1" 'index($0,k "=")==1 {v=substr($0,length(k)+2)} END {print v}' "$profile"; }
compose() { bash scripts/compose-native.sh "$@"; }
base=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
declare -A image id
while read -r repo tag hash; do
 [[ $repo =~ ^(voice-dashboard|studio-api|studio-worker)$ && $tag =~ ^v1\.3\.4-sqlquery-[a-f0-9]{12}$ && $hash =~ ^sha256:[a-f0-9]{64}$ ]]
 # Backend uses its own tag in studio-worker repository, not a new service.
 dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker
 image[$repo]="$base/$dest:$tag"; id[$repo]=$hash
done < "$stage/images.lock"
[[ ${#image[@]} == 3 ]]
check() { local c; c=$(compose ps -q "$1"); [[ -n $c && $(docker inspect --format '{{.Config.Image}}' "$c") == "$2" ]]; }
check voice-auth "$base/studio-worker:v1.3.4-refresh-11b2822d7e7a"
check voice-dashboard "$base/voice-dashboard:v1.3.4-refresh-4d8237870a94"
check studio-worker "$base/studio-worker:v1.3.0-workerfix"
compose config --quiet
docker exec -i "$(compose ps -q voice-auth)" python - <<'PY'
from contextlib import closing
from app.services.identity_pg_connection import identity_connect
from app.routes.c1_studio_native_connections_api import runtime_call, _runtime_body, _source_policy, _target
from app.connectors.sqlserver import open_readonly_connection
with identity_connect(application_name='sql_release_preflight') as c:
    actor=c.execute("select user_id from ca_identity.user_account where lower(username)=%s",('ronald',)).fetchone()
if not actor: raise SystemExit('Akun pemeriksa tidak ditemukan.')
connection='6bb05c60-e7f3-46c1-8a94-3dca2afc8e68'
record=runtime_call(str(actor[0]),'SOURCE_TARGET',connection)
if record.get('success') is not True: raise SystemExit('Koneksi SQL baca-saja tidak aktif atau tidak dapat diakses.')
target=_target(_runtime_body(record,connection))
with _source_policy(), closing(open_readonly_connection(target)) as db, closing(db.cursor()) as cur:
    cur.execute("SELECT SUSER_SNAME(), IS_SRVROLEMEMBER('sysadmin'), IS_ROLEMEMBER('db_owner'), HAS_PERMS_BY_NAME(NULL,'DATABASE','CONTROL'), HAS_PERMS_BY_NAME(NULL,'DATABASE','ALTER'), HAS_PERMS_BY_NAME(NULL,'DATABASE','INSERT'), HAS_PERMS_BY_NAME(NULL,'DATABASE','UPDATE'), HAS_PERMS_BY_NAME(NULL,'DATABASE','DELETE'), HAS_PERMS_BY_NAME(NULL,'DATABASE','EXECUTE')")
    row=cur.fetchone()
    if not row or str(row[0]).casefold() != 'usercareadonly' or any(x != 0 for x in row[1:]):
        raise SystemExit('Identitas SQL tidak sesuai atau memiliki hak tulis; rilis dihentikan.')
print('Koneksi SQL aktif dan pemeriksaan baca-saja berhasil.')
PY
for repo in studio-api voice-dashboard studio-worker; do
 actual=$(docker image inspect --format '{{.Id}}' "${image[$repo]}")
 if [[ $actual != "${id[$repo]}" ]]; then docker image save "${image[$repo]}" | python3 "$stage/verify-image-131.py" "${id[$repo]}"; fi
done
if [[ ${1:-} == check ]]; then echo 'Preflight target dan image berhasil.'; exit 0; fi
[[ ${1:-} == deploy && ${2:-} =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
migrator=$2
for repo in studio-api voice-dashboard studio-worker; do
 docker push "${image[$repo]}"; docker pull --platform linux/amd64 "${image[$repo]}"
 actual=$(docker image inspect --format '{{.Id}}' "${image[$repo]}")
 if [[ $actual != "${id[$repo]}" ]]; then docker image save "${image[$repo]}" | python3 "$stage/verify-image-131.py" "${id[$repo]}"; fi
done
host=$(value CORE_STUDIO_DOCKER_PG_HOST); address=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR); port=$(value CORE_STUDIO_DOCKER_PG_PORT); ca=$(value CORE_STUDIO_PG_CA_FILE)
[[ -n $host && -n $address && -r $ca ]]
backup=$(mktemp -d /root/coreanalytics-rollback-134sql.XXXXXXXX)
cp -p "$profile" "$backup/"
started=false; scheduler_stopped=false
rollback() {
 rc=$?; trap - EXIT ERR; set +e
 cp -p "$backup/$profile" "$profile"
 if [[ $started == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate studio-worker voice-auth voice-dashboard; fi
 if [[ $scheduler_stopped == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate studio-scheduler; fi
 echo "Rilis dihentikan; konfigurasi dipulihkan dari $backup. Migrasi database yang sudah commit tidak dibatalkan otomatis." >&2
 exit "$rc"
}
trap rollback EXIT
# Stop only scheduling of new work. Existing worker remains running until SQL
# verifies that no job is running or queued and obtains a transactional lock.
compose stop studio-scheduler
scheduler_stopped=true
echo "Masukkan password PostgreSQL untuk $migrator saat diminta. Migrasi akan berhenti bila ada job yang berjalan atau menunggu."
docker run --rm -it --network bridge --mount "type=bind,src=$ca,dst=/tmp/postgres-ca.crt,readonly" --mount "type=bind,src=$stage,dst=/release" -e "PGHOST=$host" -e "PGHOSTADDR=$address" -e "PGPORT=${port:-5432}" -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt postgres:16-alpine psql -X -W -v ON_ERROR_STOP=1 -U "$migrator" -d coreanalytics -f /release/migration.sql
cp -p "$stage/rollback-input.sql" "$backup/"
python3 - "$profile" "${image[studio-api]}" "${image[voice-dashboard]}" "${image[studio-worker]}" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); lines=p.read_text().splitlines(); values=dict(zip(('CORE_VOICE_AUTH_RUNTIME_IMAGE','CORE_VOICE_DASHBOARD_IMAGE','CORE_STUDIO_WORKER_IMAGE'),sys.argv[2:]));
for key,value in values.items():
 indexes=[i for i,line in enumerate(lines) if line.startswith(key+'=')]
 if len(indexes)!=1: raise SystemExit('Konfigurasi image tidak unik: '+key)
 lines[indexes[0]]=key+'='+value
p.write_text('\n'.join(lines)+'\n')
PY
compose config --quiet
started=true
compose up -d --no-deps --no-build --pull never --force-recreate studio-worker voice-auth voice-dashboard
compose up -d --no-deps --no-build --pull never studio-scheduler
port=$(value CORE_DASHBOARD_PORT); port=${port:-18080}; [[ $port =~ ^[0-9]+$ ]]
for attempt in {1..60}; do
 code=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/voice-api/api/enterprise-architecture/access" || true)
 query_code=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{"query":"SELECT 1"}' "http://127.0.0.1:$port/voice-api/api/studio/native-connections/6bb05c60-e7f3-46c1-8a94-3dca2afc8e68/sql-query-preview" || true)
 worker=$(compose ps -q studio-worker)
 if [[ $code == 401 && $query_code == 401 && $(docker inspect --format '{{.State.Running}}' "$worker" 2>/dev/null) == true && $(curl -fsS --max-time 4 "http://127.0.0.1:$port/coreanalytics-version.txt" 2>/dev/null) == 1.3.4 ]]; then trap - EXIT; echo "Rilis SQL Query selesai. Cadangan konfigurasi dan fungsi: $backup"; exit 0; fi
 sleep 2
done
echo "Verifikasi gagal (EA HTTP: $code; SQL HTTP: $query_code)." >&2
exit 1
