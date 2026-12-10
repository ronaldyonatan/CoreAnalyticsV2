#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

ecs=${1:-root@192.167.10.5}
[[ "$ecs" =~ ^[a-zA-Z0-9_.@-]+$ && "$ecs" != -* ]]
harbor=172.16.20.178/coreanalytics/voice-dashboard:v1.3.0
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard:v1.3.0
stage=$(mktemp -d /tmp/coreanalytics-legacy-deploy.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -r -- "$stage"' EXIT

(
  cd voice-dashboard
  export VITE_STUDIO_PROVIDER=postgres VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL=YES_LOCAL_ONLY \
    VITE_STUDIO_NATIVE_PIPELINE_DRAFTS=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_PIPELINE_RUNTIME=YES_LOCAL_ONLY \
    VITE_STUDIO_NATIVE_PIPELINE_DIRECT=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_SCHEDULER=YES_LOCAL_ONLY \
    VITE_STUDIO_NATIVE_CHARTS=YES_LOCAL_ONLY VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS=YES_LOCAL_ONLY
  npm run build
)
cp -R voice-dashboard/dist "$stage/dist"
docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" coreanalytics-legacy-frontend-base:v1.3.0
cat > "$stage/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-legacy-frontend-base:v1.3.0
COPY --chmod=755 dist/ /usr/share/nginx/html/
DOCKERFILE
docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-legacy-frontend:v1.3.0 "$stage"
docker run --rm --platform linux/amd64 --user 101 --entrypoint sh coreanalytics-legacy-frontend:v1.3.0 -c 'test -r /usr/share/nginx/html/index.html && test -x /usr/share/nginx/html/assets'
docker tag coreanalytics-legacy-frontend:v1.3.0 "$harbor"
docker push "$harbor"
docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" "$registry"
ssh -MNf -S "$control" "$ecs"
docker save "$registry" | ssh -S "$control" "$ecs" 'docker load'
ssh -S "$control" "$ecs" "docker push '$registry' && docker pull --platform linux/amd64 '$registry'"
ssh -S "$control" "$ecs" 'cd /root/project/coreanalytics && bash scripts/compose-native.sh up -d --no-deps --no-build --pull never --force-recreate voice-dashboard && bash scripts/compose-native.sh ps voice-dashboard && port=$(awk -F= '\''/^CORE_DASHBOARD_PORT=/{print $2}'\'' studio-compose-prod.env | tail -1) && code=$(curl -s --max-time 10 -o /dev/null -w "%{http_code}" "http://127.0.0.1:${port:-18080}/") && echo "Dashboard HTTP: $code" && test "$code" = 200'
