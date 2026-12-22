#!/usr/bin/env bash
# macOS entry point. Default mode verifies the native release locally only.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:---check}
backup=${2:-}
if [[ $mode == --rollback ]]; then
  [[ $# == 2 && $backup =~ ^/root/coreanalytics-rollback-140\.[a-zA-Z0-9_-]+$ ]] || exit 2
elif [[ $# -gt 1 || ! $mode =~ ^--(check|preflight|deploy|status)$ ]]; then
  echo 'Gunakan --check | --preflight | --deploy | --status | --rollback DIREKTORI' >&2
  exit 2
fi
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 ]]
target=root@192.167.10.5
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
local_docker() { docker --context desktop-linux "$@"; }
stage=$(mktemp -d /tmp/ca140.XXXXXXXX)
socket="$stage/ssh"
owned=0
cleanup() {
  local result=$?
  if [[ $owned == 1 ]]; then ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true; fi
  rm -rf "$stage"
  if [[ $result == 255 ]]; then echo 'Periksa SSH dan jalankan --status sebelum mengulangi deploy.' >&2; fi
  exit "$result"
}
trap cleanup EXIT
cp scripts/{server-140.py,server-134-windows.py,probe-134-windows.py,verify-image-131.py,images-134-windows.lock,images-134-briefing.lock,images-140.lock} docker-compose.140.prod.yml "$stage/"
python3 -B -c 'import runpy,sys; runpy.run_path(sys.argv[1])["locked"]()' "$stage/server-140.py"
python3 -B scripts/migration-140.py > "$stage/migration.sql"
if [[ $mode != --status && $mode != --rollback ]]; then
  [[ $(local_docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
  refs=()
  hashes=()
  while read -r name tag digest; do
    ref=coreanalytics-140-$name:$tag
    [[ $(local_docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$ref") == "$digest linux/amd64" ]] || exit 1
    repo=$name
    if [[ $name == studio-api ]]; then repo=studio-worker; fi
    refs+=("$registry/$repo:$tag")
    hashes+=("$digest")
    echo "OK $name $tag linux/amd64"
  done < "$stage/images-140.lock"
  [[ ${#refs[@]} == 4 ]]
  local_docker run --rm -i --pull never --platform linux/amd64 --network none --entrypoint python \
    "coreanalytics-140-studio-api:$(awk '$1=="studio-api"{print $2}' "$stage/images-140.lock")" -B - < scripts/test-140-api.py
  local_docker run --rm --pull never --platform linux/amd64 --network none --entrypoint python \
    -e CORE_API_URL=https://fixture.invalid -e BEAM_X_CONNECTION=fixture -e BEAM_X_TOKEN=fixture \
    "coreanalytics-140-studio-worker:$(awk '$1=="studio-worker"{print $2}' "$stage/images-140.lock")" -B -c 'import app.services.studio_native_pipeline_worker_main'
  nginx_test=$(sed 's/==\{0,1\} 1\.3\.4/= 1.4.0/' scripts/test-134-briefing-nginx.sh)
  local_docker run --rm --pull never --platform linux/amd64 --network none --tmpfs /srv/briefing:rw,size=1m \
    --entrypoint sh "coreanalytics-140-voice-dashboard:$(awk '$1=="voice-dashboard"{print $2}' "$stage/images-140.lock")" \
    -ec "echo '{}' > /srv/briefing/idx.json; echo '{}' > /srv/briefing/lasik.json; $nginx_test" >/dev/null
  local_docker run --rm -i --pull never --platform linux/amd64 --network none --entrypoint python3 \
    "coreanalytics-140-parquet-reader:$(awk '$1=="parquet-reader"{print $2}' "$stage/images-140.lock")" -B - < scripts/test-140-reader.py
  echo 'Paket native 1.4.0 dan migrasi 126–132 siap. SaaS lokal dan konfigurasi privat tidak disalin.'
fi
if [[ $mode == --check ]]; then exit 0; fi
if [[ -S /tmp/coreanalytics-release-ssh ]] && ssh -S /tmp/coreanalytics-release-ssh -O check "$target" 2>/dev/null; then
  socket=/tmp/coreanalytics-release-ssh
else
  ssh -MNf -S "$socket" -o ServerAliveInterval=20 -o ControlPersist=600 -o StrictHostKeyChecking=yes "$target"
  owned=1
fi
client=(-o "ControlPath=$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false)
remote=$(ssh "${client[@]}" "$target" 'set -e; umask 077; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; mktemp -d /tmp/ca140.XXXXXXXX')
[[ $remote =~ ^/tmp/ca140\.[a-zA-Z0-9]+$ ]]
scp "${client[@]}" "$stage/"{*.py,*.lock,*.sql,*.yml} "$target:$remote/"
if [[ $mode == --deploy || $mode == --preflight ]]; then
  missing=()
  for i in "${!refs[@]}"; do
    ref=${refs[$i]}
    cached=$(ssh "${client[@]}" "$target" "docker image ls --no-trunc --quiet '$ref'")
    if [[ -z $cached ]]; then
      local_docker tag "${hashes[$i]}" "$ref"
      missing+=("$ref")
    fi
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    local_docker save "${missing[@]}" | gzip -1 | ssh "${client[@]}" "$target" 'set -o pipefail; gunzip | docker load'
  fi
fi
ssh -t "${client[@]}" "$target" "python3 -Bu '$remote/server-140.py' '$mode' $backup"
