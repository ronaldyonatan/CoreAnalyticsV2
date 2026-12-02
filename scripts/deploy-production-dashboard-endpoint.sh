#!/usr/bin/env bash
set -euo pipefail

harbor=172.16.20.178/coreanalytics/voice-dashboard:v1.2.0-endpoint
acr=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard:v1.2.0-endpoint
ecs=root@192.167.10.5

# Use the Harbor release and the ACR login already stored on ECS.
docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" "$acr"
docker save "$acr" | gzip -1 | ssh "$ecs" 'docker load'

ssh "$ecs" "bash -s -- '$acr'" <<'REMOTE'
set -euo pipefail
umask 077
image=$1
cd /root/project/coreanalytics
grep -qx 'STUDIO_COMPOSE_TARGET=2' .env.native-mode
grep -q '^CORE_VOICE_DASHBOARD_IMAGE=' studio-compose-prod.env

docker push "$image"
docker pull --platform linux/amd64 "$image"

backup=$(mktemp ./studio-compose-prod.env.before-dashboard.XXXXXXXX)
cp -p studio-compose-prod.env "$backup"
printf 'Backup: %s\n' "$backup"
sed -i "s|^CORE_VOICE_DASHBOARD_IMAGE=.*|CORE_VOICE_DASHBOARD_IMAGE=$image|" studio-compose-prod.env
bash scripts/compose-native.sh config --quiet
bash scripts/compose-native.sh up -d --no-build --no-deps voice-dashboard
bash scripts/compose-native.sh ps voice-dashboard
REMOTE
