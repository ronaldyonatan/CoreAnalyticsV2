#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

candidate=coreanalytics-studio-worker:password-reset-check
tag=v1.2.0-reset
harbor=172.16.20.178/coreanalytics
acr_host=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com
target="$acr_host/poc-acs/coreanalytics/studio-worker:$tag"
ecs=root@192.167.10.5
app_env=.env.native-files/app-prod.env

test -s "$app_env"
grep -qx 'CORE_IDENTITY_PG_VOICE_PRODUCTION=YES' "$app_env"
grep -qx 'CORE_IDENTITY_PG_RESET_PRODUCTION=YES' "$app_env"
for key in CORE_SMTP_HOST CORE_SMTP_FROM CORE_PASSWORD_RESET_SECRET; do
    if ! grep -Eq "^${key}=.+" "$app_env"; then
        printf 'Konfigurasi belum diisi: %s\n' "$key" >&2
        exit 1
    fi
done
docker image inspect "$candidate" --format '{{.Os}}/{{.Architecture}}' | grep -qx linux/amd64
docker tag "$candidate" "$harbor/studio-worker:$tag"
docker push "$harbor/studio-worker:$tag"

# Reuse the registry login already stored on ECS. Stream the tested image
# directly to Docker without saving a separate archive on the server.
docker tag "$candidate" "$target"
docker save "$target" | gzip -1 | ssh -o ServerAliveInterval=30 "$ecs" 'docker load'
ssh "$ecs" "docker push '$target'"

# Upload a private staged env file before changing the running deployment.
stage=$(ssh "$ecs" 'umask 077; mktemp /etc/coreanalytics/native/.app-reset.XXXXXXXX')
scp "$app_env" "$ecs:$stage"
ssh "$ecs" "bash -s -- '$target' '$stage'" <<'REMOTE'
set -euo pipefail
umask 077
target=$1
stage=$2
cd /root/project/coreanalytics
grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
grep -q '^CORE_STUDIO_WORKER_IMAGE=' studio-compose-prod.env
docker pull --platform linux/amd64 "$target"
backup=$(mktemp -d /etc/coreanalytics/native/password-reset-backup.XXXXXXXX)
cp -p studio-compose-prod.env /etc/coreanalytics/native/app-prod.env "$backup/"
printf 'Backup production: %s\n' "$backup"
sed -i "s|^CORE_STUDIO_WORKER_IMAGE=.*|CORE_STUDIO_WORKER_IMAGE=$target|" studio-compose-prod.env
chmod 600 "$stage"
mv -- "$stage" /etc/coreanalytics/native/app-prod.env
bash scripts/compose-native.sh up -d --no-build --no-deps --force-recreate voice-auth
bash scripts/compose-native.sh ps voice-auth
REMOTE
