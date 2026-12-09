#!/usr/bin/env bash
# Create only the missing EA invitation queue; PostgreSQL itself is not replaced.
set -euo pipefail
umask 077

if [[ ${1:-} == --server ]]; then
  stage=${2:?Staging directory required}
  migrator=${3:?PostgreSQL migration role required}
  [[ $stage =~ ^/tmp/coreanalytics-ea-invites\.[A-Za-z0-9]+$ ]]
  [[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
  cd /root/project/coreanalytics
  grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
  compose() { bash scripts/compose-native.sh "$@"; }
  value() { awk -v key="$1" 'index($0,key "=")==1 { value=substr($0,length(key)+2) } END { print value }' studio-compose-prod.env; }
  auth=$(compose ps -q voice-auth)
  [[ -n $auth ]] || { echo 'Container voice-auth tidak ditemukan.' >&2; exit 1; }
  db_host=$(value CORE_STUDIO_DOCKER_PG_HOST)
  db_address=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR)
  db_port=$(value CORE_STUDIO_DOCKER_PG_PORT)
  db_ca=$(value CORE_STUDIO_PG_CA_FILE)
  [[ -n $db_host && -n $db_address && -r $db_ca ]] || { echo 'Konfigurasi PostgreSQL production tidak lengkap.' >&2; exit 1; }
  database=$(docker exec "$auth" python -c 'import os; print(os.getenv("CORE_IDENTITY_PG_DATABASE", "coreanalytics"))')
  [[ $database == coreanalytics ]] || { echo 'Database target bukan coreanalytics; dibatalkan.' >&2; exit 1; }
  echo "Membuat tabel antrean undangan di database $database dengan role $migrator."
  echo 'Masukkan password PostgreSQL untuk role tersebut ketika diminta.'
  docker run --rm -it --network bridge \
    --mount "type=bind,src=$db_ca,dst=/tmp/postgres-ca.crt,readonly" \
    --mount "type=bind,src=$stage/110_ea_meeting_invitations.sql,dst=/tmp/migration.sql,readonly" \
    -e "PGHOST=$db_host" -e "PGHOSTADDR=$db_address" -e "PGPORT=${db_port:-5432}" \
    -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt postgres:16-alpine \
    psql -X -W -v ON_ERROR_STOP=1 -U "$migrator" -d "$database" -f /tmp/migration.sql
  docker exec -i "$auth" python - <<'PY'
from app.services.identity_pg_connection import identity_connect
with identity_connect(application_name='ea_invitation_migration_check') as conn:
    row = conn.execute("""SELECT to_regclass('ca_ea.meeting_invitation') IS NOT NULL,
        has_table_privilege(current_user, 'ca_ea.meeting_invitation', 'SELECT'),
        has_table_privilege(current_user, 'ca_ea.meeting_invitation', 'INSERT'),
        has_table_privilege(current_user, 'ca_ea.meeting_invitation', 'UPDATE')""").fetchone()
    if not all(row): raise SystemExit('Tabel atau izin aplikasi belum lengkap; periksa migrasi.')
    print('Tabel undangan dan izin aplikasi: OK')
PY
  echo 'Migrasi selesai. Lanjutkan dengan scripts/deploy-production-ea-calendar.sh.'
  exit 0
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
ecs=${1:-root@192.167.10.5}
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ $ecs =~ ^[a-zA-Z0-9_.@-]+$ && $ecs != -* ]]
[[ $migrator =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
local_stage=$(mktemp -d /tmp/coreanalytics-ea-invites-mac.XXXXXXXX)
control="$local_stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -rf -- "$local_stage"' EXIT
ssh -MNf -S "$control" "$ecs"
remote=$(ssh -S "$control" "$ecs" 'umask 077; mktemp -d /tmp/coreanalytics-ea-invites.XXXXXXXX')
[[ $remote =~ ^/tmp/coreanalytics-ea-invites\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$control" "$0" voice-auth-backend/migrations/110_ea_meeting_invitations.sql "$ecs:$remote/"
ssh -tt -S "$control" "$ecs" "bash '$remote/migrate-production-ea-invitations.sh' --server '$remote' '$migrator'"
