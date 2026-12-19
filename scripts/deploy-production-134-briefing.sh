#!/usr/bin/env bash
# macOS Bash 3.2. Default is local-only. Remote operations require an explicit flag.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:---check}
backup=${2:-}
if [[ $mode == --rollback ]]; then
  [[ $# == 2 && $backup =~ ^/root/coreanalytics-rollback-134briefing\.[a-zA-Z0-9_-]+$ ]] || {
    echo 'Gunakan --rollback /root/coreanalytics-rollback-134briefing.xxxxxxxx dari hasil deploy.' >&2; exit 2; }
elif [[ $# -gt 1 || ! $mode =~ ^--(check|preflight|deploy|status)$ ]]; then
  echo 'Pilihan --check | --preflight | --deploy | --status | --rollback DIREKTORI' >&2
  exit 2
fi
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 ]]
target=root@192.167.10.5
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
local_docker() { docker --context desktop-linux "$@"; }
stage=$(mktemp -d /tmp/cabrief134.XXXXXXXX)
socket="$stage/ssh"
master=0
cleanup() {
  local result=$?
  if [[ $master == 1 ]]; then ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true; fi
  rm -rf "$stage"
  if [[ $result == 255 ]]; then echo 'SSH terputus. Jalankan --status sebelum mengulangi deploy.' >&2; fi
  exit "$result"
}
trap cleanup EXIT
cp scripts/{server-134-briefing.py,server-134-windows.py,verify-image-131.py,images-134-briefing.lock,test-134-briefing-nginx.sh} "$stage/"
python3 -B -c 'import runpy,sys; runpy.run_path(sys.argv[1])["locked"]()' "$stage/server-134-briefing.py"
if [[ $mode != --status && $mode != --rollback ]]; then
  [[ $(local_docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
  refs=()
  hashes=()
  while read -r name tag digest; do
    ref=coreanalytics-briefing-$name:$tag
    [[ $(local_docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$ref") == "$digest linux/amd64" ]] || {
      echo "Periksa image lokal $ref dan lock." >&2; exit 1; }
    if [[ $name == voice-dashboard ]]; then
      local_docker run --rm --pull never --platform linux/amd64 --network none --tmpfs /srv/briefing:rw,size=1m \
        --entrypoint sh "$ref" -ec "echo '{}' > /srv/briefing/idx.json; echo '{}' > /srv/briefing/lasik.json; $(cat "$stage/test-134-briefing-nginx.sh")" >/dev/null
      repo=voice-dashboard
    else
      local_docker run --rm --pull never --platform linux/amd64 --network none --read-only --cap-drop ALL \
        --security-opt no-new-privileges:true --memory 256m --pids-limit 64 --tmpfs /out:rw,uid=65532,gid=65532,size=8m \
        "$ref" probe.py --offline >/dev/null
      repo=studio-worker
    fi
    refs+=("$registry/$repo:$tag")
    hashes+=("$digest")
    echo "OK $name $tag linux/amd64"
  done < "$stage/images-134-briefing.lock"
  [[ ${#refs[@]} == 2 ]]
  echo 'Pemeriksaan lokal Executive Briefing 1.3.4 lulus.'
fi
if [[ $mode == --check ]]; then exit 0; fi

ssh -MNf -S "$socket" -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ControlPersist=600 "$target"
master=1
ssh -S "$socket" -O check "$target"
client=(-o "ControlPath=$socket" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=false)
remote=$(ssh "${client[@]}" "$target" 'set -e; umask 077; cd /root/project/coreanalytics; test "$(cat .env.native-mode)" = STUDIO_COMPOSE_TARGET=2; mktemp -d /tmp/cabrief134.XXXXXXXX')
[[ $remote =~ ^/tmp/cabrief134\.[a-zA-Z0-9]+$ ]]
scp "${client[@]}" "$stage/"{*.py,*.lock,*.sh} "$target:$remote/"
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
    echo "Mengirim ${#missing[@]} image ke cache Docker server."
    local_docker save "${missing[@]}" | gzip -1 | ssh "${client[@]}" "$target" 'set -o pipefail; gunzip | docker load'
  fi
fi
ssh "${client[@]}" "$target" "python3 -Bu '$remote/server-134-briefing.py' '$mode' $backup"
