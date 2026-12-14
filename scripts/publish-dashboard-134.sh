#!/usr/bin/env bash
# Publish only the dashboard, with the production feature flags from 1.3.1.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
stage=$(mktemp -d /tmp/ca134-build.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
repo=172.16.20.178/coreanalytics/voice-dashboard
base=$repo:v1.3.1-02595967c2cc
[[ $(docker image inspect --format '{{.Id}}' "$base") == "$(awk '$1=="voice-dashboard"{print $3}' scripts/images-131.lock)" ]]
bash scripts/build-dashboard-131.sh
cp -R voice-dashboard/dist "$stage/dist"
printf '1.3.4\n' > "$stage/dist/coreanalytics-version.txt"
cat > "$stage/Dockerfile" <<'BUILD'
ARG BASE
FROM ${BASE}
RUN rm -rf /usr/share/nginx/html/assets
COPY --chmod=0755 dist/ /usr/share/nginx/html/
BUILD
docker build --pull=false --network none --platform linux/amd64 --build-arg "BASE=$base" -t coreanalytics-134-web:candidate "$stage"
id=$(docker image inspect --format '{{.Id}}' coreanalytics-134-web:candidate)
[[ $id =~ ^sha256:[0-9a-f]{64}$ ]]
docker run --rm --network none --pull never --platform linux/amd64 --entrypoint sh "$id" -ec '
  cd /usr/share/nginx/html
  test "$(cat coreanalytics-version.txt)" = 1.3.4
  grep -q "Buat blok sementara" assets/App-*.js
  grep -q "ea-kanban-card" assets/App-*.js
  grep -q "data-scale=weeks" assets/*.css
  grep -q "ea-kanban-lane" assets/*.css
  grep -q "ea-project-task-controls" assets/App-*.js
  grep -q "ea-project-task-controls" assets/*.css
  grep -q "ea-meeting-row" assets/App-*.js
  grep -q "ea-meeting-detail" assets/*.css
'
tag=v1.3.4-${id:7:12}
image=$repo:$tag
if current=$(docker manifest inspect "$image" 2>&1); then
  [[ $(python3 -c 'import json,sys; print(json.load(sys.stdin)["config"]["digest"])' <<<"$current") == "$id" ]]
else
  case "$current" in
    *"no such manifest"*|*"manifest unknown"*|*"MANIFEST_UNKNOWN"*|"unknown: artifact coreanalytics/voice-dashboard:$tag not found") ;;
    *) echo "Tidak dapat memeriksa tag Harbor $image" >&2; exit 1 ;;
  esac
  docker tag "$id" "$image"
  docker push "$image"
fi
docker pull --platform linux/amd64 "$image"
[[ $(docker image inspect --format '{{.Id}}' "$image") == "$id" ]]
echo "voice-dashboard $tag $id" > scripts/images-134.lock
cat scripts/images-134.lock
