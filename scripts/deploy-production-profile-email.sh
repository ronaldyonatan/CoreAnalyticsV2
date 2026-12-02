#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

repo=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/studio-worker
base="$repo:v1.2.0-reset"
target="$repo:v1.2.0-profile"
ecs=root@192.167.10.5
app_env=.env.native-files/app-prod.env

for flag in CORE_IDENTITY_PG_VOICE_PRODUCTION CORE_IDENTITY_PG_RESET_PRODUCTION CORE_IDENTITY_PG_PROFILE_WRITE_PRODUCTION; do
    grep -qx "$flag=YES" "$app_env"
done

stage=$(ssh "$ecs" 'umask 077; mktemp -d /etc/coreanalytics/native/.profile-build.XXXXXXXX')
scp "$app_env" \
    voice-auth-backend/app/services/{management_pg_write_repository,identity_pg_repository,auth_service}.py \
    voice-auth-backend/app/routes/management_api.py \
    voice-auth-backend/app/studio_native_runtime.py "$ecs:$stage/"

{
    for module in identity_provider native_voice_trial auth_api; do
        hash=$(shasum -a 256 "voice-auth-backend/app/services/$module.py" | awk '{print $1}')
        printf '%s  /app/app/services/%s.py\n' "$hash" "$module"
    done
    hash=$(shasum -a 256 data-studio-worker/reader/oss_parquet_storage.py | awk '{print $1}')
    printf '%s  /app/oss_parquet_storage.py\n' "$hash"
} | ssh "$ecs" "umask 077; cat > '$stage/base.sha256'"

ssh -o ServerAliveInterval=30 "$ecs" "bash -s -- '$base' '$target' '$stage'" <<'REMOTE'
set -euo pipefail
umask 077
base=$1
target=$2
stage=$3
trap 'rm -f -- "$stage"/{Dockerfile,.dockerignore,base.sha256,app-prod.env,management_pg_write_repository.py,identity_pg_repository.py,auth_service.py,management_api.py,studio_native_runtime.py}; rmdir -- "$stage"' EXIT

cd /root/project/coreanalytics
grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
grep -q '^CORE_STUDIO_WORKER_IMAGE=' studio-compose-prod.env
container=$(bash scripts/compose-native.sh ps -q voice-auth)
if [[ -z "$container" || "$(docker inspect --format '{{.Config.Image}}' "$container")" != "$base" ]]; then
    printf 'Backend aktif harus menggunakan %s sebelum upgrade profil.\n' "$base" >&2
    exit 1
fi
base_id=$(docker inspect --format '{{.Image}}' "$container")
docker run --rm -i --network none --entrypoint sha256sum "$base_id" -c - < "$stage/base.sha256"

local_base=coreanalytics-profile-base:reset
docker tag "$base_id" "$local_base"
printf 'app-prod.env\nbase.sha256\n' > "$stage/.dockerignore"
cat > "$stage/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-profile-base:reset
COPY management_pg_write_repository.py identity_pg_repository.py auth_service.py /app/app/services/
COPY management_api.py /app/app/routes/
COPY studio_native_runtime.py /app/app/
DOCKERFILE
docker build --network none --platform linux/amd64 -t "$target" "$stage"
docker run --rm --network none --entrypoint python \
    -e CORE_STUDIO_RUNTIME_ROLE=native-worker "$target" \
    -c 'from app.routes.management_api import management_bp; from app.services.management_pg_write_repository import production_profile_write_enabled; assert not production_profile_write_enabled()'
docker push "$target"
docker pull --platform linux/amd64 "$target"

backup=$(mktemp -d /etc/coreanalytics/native/profile-backup.XXXXXXXX)
cp -p studio-compose-prod.env /etc/coreanalytics/native/app-prod.env "$backup/"
printf 'Backup production: %s\n' "$backup"
sed -i "s|^CORE_STUDIO_WORKER_IMAGE=.*|CORE_STUDIO_WORKER_IMAGE=$target|" studio-compose-prod.env
install -m 0600 "$stage/app-prod.env" /etc/coreanalytics/native/app-prod.env
bash scripts/compose-native.sh config --quiet
bash scripts/compose-native.sh up -d --no-build --no-deps --force-recreate voice-auth
bash scripts/compose-native.sh ps voice-auth
REMOTE
