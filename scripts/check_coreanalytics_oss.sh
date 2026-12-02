#!/usr/bin/env bash
set -euo pipefail
umask 077

bucket=${STUDIO_PARQUET_OSS_BUCKET:-coreanalytics}
endpoint=${STUDIO_PARQUET_OSS_ENDPOINT:-https://oss-ap-southeast-5-internal.aliyuncs.com}
prefix=${STUDIO_PARQUET_OSS_PREFIX:-coreanalytics/parquet}
region=${STUDIO_PARQUET_OSS_REGION:-ap-southeast-5}

ossutil=${OSSUTIL:-}
if [[ -z "$ossutil" ]]; then
    ossutil=$(command -v ossutil || find /tmp -maxdepth 3 -type f -executable \
        -path '/tmp/coreanalytics-oss-trial.*/ossutil-*/ossutil' -print -quit)
fi
if [[ ! -x "$ossutil" ]]; then
    echo 'ossutil tidak ditemukan. Isi OSSUTIL dengan path binary trial yang sudah diekstrak.' >&2
    exit 1
fi

trial_dir=$(mktemp -d /tmp/coreanalytics-oss-rw.XXXXXXXX)
trap 'rm -f -- "$trial_dir/ossutil.conf" "$trial_dir/source.txt" "$trial_dir/download.txt"; rmdir -- "$trial_dir"' EXIT

cat > "$trial_dir/ossutil.conf" <<EOF
[default]
mode = Ali-EcsRamRole
region = $region
endpoint = $endpoint
EOF

object="oss://$bucket/${prefix%/}/_trial/$(date -u +%Y%m%dT%H%M%SZ)-${trial_dir##*.}.txt"
printf 'CoreAnalytics OSS read/write trial\n%s\n' "$object" > "$trial_dir/source.txt"

printf 'Objek uji: %s\n' "$object"
"$ossutil" cp "$trial_dir/source.txt" "$object" -c "$trial_dir/ossutil.conf"
"$ossutil" cp "$object" "$trial_dir/download.txt" -c "$trial_dir/ossutil.conf"
cmp "$trial_dir/source.txt" "$trial_dir/download.txt"
printf 'Upload dan unduh berhasil. Isi file identik.\n'
