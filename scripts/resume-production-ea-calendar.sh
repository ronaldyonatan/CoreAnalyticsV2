#!/usr/bin/env bash
# Resume the EA release after both images were pushed to Harbor.
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
ecs=${1:-root@192.167.10.5}
[[ $ecs =~ ^[a-zA-Z0-9_.@-]+$ && $ecs != -* ]]
git merge-base --is-ancestor 95c87f6 HEAD || { echo 'Checkout tidak memuat commit rilis 95c87f6.' >&2; exit 1; }
git diff --quiet 95c87f6 -- voice-auth-backend/app/routes/enterprise_architecture_api.py voice-auth-backend/app/services/ea_calendar_invites.py voice-auth-backend/app/services/ea_invitation_queue.py voice-auth-backend/app/services/ea_invitation_worker.py || { echo 'Kode backend berbeda dari commit rilis; dibatalkan.' >&2; exit 1; }
harbor=172.16.20.178/coreanalytics
registry=container-registry-1-registry.ap-southeast-5.cr.aliyuncs.com/poc-acs/coreanalytics
tag=v1.3.0-ea-95c87f6
backend_digest=sha256:13c24de9353035506ce254fc0f5d416f44fe5cdcc37f17502e6405eed6adcd8b
frontend_digest=sha256:884c81c7a5852fcda9ba2ea4cfd8da4582ccd97c5516c1defc12d5b74456aee6
docker pull --platform linux/amd64 "$harbor/studio-worker@$backend_digest"
docker pull --platform linux/amd64 "$harbor/voice-dashboard@$frontend_digest"
stage=$(mktemp -d /tmp/coreanalytics-calendar-resume.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -rf -- "$stage"' EXIT
ssh -MNf -S "$control" "$ecs"
remote=$(ssh -S "$control" "$ecs" 'umask 077; mktemp -d /tmp/coreanalytics-calendar-release.XXXXXXXX')
[[ $remote =~ ^/tmp/coreanalytics-calendar-release\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$control" scripts/deploy-production-ea-calendar.sh voice-auth-backend/app/routes/enterprise_architecture_api.py voice-auth-backend/app/services/{ea_calendar_invites,ea_invitation_queue,ea_invitation_worker}.py "$ecs:$remote/"
echo 'Memeriksa kembali database dan image backend production...'
ssh -S "$control" "$ecs" "bash '$remote/deploy-production-ea-calendar.sh' --prepare-server '$remote'"
echo 'Memeriksa backend yang sudah dibangun sebelumnya di server...'
ssh -S "$control" "$ecs" "id=\$(docker image inspect coreanalytics-calendar-backend:95c87f6 --format '{{.Id}}'); case \"\$id\" in sha256:9cdf535ca120*) ;; *) echo 'Image backend server berbeda dari yang telah dikirim ke Harbor; dibatalkan.' >&2; exit 1 ;; esac; docker tag coreanalytics-calendar-backend:95c87f6 '$registry/studio-worker:$tag'"
docker tag "$harbor/voice-dashboard@$frontend_digest" "$registry/voice-dashboard:$tag"
echo 'Mentransfer image frontend saja ke server; backend tidak ditransfer ulang...'
docker save "$registry/voice-dashboard:$tag" | gzip -1 | ssh -S "$control" "$ecs" 'set -o pipefail; gunzip | docker load'
echo 'Menerbitkan image ke Aliyun dan memperbarui layanan...'
ssh -S "$control" "$ecs" "bash '$remote/deploy-production-ea-calendar.sh' --deploy-server '$remote'"
