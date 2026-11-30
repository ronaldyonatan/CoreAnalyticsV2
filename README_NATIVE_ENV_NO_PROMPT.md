# CoreAnalyticsV2 — Local No-Prompt & Docker/Production Env-Only

Status: **patch konfigurasi**, bukan perubahan database.

## Isi

File yang diubah:
- `scripts/c1_studio_native_complete_one_pass.py`: membaca env privat secara otomatis dan mengganti prompt saat env sudah dikonfigurasi.
- `scripts/c1_studio_final_native_one_pass.py`: mencegah password admin masuk child Flask/Vite; Vite juga tidak menerima password aplikasi.

File yang ditambahkan:
- `scripts/c1_studio_env.py`: loader env privat dengan validasi owner dan mode 0600.
- `scripts/setup_c1_studio_local_env.py`: setup sekali dengan input password tersembunyi.
- `scripts/test_c1_studio_env.py`: unit test offline loader.
- `docs/migration/NATIVE_ENV_UNIFIED.md`: SOP runtime lokal & Compose/production.
- `docs/migration/examples/native-*.env.example`: contoh pemisahan env Compose, aplikasi, worker.

Tidak menyentuh `docker-compose.native.yml`, Dockerfile, database, secret/vault key,
permissions, jadwal, maupun image yang sudah dibangun.

## Instalasi aman

Dari root `~/CoreAnalyticsV2` dengan ZIP berada di Downloads:

```bash
cd ~/CoreAnalyticsV2
unzip -p "$HOME/Downloads/CoreAnalyticsV2-Native-Env-Unified.zip" INSTALL_NATIVE_ENV_PATCH.sh | bash
```

Installer akan memeriksa SHA-256 dua source existing sebelum menyalin file,
menyimpan salinan `.before_native_env_patch` untuk rollback, lalu menguji sintaks.
Jika ada drift, patch akan ditolak tanpa overwrite.

## Setup hanya satu kali (prompt 2/3 password)

```bash
voice-auth-backend/.venv-local-full/bin/python scripts/setup_c1_studio_local_env.py
```

Admin `postgres` dan application `coreanalytics_app` wajib. Worker password boleh kosong
**hanya bila private worker-key fallback sebelumnya sudah tersedia**.
File `~/CoreAnalyticsV2-private-config/native.local.env` akan dibuat mode 0600
(direktori mode 0700), tidak dimasukkan ke repo.

## Operasional berikutnya (tanpa prompt)

```bash
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_native_complete_one_pass.py --start-local
```

Untuk verifikasi: `--verify --build`. Untuk read-only preflight: `--dry-run`.
Jika credential salah, koneksi gagal; tidak ada prompt dan tidak ada auto-reset password.

## Docker dan production

File `docker-compose.native.yml` dari project yang sudah ada tetap dipakai dengan
`--env-file` dan `CORE_STUDIO_APP_ENV_FILE`/`CORE_STUDIO_WORKER_ENV_FILE` masing-masing.
Baca `docs/migration/NATIVE_ENV_UNIFIED.md` sebelum deploy. Image yang sama bisa direferensikan
melalui env berbeda; key/cert/volume berbeda per lingkungan. PostgreSQL Docker di jaringan
non-loopback wajib mempunyai TLS CA + sertifikat hostname terverifikasi. Status PostgreSQL
lokal terakhir `ssl=off`, sehingga docker-local belum otomatis siap hanya dengan env.

Jangan sertakan `C1_STUDIO_MAIN_ADMIN_PASSWORD` pada env aplikasi/worker Docker.
Jangan commit/unggah file env privat.

## Rollback kode

```bash
cp scripts/c1_studio_native_complete_one_pass.py.before_native_env_patch \
  scripts/c1_studio_native_complete_one_pass.py
cp scripts/c1_studio_final_native_one_pass.py.before_native_env_patch \
  scripts/c1_studio_final_native_one_pass.py
```

File baru dan private local env tidak otomatis dihapus; setelah rollback runner kembali
menggunakan prompt lama. Tidak ada rollback database karena patch tidak memodifikasi DB.

Validasi lokal pembuat patch: kompilasi Python + 4 tes loader PASS. Pengujian dengan
PostgreSQL Mac dan Docker production belum dilakukan.
