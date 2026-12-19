#!/usr/bin/env bash
# Run on production by the Mac-side release script. Expects staged images and migration.
set -Eeuo pipefail
umask 077
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/ca134refresh\.[A-Za-z0-9]+$ ]]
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
  [[ $repo =~ ^(voice-dashboard|studio-worker|parquet-reader)$ && $tag =~ ^v1\.3\.4-refresh-[a-f0-9]{12}$ && $hash =~ ^sha256:[a-f0-9]{64}$ ]]
  image[$repo]="$base/$repo:$tag"; id[$repo]=$hash
done < "$stage/images.lock"
[[ ${#image[@]} == 3 ]]
check() { local c; c=$(compose ps -q "$1"); [[ -n $c && $(docker inspect --format '{{.Config.Image}}' "$c") == "$2" ]]; }
check voice-auth "$base/studio-worker:v1.3.1-d3baf07ee495"
check voice-dashboard "$base/voice-dashboard:v1.3.4-dee1b2f34809"
check parquet-reader "$base/parquet-reader:v1.3.1-b6d49cef6c2f"
compose config --quiet
for repo in studio-worker voice-dashboard parquet-reader; do
  actual=$(docker image inspect --format '{{.Id}}' "${image[$repo]}")
  if [[ $actual != "${id[$repo]}" ]]; then docker image save "${image[$repo]}" | python3 "$stage/verify-image-131.py" "${id[$repo]}"; fi
done
if [[ ${1:-} == check ]]; then echo 'Preflight target dan image berhasil.'; exit 0; fi
[[ ${1:-} == deploy && ${2:-} =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
migrator=$2
for repo in studio-worker voice-dashboard parquet-reader; do
  docker push "${image[$repo]}"
  docker pull --platform linux/amd64 "${image[$repo]}"
  actual=$(docker image inspect --format '{{.Id}}' "${image[$repo]}")
  if [[ $actual != "${id[$repo]}" ]]; then docker image save "${image[$repo]}" | python3 "$stage/verify-image-131.py" "${id[$repo]}"; fi
done
host=$(value CORE_STUDIO_DOCKER_PG_HOST); address=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR); port=$(value CORE_STUDIO_DOCKER_PG_PORT); ca=$(value CORE_STUDIO_PG_CA_FILE)
[[ -n $host && -n $address && -r $ca ]]
echo "Masukkan password PostgreSQL untuk $migrator saat diminta."
docker run --rm -it --network bridge --mount "type=bind,src=$ca,dst=/tmp/postgres-ca.crt,readonly" --mount "type=bind,src=$stage/migration.sql,dst=/tmp/migration.sql,readonly" -e "PGHOST=$host" -e "PGHOSTADDR=$address" -e "PGPORT=${port:-5432}" -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt postgres:16-alpine psql -X -W -v ON_ERROR_STOP=1 -U "$migrator" -d coreanalytics -f /tmp/migration.sql
backup=$(mktemp -d /root/coreanalytics-rollback-134refresh.XXXXXXXX)
cp -p "$profile" "$backup/"
started=false
rollback() { rc=$?; trap - EXIT ERR; cp -p "$backup/$profile" "$profile"; if [[ $started == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate parquet-reader historical-validation-worker voice-auth voice-dashboard || true; fi; echo "Deployment gagal, konfigurasi dipulihkan dari $backup. Migrasi database yang telah commit tetap tersimpan." >&2; exit "$rc"; }
trap rollback EXIT
python3 - "$profile" "${image[studio-worker]}" "${image[voice-dashboard]}" "${image[parquet-reader]}" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); lines=p.read_text().splitlines(); values=dict(zip(('CORE_VOICE_AUTH_RUNTIME_IMAGE','CORE_VOICE_DASHBOARD_IMAGE','CORE_PARQUET_READER_IMAGE'),sys.argv[2:]));
for key,value in values.items():
    indexes=[i for i,line in enumerate(lines) if line.startswith(key+'=')]
    if len(indexes)!=1: raise SystemExit('Konfigurasi image tidak unik: '+key)
    lines[indexes[0]]=key+'='+value
p.write_text('\n'.join(lines)+'\n')
PY
compose config --quiet
started=true
compose up -d --no-deps --no-build --pull never --force-recreate parquet-reader historical-validation-worker voice-auth voice-dashboard
dashboard_port=$(value CORE_DASHBOARD_PORT); dashboard_port=${dashboard_port:-18080}
[[ $dashboard_port =~ ^[0-9]+$ ]]
for attempt in {1..60}; do
  code=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$dashboard_port/voice-api/api/enterprise-architecture/access" || true)
  avatar_code=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$dashboard_port/voice-api/api/user-appearance/00000000-0000-4000-8000-000000000000" || true)
  worker=$(compose ps -q historical-validation-worker)
  if [[ $code == 401 && $avatar_code == 401 && $(docker inspect --format '{{.State.Health.Status}}' "$worker" 2>/dev/null) == healthy && $(curl -fsS --max-time 4 "http://127.0.0.1:$dashboard_port/coreanalytics-version.txt" 2>/dev/null) == 1.3.4 ]]; then trap - EXIT; echo "Rilis selesai. Cadangan konfigurasi: $backup"; exit 0; fi
  sleep 2
done
echo "Verifikasi layanan gagal (EA HTTP: $code; avatar HTTP: $avatar_code; periksa status worker dan nomor versi)." >&2
exit 1
