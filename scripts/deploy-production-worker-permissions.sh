#!/usr/bin/env bash
set -euo pipefail
umask 077

ecs=${1:-root@192.167.10.5}
[[ "$ecs" =~ ^[a-zA-Z0-9_.@-]+$ && "$ecs" != -* ]]
tag=v1.3.0-workerfix
harbor="172.16.20.178/coreanalytics/studio-worker:$tag"
registry="container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics/studio-worker:$tag"
stage=$(mktemp -d /tmp/coreanalytics-worker-fix.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -r -- "$stage"' EXIT

ssh -MNf -S "$control" "$ecs"
# Start from the image actually used by the production worker.
ssh -S "$control" "$ecs" 'cd /root/project/coreanalytics && id=$(bash scripts/compose-native.sh ps -q studio-worker) && test -n "$id" && image=$(docker inspect --format "{{.Image}}" "$id") && docker tag "$image" coreanalytics-worker-permission-base:local && docker save coreanalytics-worker-permission-base:local' | docker load
cat > "$stage/Dockerfile" <<'DOCKERFILE'
FROM coreanalytics-worker-permission-base:local
USER root
RUN chmod -R a+rX /opt/studio-worker
DOCKERFILE
docker build --platform linux/amd64 --network none --pull=false -t coreanalytics-worker-permission-fix:local "$stage"
docker run --rm --platform linux/amd64 --user 185:185 --entrypoint sh coreanalytics-worker-permission-fix:local -c 'test -r /opt/studio-worker/app/batch_sources.py && test -x /opt/studio-worker/app && printf "{}\n" | PYTHONPATH=/opt/studio-worker /usr/local/bin/python /opt/studio-worker/run_batch.py' > "$stage/driver-result" || true
if ! grep -Eq '"code"[[:space:]]*:[[:space:]]*"BATCH_INVALID_(REQUEST|PLAN)"' "$stage/driver-result"; then
  echo 'Driver worker belum lolos pemeriksaan startup.' >&2
  cat "$stage/driver-result" >&2
  exit 1
fi
docker tag coreanalytics-worker-permission-fix:local "$harbor"
docker push "$harbor"
docker pull --platform linux/amd64 "$harbor"
docker tag "$harbor" "$registry"
docker save "$registry" | ssh -S "$control" "$ecs" 'docker load'
ssh -S "$control" "$ecs" "docker push '$registry' && docker pull --platform linux/amd64 '$registry'"

ssh -S "$control" "$ecs" 'bash -s' -- "$registry" <<'REMOTE'
set -euo pipefail
cd /root/project/coreanalytics
image=$1
profile=studio-compose-prod.env
grep -q '^CORE_VOICE_AUTH_RUNTIME_IMAGE=' "$profile" || { echo 'Image backend belum dipisahkan dari worker; berhenti.' >&2; exit 1; }
grep -q '^CORE_STUDIO_WORKER_IMAGE=' "$profile"
backup=$(mktemp /tmp/coreanalytics-worker-profile.XXXXXXXX)
cp -p "$profile" "$backup"
rollback() {
  status=$?
  if [ "$status" -ne 0 ]; then
    cp -p "$backup" "$profile"
    bash scripts/compose-native.sh up -d --no-deps --no-build --pull never --force-recreate studio-worker studio-scheduler || true
    echo "Konfigurasi worker dipulihkan dari $backup" >&2
  fi
}
trap rollback EXIT
python3 - "$profile" "$image" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
lines = path.read_text().splitlines()
path.write_text('\n'.join('CORE_STUDIO_WORKER_IMAGE=' + sys.argv[2] if line.startswith('CORE_STUDIO_WORKER_IMAGE=') else line for line in lines) + '\n')
PY
bash scripts/compose-native.sh config --quiet
bash scripts/compose-native.sh up -d --no-deps --no-build --pull never --force-recreate studio-worker studio-scheduler
bash scripts/compose-native.sh exec -T -u 185:185 studio-worker python -c 'from pathlib import Path; Path("/opt/studio-worker/app/batch_sources.py").read_bytes(); print("Worker dapat membaca batch_sources.py")'
bash scripts/compose-native.sh ps studio-worker studio-scheduler
echo "Backup konfigurasi: $backup"
REMOTE
