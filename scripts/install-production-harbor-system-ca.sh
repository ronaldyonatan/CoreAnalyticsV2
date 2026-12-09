#!/usr/bin/env bash
# Trust the already installed Harbor certificate at the Ubuntu system level.
set -euo pipefail
ecs=${1:-root@192.167.10.5}
[[ $ecs =~ ^[a-zA-Z0-9_.@-]+$ && $ecs != -* ]]
ssh "$ecs" 'bash -s' <<'REMOTE'
set -euo pipefail
source_cert=/etc/docker/certs.d/172.16.20.178/ca.crt
system_cert=/usr/local/share/ca-certificates/coreanalytics-harbor-172-16-20-178.crt
expected=447AACFC7D15E2395F6A7F093A3CEBAA88B032E8053CE82E8F122F4064F80B1A
[[ -r "$source_cert" ]] || { echo 'Sertifikat Harbor Docker tidak ditemukan.' >&2; exit 1; }
command -v update-ca-certificates >/dev/null || { echo 'Perintah update-ca-certificates tidak tersedia.' >&2; exit 1; }
actual=$(openssl x509 -in "$source_cert" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':\r\n')
[[ "$actual" == "$expected" ]] || { echo 'Fingerprint sertifikat berbeda; tidak dipasang.' >&2; exit 1; }
status=$(curl --cacert "$source_cert" -sS --connect-timeout 10 -o /dev/null -w '%{http_code}' https://172.16.20.178/v2/)
[[ "$status" == 200 || "$status" == 401 ]] || { echo "Verifikasi Harbor gagal: HTTP $status" >&2; exit 1; }
if [[ -e "$system_cert" ]] && ! cmp -s "$source_cert" "$system_cert"; then
  echo 'File sertifikat sistem sudah ada dan berbeda; tidak ditimpa.' >&2
  exit 1
fi
if [[ ! -e "$system_cert" ]]; then
  install -m 0644 "$source_cert" "$system_cert"
fi
update-ca-certificates
status=$(curl -sS --connect-timeout 10 -o /dev/null -w '%{http_code}' https://172.16.20.178/v2/)
[[ "$status" == 200 || "$status" == 401 ]] || { echo "Verifikasi sistem gagal: HTTP $status" >&2; exit 1; }
echo "Trust sistem Harbor berhasil (HTTP $status). Docker tidak di-restart."
REMOTE
