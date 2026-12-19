#!/usr/bin/env bash
# Run from the Mac. Only aggregate diagnostics return over SSH.
set -euo pipefail
cd "$(dirname "$0")"
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
# Send source as quoted arguments, leaving the terminal available for psql -W.
quote() { python3 -c 'import shlex,sys; print(shlex.quote(sys.stdin.read()))'; }
remote=$(cat <<'REMOTE'
set -euo pipefail
umask 077
cd /root/project/coreanalytics
value() { awk -v key="$1" 'index($0,key "=")==1 { v=substr($0,length(key)+2) } END { print v }' studio-compose-prod.env; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 && $(value STUDIO_PARQUET_STORAGE) == oss ]]
worker=$(bash scripts/compose-native.sh ps -q historical-validation-worker)
[[ -n $worker ]] || { echo 'Worker forensik tidak berjalan.'; exit 1; }
docker inspect --format 'Worker {{.State.Health.Status}}, restart {{.RestartCount}}, OOM {{.State.OOMKilled}}' "$worker"
ca=$(value CORE_STUDIO_PG_CA_FILE)
port=$(value CORE_STUDIO_DOCKER_PG_PORT)
[[ -r $ca && -n $(value CORE_STUDIO_DOCKER_PG_HOST) && -n $(value CORE_STUDIO_DOCKER_PG_HOSTADDR) ]]
stage=$(mktemp -d /dev/shm/ca-setup.XXXXXXXX)
trap 'rm -f -- "$stage/check.json"; rmdir -- "$stage"' EXIT
echo "Masukkan password PostgreSQL untuk $1 di terminal."
docker run --rm --pull never -it --network bridge \
  --mount "type=bind,src=$ca,dst=/tmp/postgres-ca.crt,readonly" \
  --mount "type=bind,src=$stage,dst=/check" \
  -e "PGHOST=$(value CORE_STUDIO_DOCKER_PG_HOST)" -e "PGHOSTADDR=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR)" \
  -e "PGPORT=${port:-5432}" -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt \
  -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=2000' \
  postgres:16-alpine psql -X -W -qAt -v ON_ERROR_STOP=1 -U "$1" -d coreanalytics -o /check/check.json -c "$2"
docker exec -i "$worker" python3 -B -u -c "$3" < "$stage/check.json"
REMOTE
)
echo 'Diagnosis ParamedicFee. Hanya membaca metadata dan satu snapshot OSS. Tidak menjalankan ulang setup.'
ssh -tt -o ConnectTimeout=15 root@192.167.10.5 \
  "bash -c $(quote <<< "$remote") check '$migrator' $(quote < diagnose-paramedicfee.sql) $(quote < diagnose-paramedicfee.py)"
