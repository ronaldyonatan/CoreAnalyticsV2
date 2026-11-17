# Menjalankan CoreAnalyticsV2 setelah restart

## Status eksekusi dari UI

Di daftar pipeline/dataset, status tetap memakai ruang ikon jam kanan: ketika
Run now ditekan, ikon berubah menjadi jam pasir bergerak selama pengiriman,
antrean atau RUNNING, lalu kembali menjadi jam setelah proses berakhir. Badge
status dan banner pemantauan tambahan di daftar dihapus agar layout tetap ringkas.
Kegagalan pembaruan status tersedia pada tooltip/menu ikon. Detail pipeline,
editor DataFlow, detail dataset dan Run now pada History menampilkan status job
otomatis sekitar setiap 4 detik.
Menunggu worker berarti job sudah diterima tetapi belum mulai; Sedang berjalan
mengikuti status RUNNING dari backend. Selesai/Gagal/Dibatalkan diperbarui dari
hasil job, dengan durasi, Run ID singkat dan kode error bila tersedia. Tombol Run
dinonaktifkan selama job terkait diketahui aktif, tetapi detail/jadwal tetap bisa
dibuka. Jika pengecekan gagal, UI menandai status belum terbarui dan menyediakan
Coba lagi; kegagalan pengecekan tidak dianggap sukses. Pemantauan dibagi antar
view, berhenti saat tidak digunakan/tab tersembunyi, dan dilanjutkan saat kembali.
Perubahan ini cukup dimuat dengan refresh frontend, tanpa migrasi SQL tambahan.

Jalankan setiap blok terminal di tab terpisah. Gunakan konfigurasi dan secret existing; tidak perlu membuat ulang virtual environment, token, kunci Fernet, atau database. Tidak ada perintah instalasi SQL di panduan ini.

## Terminal 1 — backend lokal, termasuk SQL Query DEV

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/start_dataset_query_probe_dev.sh
```

Backend: `http://127.0.0.1:5001`. Launcher ini mengaktifkan fasilitas SQL Script DEV untuk koneksi yang sudah ditentukan script; eksekusi query menggunakan privilege koneksi tersebut. Untuk backend tanpa fasilitas SQL Script DEV, gunakan **sebagai pengganti**, bukan bersamaan:

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash voice-auth-backend/start_coreanalytics_dev_fixed.sh
```

## Terminal 2 — frontend

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2/voice-dashboard
npm run dev -- --host localhost --port 5173 --strictPort
```

Buka `http://localhost:5173` agar cocok dengan origin default backend. Jika port dipakai, periksa proses existing; jangan menjalankan frontend kedua pada port acak.

## Terminal 3 — Parquet reader lokal

Konfigurasi backend existing menunjuk `http://127.0.0.1:8090`, storage `/Users/ronaldyonatan/CoreAnalyticsData/parquet`, dan file token existing `/Users/ronaldyonatan/.coreanalytics-reader-token`.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
export STUDIO_BATCH_STORAGE_ROOT="$HOME/CoreAnalyticsData/parquet"
export STUDIO_PARQUET_READER_TOKEN_FILE="$HOME/.coreanalytics-reader-token"
data-studio-worker/.venv/bin/python -u data-studio-worker/reader/dev_server.py
```

Reader memakai token existing tanpa mencetak nilainya, dan hanya listen pada loopback.

## Terminal tambahan — dispatcher ETL lokal

Memproses antrean pipeline existing dan menjalankan Spark lokal sebagai proses anak. Tidak memerlukan Spark master/worker Docker atau gateway terpisah.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash start_dispatcher_local.sh
```

Status normal saat tersambung: `PIPELINE_QUEUE_CONNECTED`. Biarkan terminal ini terbuka.

## Terminal 4 — worker ingest STORED (opsional)

Worker memakai config privat existing di `~/.config/coreanalyticsv2/stored-worker.env`, atau path `STUDIO_WORKER_CONFIG_FILE`. `check` memeriksa konfigurasi lokal tanpa mengambil job.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/stored_dataset_worker.sh check
```

Untuk melanjutkan pemrosesan antrean ingest:

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/stored_dataset_worker.sh serve
```

Untuk ingest SQL Script DEV, feature flag worker juga harus sesuai dengan backend. Bila sebelumnya menggunakan mode ini, gunakan blok ini sebagai pengganti blok `serve` di atas:

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
STUDIO_SQL_SCRIPT_DATASET_DEV_ENABLED=true \
STUDIO_POSTGRESQL_SCRIPT_DATASET_DEV_ENABLED=true \
STUDIO_POSTGRESQL_SCRIPT_DEV_CONNECTION_ID=301318dd-5547-49a4-b02e-7345f761d969 \
bash scripts/stored_dataset_worker.sh serve
```

## Terminal 5 — scheduler (opsional)

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/studio_scheduler.sh check
```

