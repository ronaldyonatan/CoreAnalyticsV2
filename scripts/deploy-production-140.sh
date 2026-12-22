#!/usr/bin/env bash
# macOS entry point. Default mode verifies the native release locally only.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:---check}
backup=${2:-}
if [[ $mode == --rollback ]]; then
  [[ $# == 2 && $backup =~ ^/root/coreanalytics-rollback-140\.[a-zA-Z0-9_-]+$ ]] || exit 2
elif [[ $# -gt 1 || ! $mode =~ ^--(check|connect|disconnect|preflight|deploy|status)$ ]]; then
  echo 'Gunakan --check | --connect | --disconnect | --preflight | --deploy | --status | --rollback DIREKTORI' >&2
  exit 2
fi
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 ]]
target=root@192.167.10.5
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
local_docker() { docker --context desktop-linux "$@"; }
stage=$(mktemp -d /tmp/ca140.XXXXXXXX)
socket="$stage/ssh"
owned=0
phase=local
session="$HOME/.ssh/coreanalytics-140-control"
ssh_options=(-o StrictHostKeyChecking=yes -o ConnectTimeout=12 -o ServerAliveInterval=20 -o ServerAliveCountMax=3)
cleanup() {
  local result=$?
  if [[ $owned == 1 ]]; then ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true; fi
  rm -rf "$stage"
  if [[ $result == 255 ]]; then
    case "$phase" in
      login) echo 'Sesi SSH belum terbentuk. Periksa akses SSH, VPN dan autentikasi server. Belum ada file yang dikirim atau migrasi yang dijalankan.' >&2 ;;
      upload) echo 'SSH terputus saat menyiapkan paket. Migrasi belum dimulai.' >&2 ;;
      server) echo 'SSH terputus saat skrip server berjalan. Periksa --status sebelum mengulangi deploy.' >&2 ;;
    esac
  fi
  exit "$result"
}
trap cleanup EXIT
master_active() {
  [[ -S $1 && -O $1 && ! -L $1 ]] && ssh -S "$1" -O check "$target" >/dev/null 2>&1
}
if [[ $mode == --disconnect ]]; then
  if master_active "$session"; then ssh -S "$session" -O exit "$target"; fi
  exit 0
fi
if [[ $mode != --check ]]; then
  phase=login
  if master_active "$session"; then
    socket="$session"
  elif [[ $mode == --connect ]]; then
    # Explicit password session for the Mac operator. Do not offer agent keys first.
    socket="$session"
    echo 'Membuka sesi SSH untuk rilis 1.4.0. Masukkan sandi hanya di Terminal Mac.'
    ssh -MNf -S "$socket" "${ssh_options[@]}" -o ControlPersist=10m \
      -o PreferredAuthentications=keyboard-interactive,password -o NumberOfPasswordPrompts=1 "$target"
  elif master_active /tmp/coreanalytics-release-ssh; then
    socket=/tmp/coreanalytics-release-ssh
  else
    ssh -MNf -S "$socket" "${ssh_options[@]}" -o ControlPersist=600 "$target"
    owned=1
  fi
  master_active "$socket" || exit 255
  client=(-o "ControlPath=$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false)
  ssh -nT "${client[@]}" "$target" 'set -e; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; test -r scripts/compose-native.sh; echo "SSH tersambung. Target production terverifikasi."'
  if [[ $mode == --connect ]]; then
    echo 'Sesi siap digunakan. Sesi ditutup setelah 10 menit tanpa aktivitas, atau gunakan --disconnect.'
    exit 0
  fi
  if [[ $mode == --status ]]; then
    ssh -nT "${client[@]}" "$target" 'set -e; cd /root/project/coreanalytics; bash scripts/compose-native.sh ps --format "table {{.Service}}\t{{.Image}}\t{{.Status}}"'
    exit 0
  fi
  phase=local
fi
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
phase=upload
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
phase=server
ssh -t "${client[@]}" "$target" "python3 -Bu '$remote/server-140.py' '$mode' $backup"
