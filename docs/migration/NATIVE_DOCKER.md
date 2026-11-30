# Data Studio native dalam Docker

`docker-compose.native.yml` mendefinisikan frontend, backend, worker Spark, scheduler, dan pembaca Parquet. Gunakan file Compose yang sama untuk build lokal dan deployment dari registry. Berikan konfigurasi masing-masing lingkungan melalui `--env-file` dan simpan kredensial di file privat di luar repo.

Compose mengharapkan PostgreSQL yang sudah dipersiapkan untuk Data Studio dengan database `coreanalytics`, role aplikasi dan worker, serta schema dan grants native. Nama host database harus sesuai sertifikat TLS. Koneksi antar-container mewajibkan verifikasi sertifikat dan nama host.

| File | Nilai yang diisi |
|---|---|
| Env Compose | `CORE_STUDIO_APP_ENV_FILE`, `CORE_STUDIO_WORKER_ENV_FILE`, `CORE_STUDIO_PG_CA_FILE`, `CORE_STUDIO_PREVIEW_KEY_FILE`, `CORE_STUDIO_VAULT_KEY_FILE`, `STUDIO_PARQUET_HOST_PATH`, `STUDIO_PARQUET_READER_SECRET_FILE`, dan tag image bila memakai registry |
| Env aplikasi | `CORE_IDENTITY_PG_HOST`, `CORE_IDENTITY_PG_PORT`, `CORE_IDENTITY_PG_DATABASE=coreanalytics`, `CORE_IDENTITY_PG_USER=coreanalytics_app`, `CORE_IDENTITY_PG_PASSWORD`, konfigurasi BEAM untuk jalur legacy, serta allowlist Sources |
| Env worker | `C1_PIPELINE_WORKER_HOST`, `C1_PIPELINE_WORKER_PORT`, `C1_PIPELINE_WORKER_PASSWORD`, `C1_PIPELINE_ALLOWED_IPS`, dan pengaturan jaringan dan TLS sumber yang diperlukan oleh Spark |

Gunakan signing key dan vault key yang sesuai dengan database tujuan. Direktori Parquet harus sudah ada. Worker membukanya untuk baca/tulis dan reader memasangnya hanya baca. Atur `CORE_STUDIO_UID` dan `CORE_STUDIO_GID` agar keduanya bisa membuka hasil Parquet yang sama. Identitas worker juga harus bisa membaca vault key. Nilai default keduanya adalah 185. Pastikan PostgreSQL, sumber data, dan registry dapat dijangkau dari jaringan deployment.

Untuk memeriksa konfigurasi layanan, gunakan `docker compose --env-file /path/studio.env -f docker-compose.native.yml config --services`. Untuk build lokal, tambahkan `-f docker-compose.native-build.yml --profile build` dan jalankan `build studio-worker voice-dashboard parquet-reader`. Backend, worker dan scheduler memakai image runtime yang sama, dengan command dan kredensial sesuai perannya. Frontend yang dihasilkan memakai provider PostgreSQL. Deployment dari registry memakai tag image dari env dan `up -d --no-build` setelah pengujian stack selesai.

Uji terisolasi memverifikasi TLS PostgreSQL antar-container, penolakan nama host sertifikat yang salah, preview Spark, serta pembacaan hasil Spark melalui Parquet Reader dengan UID/GID yang sama. PostgreSQL MAIN lokal melaporkan `ssl=off`. Pengujian kelima layanan terhadap MAIN menunggu endpoint PostgreSQL dengan TLS terverifikasi.