Untuk melanjutkan jadwal aktif:

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/studio_scheduler.sh serve
```

Scheduler dapat memasukkan job dari jadwal existing; worker diperlukan untuk menjalankannya.

## Jumlah terminal lokal

Setup lengkap memakai **6 tab**: backend, frontend, Parquet reader, dispatcher ETL, worker STORED, dan scheduler. Worker STORED dan scheduler diperlukan jika menggunakan ingest/jadwal; Spark driver dijalankan oleh worker/dispatcher sehingga tidak perlu tab Spark cluster terpisah.

Cek port tanpa menghentikan proses:

```bash
lsof -nP -iTCP:5001 -iTCP:5173 -iTCP:8090 -sTCP:LISTEN
```

## Row access: tahap draft

Di Data Studio → Datasets → pilih dataset DIRECT/STORED → **Buka dataset → Data Access / PDP**. Halaman dataset memiliki tab **Overview**, **Data**, dan **Data Access / PDP**; katalog hanya menyediakan tombol **Buka dataset** dan **Schedule**. Editor menerima kolom teks dan aturan USER/GROUP dengan UUID; satu nilai per baris. Nilai mempertahankan kapitalisasi dan spasi. UUID memakai ID metadata user/group existing. Output ETL tidak mempunyai editor policy dataset tersendiri.

Editor menyediakan pilihan kolom teks dari schema dataset. Klik **Tambah policy**,
gunakan satu pencarian nama user/group, lalu klik ikon tambah pada daftar
beravatar seperti Sharing. Penerima terpilih muncul di bagian atas; klik tanda
centang untuk melepas pilihan. Centang nilai dari data pada kolom tersebut.
Direktori mengikuti pemeriksaan owner
seperti pada Sharing; UUID disimpan internal tanpa perlu diketik.
Tombol **Kelola group** membuka Group Management existing untuk membuat/mengubah
group. **Kelola anggota user/group** membuka User Management; pilih user lalu
atur Groups. Pintasan hanya muncul jika akun mempunyai akses menu terkait dan
meminta konfirmasi jika ada draft belum disimpan. Keanggotaan group tersebut
juga dapat memengaruhi izin menu existing; group Data Access bukan grup terpisah.
Untuk DIRECT, pencarian dan pemuatan berikutnya menggunakan API filter values.
Untuk STORED, nilai berasal dari halaman preview yang dimuat; pencarian hanya
mencakup halaman tersebut dan tombol berikutnya menjelajah halaman selanjutnya.
Nilai NULL, kosong, terlalu panjang atau mengandung baris baru belum didukung.
Preview yang terpotong tidak dipakai sebagai sumber pilihan nilai STORED.

Editor memerlukan metadata draft melalui BEAM dan flag `STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED=true`. Jika belum terpasang, editor dapat dicoba sebagai pratinjau lokal, tetapi tombol Simpan draft dinonaktifkan; menutup halaman membuang perubahan setelah konfirmasi. Jangan mengaktifkan flag enforcement `STUDIO_DATASET_ROW_ACCESS_ENABLED` atau menjalankan draft installer hanya untuk memulihkan terminal. Aktivasi perlu integrasi database dan pengujian akses lintas user terlebih dahulu. Menyimpan draft selalu mengirim `Enabled=0` dan tidak mengubah pembatasan data aktif.

Test lokal tanpa mengaktifkan layanan/SQL:

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=voice-auth-backend .venv/bin/python -B \
  -m unittest discover -s voice-auth-backend/tests -p 'test_studio_row_access*.py'
node --experimental-strip-types --test voice-dashboard/scripts/test-row-access-draft.mjs
```

Tes Parquet menggunakan environment worker existing yang memiliki `pyarrow` dan
DuckDB. Jalankan dari root repository; tes memakai data sementara:

```bash
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=data-studio-worker/reader data-studio-worker/.venv/bin/python -B \
  -m unittest discover -s data-studio-worker/reader/tests -p 'test_reader.py'
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=data-studio-worker/reader data-studio-worker/.venv/bin/python -B \
  -m unittest discover -s data-studio-worker/reader/tests -p 'test_row_access_aggregate.py'
```

Hentikan proses foreground memakai `Ctrl+C` pada tab yang sesuai. Jangan menjalankan `docker compose down -v`, menghapus storage Parquet, atau membuat ulang secret untuk mengatasi restart.
