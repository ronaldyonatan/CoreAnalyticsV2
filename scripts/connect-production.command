#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
printf '%s\n' 'CoreAnalytics | SSH production' 'Pintasan ini hanya membuka sesi SSH.' \
  'Masukkan sandi hanya setelah SSH menampilkan permintaan password.'
until bash scripts/deploy-production-140.sh --connect; do
  printf '\n%s\n' 'Sesi belum tersambung. Jika muncul “Operation timed out”, periksa jaringan kantor atau VPN.'
  [[ -t 0 ]] || exit 1
  if ! IFS= read -rs -p 'Tekan Enter untuk mencoba lagi atau Q lalu Enter untuk menutup. ' choice; then
    exit 1
  fi
  printf '\n'
  [[ -z "$choice" ]] || exit 1
done
printf '%s\n' 'Sampaikan “tersambung” di Codex. Jangan kirim sandi.'
if [[ -t 0 ]]; then
  IFS= read -rs -p 'Tekan Enter untuk menutup jendela. Sesi SSH tetap aktif sampai batas waktu otomatis. ' _ || true
  printf '\n'
fi
