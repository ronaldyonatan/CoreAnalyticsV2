#!/usr/bin/env bash
# Deploy the committed EA release through Harbor; the PostgreSQL server is untouched.
set -euo pipefail
umask 077

if [[ ${1:-} == --prepare-server ]]; then
  stage=${2:?missing staging directory}
  [[ $stage =~ ^/tmp/coreanalytics-calendar-release\.[A-Za-z0-9]+$ ]]
  cd /root/project/coreanalytics
  grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
  compose() { bash scripts/compose-native.sh "$@"; }
  auth=$(compose ps -q voice-auth)
  [[ -n $auth ]] || { echo 'Container voice-auth production tidak ditemukan.' >&2; exit 1; }
  [[ $(docker inspect --format '{{.Image}}' "$auth") == sha256:b01c6da409a222510080b464ec787c562b3ec8f9fc0da4fb844c8c5a3e75664c ]] || { echo 'Image backend production telah berubah; periksa ulang sebelum deploy.' >&2; exit 1; }
  check_pending=1
  if compose ps --status running --services | grep -qx ea-invitation-worker; then check_pending=0; fi
  # Read-only preflight: never create, migrate, or overwrite database objects.
  docker exec -i -e "CHECK_PENDING=$check_pending" "$auth" python - <<'PY'
import os
from app.services.identity_pg_connection import identity_connect
with identity_connect(application_name='ea_calendar_release_check') as conn:
    row = conn.execute("""SELECT to_regclass('ca_ea.workspace'), to_regclass('ca_ea.workspace_member'),
        to_regclass('ca_ea.meeting_invitation')""").fetchone()
    if not all(row):
        raise SystemExit('Schema EA atau tabel undangan belum tersedia; deploy dihentikan tanpa mengubah database. Periksa migrasi 109 dan 110.')
    privileges = conn.execute("""SELECT has_table_privilege(current_user, 'ca_ea.workspace', 'SELECT,INSERT,UPDATE'),
        has_table_privilege(current_user, 'ca_ea.meeting_invitation', 'SELECT,INSERT,UPDATE')""").fetchone()
    if not all(privileges): raise SystemExit('Izin database EA belum lengkap; deploy dibatalkan.')
    if os.environ['CHECK_PENDING'] == '1':
        pending = conn.execute("SELECT count(*) FROM ca_ea.meeting_invitation WHERE state IN ('pending','sending')").fetchone()[0]
        if pending: raise SystemExit(f'Ada {pending} undangan lama yang belum selesai; deploy dihentikan agar tidak terkirim tanpa pemeriksaan.')
    print('Database EA dan tabel undangan: tersedia')
PY
  docker cp "$auth:/app/server.py" "$stage/server.py"
  docker cp "$auth:/app/app/studio_native_runtime.py" "$stage/studio_native_runtime.py"
  python3 - "$stage" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
server = p / 'server.py'
s = server.read_text()
imp = 'from app.routes.enterprise_architecture_api import enterprise_architecture_bp'
reg = 'app.register_blueprint(enterprise_architecture_bp)'
if imp not in s:
    anchor = 'from app.routes.revenue_composition_api import revenue_composition_bp'
    if s.count(anchor) != 1: raise SystemExit('Impor server tidak dikenali; deploy dibatalkan.')
    s = s.replace(anchor, anchor + '\n' + imp, 1)
if reg not in s:
    anchor = 'app.register_blueprint(revenue_composition_bp)'
    if s.count(anchor) != 1: raise SystemExit('Registrasi server tidak dikenali; deploy dibatalkan.')
    s = s.replace(anchor, anchor + '\n' + reg, 1)
server.write_text(s)
runtime = p / 'studio_native_runtime.py'
s = runtime.read_text()
guard = "if request.method == 'PUT' and request.endpoint == 'enterprise_architecture.workspace':"
if guard not in s:
    anchor = "        if request.path.rstrip('/') in ('/api/auth/login','/api/auth/logout'):\n            return None\n"
    if s.count(anchor) != 1: raise SystemExit('Write fence tidak dikenali; deploy dibatalkan.')
    s = s.replace(anchor, anchor + "        " + guard + "\n            return None\n", 1)
