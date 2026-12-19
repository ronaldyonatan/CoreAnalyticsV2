#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/caforensic134\.[A-Za-z0-9]+$ ]]
cd /root/project/coreanalytics
exec 9>/run/lock/coreanalytics-131.lock
flock -n 9 || { echo 'Deployment lain sedang berjalan.' >&2; exit 1; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 ]]
profile=studio-compose-prod.env
value() { awk -v k="$1" 'index($0,k "=")==1 {v=substr($0,length(k)+2)} END {print v}' "$profile"; }
compose() { bash scripts/compose-native.sh "$@"; }
base=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
declare -A image id
while read -r repo tag hash; do
 [[ $repo =~ ^(voice-dashboard|studio-api)$ && $tag =~ ^v1\.3\.4-forensic-[a-f0-9]{12}$ && $hash =~ ^sha256:[a-f0-9]{64}$ ]]
 dest=$repo; [[ $repo != studio-api ]] || dest=studio-worker
 image[$repo]="$base/$dest:$tag"; id[$repo]=$hash
done < "$stage/images.lock"
[[ ${#image[@]} == 2 ]]
check() { local c; c=$(compose ps -q "$1"); [[ -n $c && $(docker inspect --format '{{.Config.Image}}' "$c") == "$2" ]]; }
check voice-auth "$base/studio-worker:v1.3.4-sqlquery-5129eb16a932"
check voice-dashboard "$base/voice-dashboard:v1.3.4-sqlquery-ba51056caf11"
compose config --quiet
verify() { local actual; actual=$(docker image inspect --format '{{.Id}}' "${image[$1]}"); if [[ $actual != "${id[$1]}" ]]; then docker image save "${image[$1]}" | python3 "$stage/verify-image-131.py" "${id[$1]}"; fi; }
for repo in studio-api voice-dashboard; do verify "$repo"; done
if [[ ${1:-} == check ]]; then echo 'Preflight target dan image Forensics berhasil.'; exit 0; fi
[[ ${1:-} == deploy ]]
for repo in studio-api voice-dashboard; do docker push "${image[$repo]}"; docker pull --platform linux/amd64 "${image[$repo]}"; verify "$repo"; done
backup=$(mktemp -d /root/coreanalytics-rollback-134forensic.XXXXXXXX)
cp -p "$profile" "$backup/"
started=false
rollback() { rc=$?; trap - EXIT ERR; cp -p "$backup/$profile" "$profile"; if [[ $started == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate voice-auth voice-dashboard || true; fi; echo "Rilis dihentikan, konfigurasi dipulihkan dari $backup." >&2; exit "$rc"; }
trap rollback EXIT
python3 - "$profile" "${image[studio-api]}" "${image[voice-dashboard]}" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]);lines=p.read_text().splitlines();values=dict(zip(('CORE_VOICE_AUTH_RUNTIME_IMAGE','CORE_VOICE_DASHBOARD_IMAGE'),sys.argv[2:]))
for key,value in values.items():
 indexes=[i for i,line in enumerate(lines) if line.startswith(key+'=')]
 if len(indexes)!=1: raise SystemExit('Konfigurasi image tidak unik: '+key)
 lines[indexes[0]]=key+'='+value
p.write_text('\n'.join(lines)+'\n')
PY
compose config --quiet
started=true
compose up -d --no-deps --no-build --pull never --force-recreate voice-auth voice-dashboard
port=$(value CORE_DASHBOARD_PORT);port=${port:-18080};[[ $port =~ ^[0-9]+$ ]]
for attempt in {1..60}; do
 ea=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/voice-api/api/enterprise-architecture/access" || true)
 sql=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{"query":"SELECT 1"}' "http://127.0.0.1:$port/voice-api/api/studio/native-connections/6bb05c60-e7f3-46c1-8a94-3dca2afc8e68/sql-query-preview" || true)
 if [[ $ea == 401 && $sql == 401 && $(curl -fsS --max-time 4 "http://127.0.0.1:$port/coreanalytics-version.txt" 2>/dev/null) == 1.3.4 ]]; then trap - EXIT; echo "Perbaikan Forensics selesai. Cadangan konfigurasi: $backup"; exit 0; fi
 sleep 2
done
echo "Verifikasi gagal (EA HTTP: $ea; SQL HTTP: $sql)." >&2
exit 1
