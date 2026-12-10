#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ ${1:-} == --prepare ]]; then
    stage=${2:?Provide the staging directory}
    [[ "$stage" =~ ^/tmp/coreanalytics-ea-release\.[A-Za-z0-9]+$ ]]
    cd /root/project/coreanalytics
    compose() { bash scripts/compose-native.sh "$@"; }
    auth=$(compose ps -q voice-auth)
    frontend=$(compose ps -q voice-dashboard)
    [[ -n "$auth" && -n "$frontend" ]]
    bash "$stage/build-ea-backend-image.sh" "$auth" coreanalytics-release-backend:v1.3.0 "$stage/enterprise_architecture_api.py"
    docker tag "$(docker inspect --format '{{.Image}}' "$frontend")" coreanalytics-release-frontend-base:v1.3.0
    mkdir -p "$stage/frontend"
    tar -xzf "$stage/frontend.tar.gz" -C "$stage/frontend"
    cat > "$stage/frontend/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-release-frontend-base:v1.3.0
COPY --chmod=755 dist/ /usr/share/nginx/html/
DOCKERFILE
    docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-release-frontend:v1.3.0 "$stage/frontend"
    exit 0
fi

if [[ ${1:-} == --server ]]; then
    stage=${2:?Provide the staging directory}
    release=${3:?Provide the image tag}
    migrator=${4:-jecisuser}
    [[ "$stage" =~ ^/tmp/coreanalytics-ea-release\.[A-Za-z0-9]+$ ]]
    [[ "$release" == v1.3.0 ]]
    [[ "$migrator" =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
    cd /root/project/coreanalytics
    grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
    compose() { bash scripts/compose-native.sh "$@"; }
    value() { awk -v key="$1" 'index($0,key "=")==1 { value=substr($0,length(key)+2) } END { print value }' studio-compose-prod.env; }

    lock=$(mktemp -d /tmp/coreanalytics-ea-rollback.XXXXXXXX)
    cp -p docker-compose.native.yml studio-compose-prod.env "$lock/"
    app_env=$(value CORE_STUDIO_APP_ENV_FILE)
    worker_env=$(value CORE_STUDIO_WORKER_ENV_FILE)
    [[ -f "$app_env" && -f "$worker_env" && "$app_env" != "$worker_env" ]]
    cp -p "$app_env" "$lock/app.env"
    cp -p "$worker_env" "$lock/worker.env"
    backup_live=false
    restore() {
        status=$?
        if (( status != 0 )) && [[ "$backup_live" == true ]]; then
            printf 'Deploy EA gagal. Memulihkan konfigurasi kontainer dari %s\n' "$lock" >&2
            cp -p "$lock/docker-compose.native.yml" "$lock/studio-compose-prod.env" ./
            cp -p "$lock/app.env" "$app_env"
            cp -p "$lock/worker.env" "$worker_env"
            compose up -d --no-deps --no-build --pull never voice-auth voice-dashboard studio-worker studio-scheduler || true
        fi
    }
    trap restore EXIT

    auth=$(compose ps -q voice-auth)
    frontend=$(compose ps -q voice-dashboard)
    [[ -n "$auth" && -n "$frontend" ]]
    registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
    backend_image="$registry/studio-worker:$release"
    frontend_image="$registry/voice-dashboard:$release"
    docker image inspect "$backend_image" "$frontend_image" >/dev/null
    docker push "$backend_image"
    docker push "$frontend_image"
    docker pull --platform linux/amd64 "$backend_image"
    docker pull --platform linux/amd64 "$frontend_image"

    db_host=$(value CORE_STUDIO_DOCKER_PG_HOST)
    db_address=$(value CORE_STUDIO_DOCKER_PG_HOSTADDR)
    db_port=$(value CORE_STUDIO_DOCKER_PG_PORT)
    db_ca=$(value CORE_STUDIO_PG_CA_FILE)
    [[ -n "$db_host" && -n "$db_address" && -r "$db_ca" ]]
    database=$(docker exec "$auth" python -c 'import os; print(os.getenv("CORE_IDENTITY_PG_DATABASE", "coreanalytics"))')
    [[ "$database" == coreanalytics ]]
    printf 'Migrasi PostgreSQL %s dengan role %s. Masukkan password role PostgreSQL saat diminta.\n' "$database" "$migrator"
    docker run --rm -it --network bridge \
        --mount "type=bind,src=$db_ca,dst=/tmp/postgres-ca.crt,readonly" \
        --mount "type=bind,src=$stage/109_enterprise_architecture.sql,dst=/tmp/109_enterprise_architecture.sql,readonly" \
        -e "PGHOST=$db_host" -e "PGHOSTADDR=$db_address" -e "PGPORT=${db_port:-5432}" \
        -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tmp/postgres-ca.crt postgres:16-alpine \
        psql -X -W -v ON_ERROR_STOP=1 -U "$migrator" -d "$database" -f /tmp/109_enterprise_architecture.sql
    docker exec "$auth" python -c \
        'from app.services.identity_pg_connection import identity_connect; c = identity_connect(); assert c.execute("SELECT count(*) FROM ca_ea.workspace_member WHERE can_edit").fetchone()[0] > 0, "EA has no active rollout member"; c.execute("SELECT revision FROM ca_ea.workspace"); c.close()'

    backup_live=true
    python3 - "$app_env" "$worker_env" <<'PYTHON'
from pathlib import Path
import sys

for name in sys.argv[1:]:
    path = Path(name)
    lines = [line for line in path.read_text().splitlines() if not line.startswith('STUDIO_SQL_ALLOW_PRIVATE=')]
    path.write_text('\n'.join(lines) + '\nSTUDIO_SQL_ALLOW_PRIVATE=true\n')
PYTHON
    python3 - "$backend_image" "$frontend_image" <<'PYTHON'
from pathlib import Path
import re
import sys

backend, dashboard = sys.argv[1:]
compose = Path("docker-compose.native.yml")
config = compose.read_text()
old = '  voice-auth:\n    image: ${CORE_STUDIO_WORKER_IMAGE:-coreanalytics-studio-worker:native}'
new = '  voice-auth:\n    image: ${CORE_VOICE_AUTH_RUNTIME_IMAGE:-${CORE_STUDIO_WORKER_IMAGE:-coreanalytics-studio-worker:native}}'
if new not in config:
    if config.count(old) != 1:
        sys.exit("Cannot safely identify the voice-auth image in docker-compose.native.yml")
    compose.write_text(config.replace(old, new, 1))
profile = Path("studio-compose-prod.env")
content = profile.read_text().rstrip() + "\n"
for key, image in (("CORE_VOICE_AUTH_RUNTIME_IMAGE", backend), ("CORE_VOICE_DASHBOARD_IMAGE", dashboard)):
    content = re.sub(rf"^{key}=.*\n", "", content, flags=re.M) + f"{key}={image}\n"
profile.write_text(content)
PYTHON
    compose config --quiet
    compose up -d --no-deps --no-build --pull never --force-recreate voice-auth voice-dashboard studio-worker studio-scheduler
    port=$(value CORE_DASHBOARD_PORT)
    ready=false
    for attempt in {1..24}; do
        status=$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' \
            "http://127.0.0.1:${port:-18080}/voice-api/api/enterprise-architecture/access" || true)
        if [[ "$status" == 401 ]]; then ready=true; break; fi
        sleep 2
    done
    [[ "$ready" == true ]] || { echo 'Route EA belum siap setelah deploy.' >&2; exit 1; }
    backup_live=false
    compose ps voice-auth voice-dashboard studio-worker studio-scheduler
    printf 'EA production aktif dengan tag %s\nBackup konfigurasi: %s\n' "$release" "$lock"
    exit 0
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
ecs=${1:-root@192.167.10.5}
migrator=${EA_MIGRATOR_USER:-jecisuser}
[[ "$ecs" =~ ^[a-zA-Z0-9_.@-]+$ && "$ecs" != -* ]]
[[ "$migrator" =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
release="v1.3.0"
stage=$(mktemp -d /tmp/coreanalytics-ea-mac.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -r -- "$stage"' EXIT

(
    cd voice-dashboard
    export VITE_STUDIO_PROVIDER=postgres VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_PIPELINE_DRAFTS=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_PIPELINE_RUNTIME=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_PIPELINE_DIRECT=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_SCHEDULER=YES_LOCAL_ONLY \
        VITE_STUDIO_NATIVE_CHARTS=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS=YES_LOCAL_ONLY
    npm run build
    tar -czf "$stage/frontend.tar.gz" dist
)

ssh -MNf -S "$control" "$ecs"
remote=$(ssh -S "$control" "$ecs" 'umask 077; mktemp -d /tmp/coreanalytics-ea-release.XXXXXXXX')
[[ "$remote" =~ ^/tmp/coreanalytics-ea-release\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$control" "$stage/frontend.tar.gz" \
    scripts/{deploy-production-ea,build-ea-backend-image}.sh \
    voice-auth-backend/app/routes/enterprise_architecture_api.py \
    voice-auth-backend/migrations/109_enterprise_architecture.sql "$ecs:$remote/"
ssh -S "$control" "$ecs" "bash '$remote/deploy-production-ea.sh' --prepare '$remote'"
ssh -S "$control" "$ecs" 'docker save coreanalytics-release-backend:v1.3.0 coreanalytics-release-frontend:v1.3.0' | docker load
harbor=172.16.20.178/coreanalytics
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
docker tag coreanalytics-release-backend:v1.3.0 "$harbor/studio-worker:$release"
docker tag coreanalytics-release-frontend:v1.3.0 "$harbor/voice-dashboard:$release"
docker push "$harbor/studio-worker:$release"
docker push "$harbor/voice-dashboard:$release"
docker pull --platform linux/amd64 "$harbor/studio-worker:$release"
docker pull --platform linux/amd64 "$harbor/voice-dashboard:$release"
docker tag "$harbor/studio-worker:$release" "$registry/studio-worker:$release"
docker tag "$harbor/voice-dashboard:$release" "$registry/voice-dashboard:$release"
docker save "$registry/studio-worker:$release" "$registry/voice-dashboard:$release" | ssh -S "$control" "$ecs" 'docker load'
ssh -tt -S "$control" "$ecs" "bash '$remote/deploy-production-ea.sh' --server '$remote' '$release' '$migrator'"