runtime.write_text(s)
PY
  docker tag "$(docker inspect --format '{{.Image}}' "$auth")" coreanalytics-calendar-backend-base:95c87f6
  chmod 644 "$stage"/*.py
  cat > "$stage/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-calendar-backend-base:95c87f6
COPY server.py /app/server.py
COPY studio_native_runtime.py /app/app/studio_native_runtime.py
COPY enterprise_architecture_api.py /app/app/routes/enterprise_architecture_api.py
COPY ea_calendar_invites.py ea_invitation_queue.py ea_invitation_worker.py /app/app/services/
DOCKERFILE
  DOCKER_BUILDKIT=0 docker build --network none --platform linux/amd64 -t coreanalytics-calendar-backend:95c87f6 "$stage"
  docker run --rm --network none --platform linux/amd64 -e CORE_STUDIO_RUNTIME_ROLE=native-worker --entrypoint python coreanalytics-calendar-backend:95c87f6 -c 'from app.routes.enterprise_architecture_api import enterprise_architecture_bp; from app.services.ea_invitation_worker import deliver; assert enterprise_architecture_bp.name == "enterprise_architecture"'
  exit 0
fi

if [[ ${1:-} == --deploy-server ]]; then
  stage=${2:?missing staging directory}
  [[ $stage =~ ^/tmp/coreanalytics-calendar-release\.[A-Za-z0-9]+$ ]]
  cd /root/project/coreanalytics
  grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
  compose() { bash scripts/compose-native.sh "$@"; }
  backend=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/studio-worker:v1.3.0-ea-95c87f6
  frontend=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard:v1.3.0-ea-95c87f6
  docker pull --platform linux/amd64 "$backend"
  docker pull --platform linux/amd64 "$frontend"
  backup=$(mktemp -d /tmp/coreanalytics-calendar-rollback.XXXXXXXX)
  cp -p docker-compose.native.yml studio-compose-prod.env "$backup/"
  worker_exists=false
  if compose config --services | grep -qx ea-invitation-worker; then worker_exists=true; fi
  rollback() {
    code=$?
    if (( code != 0 )); then
      echo "Deploy gagal; mengembalikan konfigurasi dari $backup" >&2
      if [[ $worker_exists == false ]]; then compose stop ea-invitation-worker 2>/dev/null || true; fi
      cp -p "$backup/docker-compose.native.yml" "$backup/studio-compose-prod.env" ./
      compose up -d --no-deps --no-build --pull never --force-recreate voice-auth voice-dashboard || true
      if [[ $worker_exists == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate ea-invitation-worker || true; fi
    fi
  }
  trap rollback EXIT
  python3 - "$backend" "$frontend" <<'PY'
from pathlib import Path
import re, sys
backend, frontend = sys.argv[1:]
p = Path('docker-compose.native.yml')
s = p.read_text()
old = '  voice-auth:\n    image: ${CORE_STUDIO_WORKER_IMAGE:-coreanalytics-studio-worker:native}'
new = '  voice-auth:\n    image: ${CORE_VOICE_AUTH_RUNTIME_IMAGE:-${CORE_STUDIO_WORKER_IMAGE:-coreanalytics-studio-worker:native}}'
if new not in s:
    if s.count(old) != 1: raise SystemExit('Image voice-auth tidak dikenali; deploy dibatalkan.')
    s = s.replace(old, new, 1)
if not re.search(r'^  ea-invitation-worker:\s*$', s, re.M):
    anchor = '  studio-worker:\n'
    if s.count(anchor) != 1: raise SystemExit('Compose worker tidak dikenali; deploy dibatalkan.')
    worker = '''  ea-invitation-worker:
    image: ${CORE_VOICE_AUTH_RUNTIME_IMAGE:-${CORE_STUDIO_WORKER_IMAGE:-coreanalytics-studio-worker:native}}
    platform: ${CORE_PLATFORM:-linux/amd64}
    command: ["python", "-m", "app.services.ea_invitation_worker"]
    restart: unless-stopped
    env_file: ${CORE_STUDIO_APP_ENV_FILE:?Set the private application env file}
    environment:
      CORE_IDENTITY_PG_HOST: ${CORE_STUDIO_DOCKER_PG_HOST:?Set PostgreSQL hostname}
      CORE_IDENTITY_PG_PORT: ${CORE_STUDIO_DOCKER_PG_PORT:-5432}
      CORE_IDENTITY_PG_SSLROOTCERT: /run/studio/pg-ca.crt
    extra_hosts:
      - "${CORE_STUDIO_DOCKER_PG_HOST:?Set PostgreSQL hostname}=${CORE_STUDIO_DOCKER_PG_HOSTADDR:?Set PostgreSQL IP}"
    volumes:
      - ${CORE_STUDIO_PG_CA_FILE:?Set PostgreSQL CA}:/run/studio/pg-ca.crt:ro
'''
    s = s.replace(anchor, worker + anchor, 1)
p.write_text(s)
p = Path('studio-compose-prod.env')
s = p.read_text().rstrip() + '\n'
for key, value in (('CORE_VOICE_AUTH_RUNTIME_IMAGE', backend), ('CORE_VOICE_DASHBOARD_IMAGE', frontend)):
    s = re.sub(rf'^{key}=.*\n', '', s, flags=re.M) + f'{key}={value}\n'
p.write_text(s)
PY
  compose config --quiet
  compose up -d --no-deps --no-build --pull never --force-recreate voice-auth voice-dashboard ea-invitation-worker
  port=$(awk -F= '/^CORE_DASHBOARD_PORT=/{print $2}' studio-compose-prod.env | tail -1)
  ready=false
  for attempt in {1..24}; do
    frontend_status=$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port:-18080}/" || true)
    api_status=$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port:-18080}/voice-api/api/enterprise-architecture/access" || true)
    if [[ $frontend_status == 200 && $api_status == 401 ]]; then ready=true; break; fi
    sleep 2
  done
  [[ $ready == true ]] || { echo 'Pemeriksaan frontend/API gagal.' >&2; exit 1; }
  worker=$(compose ps -q ea-invitation-worker)
  [[ -n $worker && $(docker inspect --format '{{.State.Running}}' "$worker") == true ]] || { echo 'Worker undangan tidak berjalan.' >&2; exit 1; }
  compose ps voice-auth voice-dashboard ea-invitation-worker
  trap - EXIT
  echo "Deploy selesai. Backup konfigurasi: $backup"
  exit 0
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
ecs=${1:-root@192.167.10.5}
[[ $ecs =~ ^[a-zA-Z0-9_.@-]+$ && $ecs != -* ]]
git merge-base --is-ancestor 95c87f6 HEAD || { echo 'Checkout tidak memuat commit rilis 95c87f6.' >&2; exit 1; }
git diff --quiet 95c87f6 -- voice-auth-backend/app/routes/enterprise_architecture_api.py voice-auth-backend/app/services/ea_calendar_invites.py voice-auth-backend/app/services/ea_invitation_queue.py voice-auth-backend/app/services/ea_invitation_worker.py || { echo 'File backend berbeda dari commit rilis 95c87f6.' >&2; exit 1; }
stage=$(mktemp -d /tmp/coreanalytics-calendar-mac.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -rf -- "$stage"' EXIT
ssh -MNf -S "$control" "$ecs"
remote=$(ssh -S "$control" "$ecs" 'umask 077; mktemp -d /tmp/coreanalytics-calendar-release.XXXXXXXX')
[[ $remote =~ ^/tmp/coreanalytics-calendar-release\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$control" "$0" voice-auth-backend/app/routes/enterprise_architecture_api.py voice-auth-backend/app/services/{ea_calendar_invites,ea_invitation_queue,ea_invitation_worker}.py "$ecs:$remote/"
harbor=172.16.20.178/coreanalytics
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
tag=v1.3.0-ea-95c87f6
production_base="$registry/studio-worker@sha256:b01c6da409a222510080b464ec787c562b3ec8f9fc0da4fb844c8c5a3e75664c"
echo 'Mengambil image backend production yang tepat dari Aliyun ke Mac...'
docker pull --platform linux/amd64 "$production_base"
ssh -S "$control" "$ecs" "bash '$remote/deploy-production-ea-calendar.sh' --prepare-server '$remote'"
mkdir -p "$stage/build"
scp -o "ControlPath=$control" "$ecs:$remote/server.py" "$ecs:$remote/studio_native_runtime.py" "$stage/build/"
cp voice-auth-backend/app/routes/enterprise_architecture_api.py voice-auth-backend/app/services/{ea_calendar_invites,ea_invitation_queue,ea_invitation_worker}.py "$stage/build/"
chmod 644 "$stage/build"/*.py
cat > "$stage/build/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-calendar-backend-base:95c87f6
COPY server.py /app/server.py
COPY studio_native_runtime.py /app/app/studio_native_runtime.py
COPY enterprise_architecture_api.py /app/app/routes/enterprise_architecture_api.py
COPY ea_calendar_invites.py ea_invitation_queue.py ea_invitation_worker.py /app/app/services/
DOCKERFILE
docker tag "$production_base" coreanalytics-calendar-backend-base:95c87f6
DOCKER_BUILDKIT=0 docker build --network none --platform linux/amd64 -t "$harbor/studio-worker:$tag" "$stage/build"
docker run --rm --network none --platform linux/amd64 -e CORE_STUDIO_RUNTIME_ROLE=native-worker --entrypoint python "$harbor/studio-worker:$tag" -c 'from app.routes.enterprise_architecture_api import enterprise_architecture_bp; from app.services.ea_invitation_worker import deliver; assert enterprise_architecture_bp.name == "enterprise_architecture"'
echo 'Mendorong backend ke Harbor...'
docker push "$harbor/studio-worker:$tag"
docker pull --platform linux/amd64 "$harbor/studio-worker:$tag"
docker pull --platform linux/amd64 "$harbor/voice-dashboard:$tag"
docker tag "$harbor/studio-worker:$tag" "$registry/studio-worker:$tag"
docker tag "$harbor/voice-dashboard:$tag" "$registry/voice-dashboard:$tag"
echo 'Menerbitkan kedua image dari Mac ke Aliyun...'
docker push "$registry/studio-worker:$tag"
docker push "$registry/voice-dashboard:$tag"
ssh -S "$control" "$ecs" "bash '$remote/deploy-production-ea-calendar.sh' --deploy-server '$remote'"
