#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 1 ]]; then
    printf 'Penggunaan: bash %s USER_SSH@HOST_POSTGRES\n' "$0" >&2
    exit 2
fi

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
private_dir="$root/.env.native-files"
destination="$private_dir/postgres-ca-prod.crt"
mkdir -p -- "$private_dir"

if [[ -e "$destination" || -L "$destination" ]]; then
    printf 'File sudah ada: %s\n' "$destination" >&2
    exit 1
fi

temporary=$(mktemp "$private_dir/.postgres-ca.XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT

# Read the public certificate from the trusted PostgreSQL host over SSH.
ssh -- "$1" 'cat /etc/ssl/certs/ssl-cert-snakeoil.pem' > "$temporary"
openssl x509 -in "$temporary" -noout -checkend 0 >/dev/null
subject=$(openssl x509 -in "$temporary" -noout -subject -nameopt RFC2253)
issuer=$(openssl x509 -in "$temporary" -noout -issuer -nameopt RFC2253)
if [[ "${subject#subject=}" != "${issuer#issuer=}" ]] ||
    ! openssl verify -check_ss_sig -CAfile "$temporary" "$temporary" >/dev/null; then
    printf 'Sertifikat ini tidak lolos verifikasi self-signed. Pakai CA bundle dari pengelola PostgreSQL.\n' >&2
    exit 1
fi

ln -- "$temporary" "$destination"
printf 'Sertifikat publik tersimpan di %s\n' "$destination"
openssl x509 -in "$destination" -noout -subject -issuer -dates
openssl x509 -in "$destination" -noout -text | awk '/Subject Alternative Name/ { print; getline; print }'
