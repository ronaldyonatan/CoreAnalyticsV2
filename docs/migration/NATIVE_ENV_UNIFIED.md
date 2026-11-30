# CoreAnalyticsV2 Native: satu source, satu image, konfigurasi per lingkungan

Panduan ini khusus untuk repo CoreAnalyticsV2 setelah Data Studio memakai PostgreSQL Native.
Tidak perlu mengganti kode maupun `docker-compose.native.yml` antara Docker lokal dan production.
**Gunakan env dan material secret yang berbeda untuk setiap lingkungan**, dengan batasan TLS di bawah.

## 1. Mac native, tanpa prompt password setelah setup satu kali

Gunakan private file di luar repo: `~/CoreAnalyticsV2-private-config/native.local.env`.

```bash
cd ~/CoreAnalyticsV2
voice-auth-backend/.venv-local-full/bin/python scripts/setup_c1_studio_local_env.py
```

Setup menanyakan password role `postgres` (admin/read-only preflight), `coreanalytics_app`, dan
opsional worker `coreanalytics_pipeline_worker` **sekali saja**. File tersimpan dengan izin 0600,
direktori 0700. Jika password worker sudah disimpan sebelumnya di private key milik runner,
isi worker bisa dilewati dengan Enter; runner tetap menggunakan fallback key tersebut.

Rutin setelah setup:

```bash
cd ~/CoreAnalyticsV2
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_native_complete_one_pass.py --start-local
```

`--verify`, `--dry-run`, `--build` tetap tersedia; env dibaca otomatis sebelum aksi. Untuk
memakai lokasi file lain, ekspor `CORE_STUDIO_ENV_FILE=/absolute/path/to/native.local.env`.
Jika file env privat dipilih dan password yang dibutuhkan tidak ada, runner **gagal tertutup**
dengan kode `LOCAL_PRIVATE_ENV_MISSING_...`, bukan meminta password lagi.

Password file dilindungi izin filesystem, **namun tetap berupa plaintext pada disk**.
Jangan pernah taruh di repo, commit, unggah, masuk ZIP handoff, atau Docker image.
Untuk mengganti password gunakan editor lokal dan `chmod 600` (atau hapus lalu jalankan setup lagi).
Jika password koneksi PostgreSQL diganti, ubah juga file env yang sesuai.

## 2. Docker lokal dan Docker production — Compose dan image yang sama

Compose sudah memakai tiga tingkat env:

- **Compose env** (`--env-file`): lokasi file env aplikasi, worker, path secret, volume, image tags, bind/port/platform.
- **App env** (`CORE_STUDIO_APP_ENV_FILE`): `CORE_IDENTITY_PG_PASSWORD`, host/port/db/user,
  endpoint legacy BEAM yang memang masih dipakai dashboard lama, dan konfigurasi layanan aplikasi.
- **Worker env** (`CORE_STUDIO_WORKER_ENV_FILE`): `C1_PIPELINE_WORKER_PASSWORD`, host/port worker,
  allowlist koneksi sumber, dan pengaturan job.

Gunakan contoh konfigurasi tanpa secret dalam direktori `docs/migration/examples/`.
Saat memasang, salin file contoh ke direktori privat di **luar repository** dan isi nilainya
untuk masing-masing lingkungan. Simpan file secret mode 0600; direktori mode 0700.
App dan worker **jangan** berbagi satu file env apabila ingin mempertahankan isolasi role.

Pemeriksaan:

```bash
docker compose --env-file /private/docker-local/compose.env -f docker-compose.native.yml config --services
```

Build lokal menggunakan overlay Compose yang sama:

```bash
docker compose --env-file /private/docker-local/compose.env \
  -f docker-compose.native.yml -f docker-compose.native-build.yml \
  --profile build build studio-worker voice-dashboard parquet-reader
```

Setelah image yang sama sudah diuji dan dipublikasikan ke registry, deployment production:

```bash
docker compose --env-file /private/production/compose.env \
  -f docker-compose.native.yml up -d --no-build
```

**Tidak perlu recompilation untuk mengganti database host, password, endpoint, volume, port, image reference:**
semuanya disuplai saat container dijalankan. Namun `VITE_` variabel yang benar-benar ter-embed
pada build frontend adalah build-time; jangan pakai nilai yang berbeda per lingkungan untuk variabel
tersebut kecuali desain frontend runtime-config ditambahkan. `STUDIO_PROVIDER=postgres` pada build
overlay sudah sama untuk kedua lingkungan.

### Batasan penting: TLS PostgreSQL pada Docker

Kode aplikasi dan worker memerlukan SSL `verify-full` untuk host PostgreSQL non-loopback.
PostgreSQL lokal sebelumnya terlapor `ssl=off`. Karenanya **Docker lokal tidak bisa
langsung disamakan dengan deployment production hanya menggunakan env** sampai instance
PostgreSQL lokal menyediakan endpoint TLS yang valid, dengan CA dan hostname sertifikat yang cocok.
Jangan menyiasati masalah ini dengan `trustServerCertificate`, `sslmode=disable` untuk remote,
atau menurunkan validasi TLS. Konfigurasi PostgreSQL TLS adalah persiapan infrastruktur satu kali;
source dan Compose Data Studio tetap sama.

### Privilege dan signing key

- `C1_STUDIO_MAIN_ADMIN_PASSWORD` hanya untuk **CLI lokal**. Jangan berikan ke app/worker,
  Compose env, image, registry, atau production runtime.
- `CORE_IDENTITY_PG_PASSWORD` hanya untuk proses aplikasi.
- `C1_PIPELINE_WORKER_PASSWORD` hanya untuk proses worker dan scheduler.
- `CORE_STUDIO_PREVIEW_KEY_FILE`, `CORE_STUDIO_VAULT_KEY_FILE`, PostgreSQL CA, dan reader token
  adalah file privat per environment yang di-mount, bukan di-COPY ke image.
- Kunci signing/vault yang dipakai harus sesuai database tujuan. Jangan mengganti key database
  existing tanpa prosedur rotasi tersendiri.
- Setelah mengganti env untuk proses yang sedang berjalan, restart proses/container agar env baru dipakai.

## 3. Status patch

Patch ini hanya mengubah loader env CLI lokal, sanitasi admin password saat spawn child, dan
menambahkan setup/documentation. **Tidak ada migration SQL, perubahan Compose, perubahan image, perubahan schema,
perubahan jadwal, atau perubahan credential PostgreSQL yang sedang tersimpan.**
