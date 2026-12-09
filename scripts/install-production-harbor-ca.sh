#!/usr/bin/env bash
# Install the already trusted Mac Harbor certificate on the production Docker host.
set -euo pipefail
umask 077
ecs=${1:-root@192.167.10.5}
ca=${CORE_HARBOR_CA_FILE:-$HOME/.docker/certs.d/172.16.20.178/ca.crt}
[[ $ecs =~ ^[a-zA-Z0-9_.@-]+$ && $ecs != -* ]]
[[ -r $ca ]] || { echo 'Sertifikat Harbor Docker di Mac tidak ditemukan.' >&2; exit 1; }
status=$(curl --cacert "$ca" --silent --show-error --connect-timeout 10 -o /dev/null -w '%{http_code}' https://172.16.20.178/v2/)
[[ $status == 200 || $status == 401 ]] || { echo "Harbor tidak dapat diverifikasi (HTTP $status)." >&2; exit 1; }
echo 'Sertifikat Mac berhasil memvalidasi Harbor.'
stage=$(mktemp -d /tmp/coreanalytics-harbor-ca.XXXXXXXX)
control="$stage/ssh"
trap 'ssh -S "$control" -O exit "$ecs" >/dev/null 2>&1 || true; rm -rf -- "$stage"' EXIT
ssh -MNf -S "$control" "$ecs"
remote=$(ssh -S "$control" "$ecs" 'umask 077; mktemp -d /tmp/coreanalytics-harbor-ca.XXXXXXXX')
[[ $remote =~ ^/tmp/coreanalytics-harbor-ca\.[A-Za-z0-9]+$ ]]
scp -o "ControlPath=$control" "$ca" "$ecs:$remote/ca.crt"
ssh -S "$control" "$ecs" "set -eu; target=/etc/docker/certs.d/172.16.20.178; if [ -e \"\$target/ca.crt\" ] && ! cmp -s '$remote/ca.crt' \"\$target/ca.crt\"; then echo 'Sertifikat Harbor di server berbeda; tidak ditimpa.' >&2; exit 1; fi; install -d -m 0755 \"\$target\"; install -m 0644 '$remote/ca.crt' \"\$target/ca.crt\"; rm -rf '$remote'; echo 'Sertifikat Harbor terpasang di Docker server.'"
