# Data Studio native dalam Docker

`docker-compose.native.yml` mendefinisikan frontend, backend, worker Spark, scheduler, dan pembaca Parquet. Gunakan file Compose yang sama untuk build lokal dan deployment dari registry. Berikan konfigurasi masing-masing lingkungan melalui `--env-file` dan simpan kredensial di file privat di luar repo.

Compose mengharapkan PostgreSQL yang sudah dipersiapkan untuk Data Studio dengan database `coreanalytics`, role aplikasi dan worker, serta schema dan grants native. Nama host database harus sesuai sertifikat TLS. Koneksi antar-container mewajibkan verifikasi sertifikat dan nama host.

| File | Nilai yang diisi |
|---|---|
| Env Compose | `CORE_STUDIO_APP_ENV_FILE`, `CORE_STUDIO_WORKER_ENV_FILE`, `CORE_STUDIO_PG_CA_FILE`, `CORE_STUDIO_PREVIEW_KEY_FILE`, `CORE_STUDIO_VAULT_KEY_FILE`, `STUDIO_PARQUET_HOST_PATH`, `STUDIO_PARQUET_READER_SECRET_FILE`, dan tag image bila memakai registry |
| Env aplikasi | `CORE_IDENTITY_PG_HOST`, `CORE_IDENTITY_PG_PORT`, `CORE_IDENTITY_PG_DATABASE=coreanalytics`, `CORE_IDENTITY_PG_USER=coreanalytics_app`, `CORE_IDENTITY_PG_PASSWORD`, konfigurasi BEAM untuk jalur legacy, serta allowlist Sources |
| Env worker | `C1_PIPELINE_WORKER_HOST`, `C1_PIPELINE_WORKER_PORT`, `C1_PIPELINE_WORKER_PASSWORD`, `C1_PIPELINE_ALLOWED_IPS`, dan pengaturan jaringan dan TLS sumber yang diperlukan oleh Spark |

Gunakan signing key dan vault key yang sesuai dengan database tujuan. Direktori Parquet harus sudah ada. Worker membukanya untuk baca/tulis dan reader memasangnya hanya baca. Atur `CORE_STUDIO_UID` dan `CORE_STUDIO_GID` agar keduanya bisa membuka hasil Parquet yang sama. Identitas worker juga harus bisa membaca vault key. Nilai default keduanya adalah 185. Pastikan PostgreSQL, sumber data, dan registry dapat dijangkau dari jaringan deployment.

### Penyimpanan Parquet

Gunakan `STUDIO_PARQUET_STORAGE=local` di Mac. Untuk ECS, isi konfigurasi bucket sekali di file env Compose, lalu pilih `oss`.

```dotenv
STUDIO_PARQUET_STORAGE=oss
STUDIO_PARQUET_OSS_BUCKET=coreanalytics
STUDIO_PARQUET_OSS_ENDPOINT=https://oss-ap-southeast-5-internal.aliyuncs.com
STUDIO_PARQUET_OSS_PREFIX=coreanalytics/parquet
STUDIO_PARQUET_HOST_PATH=/data/coreanalytics/parquet-work
```

Mode OSS membutuhkan image Studio Worker dan Parquet Reader yang dibangun dengan dukungan OSS. RAM role instance diakses melalui IMDSv2 dan memerlukan `oss:GetObject` serta `oss:PutObject` pada prefix tersebut. Tidak perlu memasang bucket sebagai filesystem atau menyimpan AccessKey dalam env.

Gunakan bucket tanpa versioning untuk publikasi ini. OSS mengabaikan proteksi overwrite yang dipakai untuk manifest jika versioning diaktifkan atau ditangguhkan. Setiap part Parquet juga harus memenuhi batas ukuran API `PutObject` (5 GB).

Pada mode OSS, path host menyediakan ruang kerja Spark, status progres, dan receipt untuk tujuan eksternal. Beri UID/GID worker akses tulis. Parquet Reader mengunduh bagian dari satu output ke direktori sementara per permintaan, lalu membersihkannya. Sediakan ruang sementara yang cukup untuk ukuran job dan query. Worker menerbitkan manifest setelah semua bagian terunggah, dan tetap mencatat referensi relatif yang sama di PostgreSQL. Jika upload berhenti sebelum manifest terbit, bagian dari upaya itu dapat tertinggal di OSS. Penghapusan output lewat UI tersedia pada mode lokal.

Mode OSS membaca manifest yang diterbitkan oleh worker OSS. Untuk menggunakan hasil pipeline lokal yang sudah tercatat di PostgreSQL pada stack OSS, jalankan kembali pipeline ke OSS. Mengubah mode tidak otomatis memindahkan hasil yang sudah ada.

Untuk memeriksa konfigurasi layanan, gunakan `docker compose --env-file /path/studio.env -f docker-compose.native.yml config --services`. Untuk build lokal, tambahkan `-f docker-compose.native-build.yml --profile build` dan jalankan `build studio-worker voice-dashboard parquet-reader`. Backend, worker dan scheduler memakai image runtime yang sama, dengan command dan kredensial sesuai perannya. Frontend yang dihasilkan memakai provider PostgreSQL. Deployment dari registry memakai tag image dari env dan `up -d --no-build` setelah pengujian stack selesai.

Uji terisolasi memverifikasi TLS PostgreSQL antar-container, penolakan nama host sertifikat yang salah, preview Spark, serta pembacaan hasil Spark melalui Parquet Reader dengan UID/GID yang sama. PostgreSQL MAIN lokal melaporkan `ssl=off`. Pengujian kelima layanan terhadap MAIN menunggu endpoint PostgreSQL dengan TLS terverifikasi.
