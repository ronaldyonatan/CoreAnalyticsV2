#!/usr/bin/env bash
# Read-only inventory for planning the 1.3.1 release. Run from the Mac terminal.
set -euo pipefail

target=${1:-root@192.167.10.5}
if [[ ! "$target" =~ ^[a-zA-Z0-9_.@-]+$ || "$target" == -* ]]; then
    echo 'Alamat SSH tidak valid.' >&2
    exit 2
fi

echo 'Pemeriksaan hanya membaca konfigurasi dan status production; tidak melakukan deployment.'
echo 'SSH dapat meminta autentikasi di terminal Anda.'
ssh -o ConnectTimeout=15 "$target" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /root/project/coreanalytics
if [[ $(cat .env.native-mode) != STUDIO_COMPOSE_TARGET=2 ]]; then
    echo 'Dihentikan: target compose bukan production.' >&2
    exit 1
fi
compose() { bash scripts/compose-native.sh "$@"; }
echo 'Target compose: production'
echo 'Layanan dan image yang sedang berjalan:'
for service in voice-auth voice-dashboard studio-worker studio-scheduler parquet-reader historical-validation-worker; do
    container=$(compose ps -q "$service" 2>/dev/null || true)
    if [[ -n "$container" ]]; then
        image=$(docker inspect --format '{{.Config.Image}}' "$container")
        state=$(docker inspect --format '{{.State.Status}}' "$container")
        printf '  %s: %s (%s)\n' "$service" "$image" "$state"
    fi
done
echo 'Mode penyimpanan Parquet:'
awk -F= '$1 == "STUDIO_PARQUET_STORAGE" { print "  " $2; found=1 } END { if (!found) print "  tidak tercantum di profil" }' studio-compose-prod.env
auth=$(compose ps -q voice-auth)
if [[ -n "$auth" ]]; then
    echo 'Pemeriksaan objek database (tanpa membaca isi data):'
    docker exec "$auth" python -c '
try:
    from app.services.identity_pg_connection import identity_connect
    c = identity_connect()
    for name in ("ca_ea.workspace", "ca_studio.historical_validation_policy", "ca_studio.historical_validation_event", "ca_studio.historical_row_review"):
        row = c.execute("SELECT pg_catalog.to_regclass(%s) IS NOT NULL", (name,)).fetchone()
        print("  {}: {}".format(name, "ada" if row[0] else "belum ada"))
    c.close()
except Exception as exc:
    print("  Tidak dapat memeriksa objek database: " + type(exc).__name__)
' || echo '  Pemeriksaan database tidak tersedia.'
fi
echo 'Pemeriksaan selesai; tidak ada perubahan pada server.'
REMOTE
