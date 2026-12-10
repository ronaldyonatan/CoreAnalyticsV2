#!/usr/bin/env bash
set -euo pipefail
umask 077

ecs=${1:-root@192.167.10.5}
[[ "$ecs" =~ ^[a-zA-Z0-9_.@-]+$ && "$ecs" != -* ]]
harbor=172.16.20.178/coreanalytics/voice-dashboard:v1.3.0
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard:v1.3.0
stage=$(mktemp -d /tmp/coreanalytics-frontend-fix.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -r -- "$stage"' EXIT

ssh -MNf -S "$control" "$ecs"
# Restore service immediately while the corrected image is prepared.
ssh -S "$control" "$ecs" 'cd /root/project/coreanalytics && container=$(bash scripts/compose-native.sh ps -q voice-dashboard) && test -n "$container" && docker exec -u 0 "$container" chmod -R a+rX /usr/share/nginx/html'

docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" coreanalytics-frontend-fix-base:v1.3.0
cat > "$stage/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-frontend-fix-base:v1.3.0
RUN chmod -R a+rX /usr/share/nginx/html
DOCKERFILE
docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-frontend-fix:v1.3.0 "$stage"
docker run --rm --platform linux/amd64 --user 101 --entrypoint sh coreanalytics-frontend-fix:v1.3.0 -c 'test -r /usr/share/nginx/html/index.html && test -x /usr/share/nginx/html/assets'
docker tag coreanalytics-frontend-fix:v1.3.0 "$harbor"
docker push "$harbor"
docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" "$registry"
docker save "$registry" | ssh -S "$control" "$ecs" 'docker load'
ssh -S "$control" "$ecs" "docker push '$registry' && docker pull --platform linux/amd64 '$registry'"
ssh -S "$control" "$ecs" 'cd /root/project/coreanalytics && bash scripts/compose-native.sh up -d --no-deps --no-build --pull never --force-recreate voice-dashboard && bash scripts/compose-native.sh ps voice-dashboard && port=$(awk -F= '\''/^CORE_DASHBOARD_PORT=/{print $2}'\'' studio-compose-prod.env | tail -1) && code=$(curl -s --max-time 10 -o /dev/null -w "%{http_code}" "http://127.0.0.1:${port:-18080}/") && echo "Dashboard HTTP: $code" && test "$code" = 200'
