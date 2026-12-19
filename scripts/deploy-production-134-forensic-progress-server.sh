#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stage=$(cd "$(dirname "$0")" && pwd)
[[ $stage =~ ^/tmp/caforensicprogress\.[A-Za-z0-9]+$ ]]
cd /root/project/coreanalytics
exec 9>/run/lock/coreanalytics-131.lock
flock -n 9 || { echo 'Deployment lain sedang berjalan.' >&2; exit 1; }
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=2 ]]
profile=studio-compose-prod.env
value() { awk -v k="$1" 'index($0,k "=")==1 {v=substr($0,length(k)+2)} END {print v}' "$profile"; }
compose() { bash scripts/compose-native.sh "$@"; }
base=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/voice-dashboard
read -r repo tag expected < "$stage/images.lock"
[[ $repo == voice-dashboard && $tag =~ ^v1\.3\.4-forensic-progress-[a-f0-9]{12}$ && $expected =~ ^sha256:[a-f0-9]{64}$ ]]
image=$base:$tag
current=$(docker inspect --format '{{.Config.Image}}' "$(compose ps -q voice-dashboard)")
[[ $current == "$base:v1.3.4-forensic-de2205a7060f" && $(value CORE_VOICE_DASHBOARD_IMAGE) == "$current" ]]
compose config --quiet
verify() { local actual; actual=$(docker image inspect --format '{{.Id}}' "$image"); if [[ $actual != "$expected" ]]; then docker image save "$image" | python3 "$stage/verify-image-131.py" "$expected"; fi; }
verify
if [[ ${1:-} == check ]]; then echo 'Preflight indikator Forensics berhasil.'; exit 0; fi
[[ ${1:-} == deploy ]]
docker push "$image"
docker pull --platform linux/amd64 "$image"
verify
backup=$(mktemp -d /root/coreanalytics-rollback-134progress.XXXXXXXX)
cp -p "$profile" "$backup/"
started=false
rollback() { rc=$?; trap - EXIT ERR; cp -p "$backup/$profile" "$profile"; if [[ $started == true ]]; then compose up -d --no-deps --no-build --pull never --force-recreate voice-dashboard || true; fi; echo "Rilis dihentikan, konfigurasi dipulihkan dari $backup." >&2; exit "$rc"; }
trap rollback EXIT
python3 - "$profile" "$current" "$image" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]);old=sys.argv[2];new=sys.argv[3];lines=p.read_text().splitlines();key='CORE_VOICE_DASHBOARD_IMAGE='
if lines.count(key+old)!=1:raise SystemExit('Konfigurasi dashboard tidak sesuai.')
lines[lines.index(key+old)]=key+new;p.write_text('\n'.join(lines)+'\n')
PY
compose config --quiet
started=true
compose up -d --no-deps --no-build --pull never --force-recreate voice-dashboard
port=$(value CORE_DASHBOARD_PORT);port=${port:-18080};[[ $port =~ ^[0-9]+$ ]]
for attempt in {1..60}; do
 ea=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/voice-api/api/enterprise-architecture/access" || true)
 if [[ $ea == 401 && $(curl -fsS --max-time 4 "http://127.0.0.1:$port/coreanalytics-version.txt" 2>/dev/null) == 1.3.4 ]]; then trap - EXIT; echo "Indikator Forensics berhasil dirilis. Cadangan konfigurasi: $backup"; exit 0; fi
 sleep 2
done
echo "Verifikasi gagal (EA HTTP: $ea)." >&2
exit 1
