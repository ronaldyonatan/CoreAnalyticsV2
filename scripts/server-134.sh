#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
phase='pemeriksaan target'
trap 'echo "Gagal pada $phase (baris $LINENO)." >&2' ERR
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/ca134\.[A-Za-z0-9]+$ ]]
cd /root/project/coreanalytics
exec 9>/run/lock/coreanalytics-131.lock
flock -n 9 || { echo 'Deployment lain sedang berjalan.' >&2; exit 1; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 ]]
profile=studio-compose-prod.env
compose() { bash scripts/compose-native.sh "$@"; }
value() { awk -v key="$1" 'index($0,key "=")==1 {print substr($0,length(key)+2)}' "$profile"; }
read -r repo tag expected < "$stage/images-134.lock"
[[ $repo == voice-dashboard && $expected =~ ^sha256:[0-9a-f]{64}$ && $tag == "v1.3.4-${expected:7:12}" ]]
base=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard
image=$base:$tag
stable=$base:v1.3.2-0340c405cf17
board=$base:v1.3.3-30ac150d286c
current=$(docker inspect --format '{{.Config.Image}}' "$(compose ps -q voice-dashboard)")
[[ $current == "$(value CORE_VOICE_DASHBOARD_IMAGE)" && ( $current == "$stable" || $current == "$board" || $current == "$image" ) ]] || {
  echo 'Versi dashboard production berbeda. Deployment dihentikan.' >&2; exit 1;
}
port=$(value CORE_DASHBOARD_PORT)
port=${port:-18080}
[[ $port =~ ^[0-9]+$ ]]
url=http://127.0.0.1:$port
compose config --quiet
if [[ $1 == check ]]; then echo "Dashboard production terverifikasi ($current)."; exit 0; fi
[[ $1 == deploy ]]
verify() {
  local id
  id=$(docker image inspect --format '{{.Id}}' "$image")
  [[ $id =~ ^sha256:[0-9a-f]{64}$ ]]
  if [[ $id != "$expected" ]]; then
    docker image save "$image" | python3 "$stage/verify-image-131.py" "$expected"
  fi
  [[ $(docker image inspect --format '{{.Id}}' "$image") == "$id" ]]
}
phase='verifikasi dan publikasi image Aliyun'
verify
docker push "$image"
docker pull --platform linux/amd64 "$image"
verify
phase='pembaruan dashboard'
start_dashboard() { compose up -d --no-deps --no-build --pull never --force-recreate voice-dashboard; }
if [[ $current != "$image" ]]; then
  backup=$(mktemp -d /root/coreanalytics-rollback-134.XXXXXXXX)
  cp -p "$profile" "$backup/"
  started=false
  rollback() {
    local rc=$?
    trap - EXIT ERR
    echo "Memulihkan dashboard dari $backup." >&2
    cp -p "$backup/$profile" "$profile"
    if [[ $started == true ]]; then
      start_dashboard || echo 'Periksa pemulihan dashboard secara manual.' >&2
    fi
    exit "$rc"
  }
  trap rollback EXIT
  python3 - "$profile" "$current" "$image" <<'PY'
import sys
from pathlib import Path
profile, old, new = sys.argv[1:]
path = Path(profile)
lines = path.read_text().splitlines()
prefix = 'CORE_VOICE_DASHBOARD_IMAGE='
if lines.count(prefix+old) != 1:
    raise SystemExit('Konfigurasi sebelumnya tidak sesuai.')
lines[lines.index(prefix+old)] = prefix+new
path.write_text('\n'.join(lines)+'\n')
PY
  compose config --quiet
  started=true
  start_dashboard
  echo "Cadangan konfigurasi tersimpan di $backup."
fi
phase='verifikasi versi, dashboard dan akses API'
container=$(compose ps -q voice-dashboard)
running_id=$(docker inspect --format '{{.Image}}' "$container")
[[ $(docker inspect --format '{{.Config.Image}}' "$container") == "$image" ]]
[[ $running_id == "$expected" || $running_id == "$(docker image inspect --format '{{.Id}}' "$image")" ]]
docker exec "$container" sh -ec '
  cd /usr/share/nginx/html
  grep -q "Buat blok sementara" assets/App-*.js
  grep -q "ea-kanban-card" assets/App-*.js
  grep -q "data-scale=weeks" assets/*.css
  grep -q "ea-kanban-lane" assets/*.css
  grep -q "ea-project-task-controls" assets/App-*.js
  grep -q "ea-meeting-detail" assets/App-*.js
  grep -q "ea-meeting-row" assets/*.css
'
for attempt in {1..30}; do
  if [[ $(curl -fsS --max-time 4 "$url/coreanalytics-version.txt" 2>/dev/null) == 1.3.4 &&
        $(curl -fsS --max-time 4 "$url/" 2>/dev/null) == *assets/index-*.js* &&
        $(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "$url/voice-api/api/enterprise-architecture/access") == 401 ]]; then
    trap - EXIT
    echo "LIVE CoreAnalytics 1.3.4 — Board ringkas, Gantt mingguan dan Calendar ($tag)"
    exit 0
  fi
  sleep 2
done
echo 'Pemeriksaan HTTP gagal.' >&2
exit 1
