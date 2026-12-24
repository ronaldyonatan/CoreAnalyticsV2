# CoreAnalytics 1.4.0 · Rilis native PostgreSQL dan OSS

Paket ini memperbarui instalasi native 1.3.4 yang sudah menjalankan Menu Access, Executive Briefing dan Forensics OSS. Skrip memeriksa tag dan digest image awal. Jika baseline berbeda, hentikan proses dan periksa hasil `--status`.

Pada instalasi Menu Access, `ea-invitation-worker` dapat masih menjalankan `v1.3.4-windows-37f0adcd9d3e`. Skrip memverifikasi digest versi ini khusus untuk worker tersebut dan mencatat image per layanan agar rollback mengembalikan versi yang sebelumnya berjalan.

Sebelum ekspor, periksa `df -h "$HOME"` dan `docker --context desktop-linux system df`. Skrip mengirim satu image per giliran dan memerlukan ruang kosong Mac setidaknya sebesar image yang akan diekspor ditambah 3 GiB. Server memeriksa arsip setelah transfer berhasil dan menghapus arsip sementara setelah proses load. Jika ekspor terhenti, periksa ruang Mac serta Docker Desktop, lalu ulangi `--preflight`. Image yang sudah ada di cache server tetap diperiksa sebelum migrasi.

## Cakupan

- Dashboard dan riwayat versi tersedia dalam bahasa Indonesia dan Inggris. Buka nomor versi di Login atau Lobby.
- Migrasi 126–132 mencakup presentasi, kesehatan dataset, analisis tersimpan, berbagi koneksi, transfer kepemilikan, lineage dan notifikasi. Pembacaan Data Health dan Analyze menggunakan reader privat serta ruang sementara untuk mengunduh bagian Parquet dari OSS. Sediakan kapasitas disk sesuai dataset terbesar dan pantau durasi serta biaya transfer.
- Dua worker baru memakai maksimal satu koneksi PostgreSQL per proses. Anggaran satu instans tiap layanan menjadi 24 koneksi, termasuk 13 untuk role worker. Periksa kapasitas server dan koneksi aplikasi lain sebelum menambah replika.
- Konfigurasi bot dan langganan Telegram lokal tidak disalin. Konfigurasikan bot di Groups & Access dan verifikasi penerima di lingkungan tujuan. Gunakan token baru jika token lama pernah terlihat di tangkapan layar.
- Rilis awal masih membatasi SQL Server ke satu ID koneksi. Paket SQL Server di bawah memperluas dukungan ini. Persetujuan tambahan untuk ALBEDO_KEDOYA di Mac tidak berlaku di production.
- Registrasi SaaS, organisasi, kuota, notifikasi Owner dan migrasi 133–147 masih khusus pengembangan lokal. Instalasi tersebut menggunakan agen macOS, Docker Desktop, koneksi postgres-db dan penyimpanan tenant lokal. Diperlukan jalur provisioning Linux, konfigurasi penyimpanan dan kredensial terpisah serta uji isolasi sebelum mengaktifkannya di server.

## Terminal Mac

Gunakan Mac yang menyimpan image terkunci di Docker Desktop. Jalankan pemeriksaan sebelum jendela pemeliharaan. Pastikan cadangan PostgreSQL terbaru dapat dipulihkan. Jangan mengetik kata sandi dalam argumen perintah atau mengirimkannya melalui chat.

Untuk mendiagnosis kegagalan izin, `--check` menjalankan uji backend sebagai UID/GID 185 tanpa kapabilitas tambahan. Worker membuka arsip SQL Server `guard.jar` dan membaca modul batch. Jika perlu memeriksa konfigurasi di server, jalankan `bash scripts/deploy-production-140.sh --probe` setelah `--connect`. Perintah ini mengisi cache image dan menguji container sementara dengan konfigurasi server. Pengujian berhenti sebelum autentikasi migrasi. Tetap jalankan `--preflight` untuk menguji migrasi.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-140.sh --check
bash scripts/deploy-production-140.sh --connect && \
  bash scripts/deploy-production-140.sh --status && \
  bash scripts/deploy-production-140.sh --preflight
```

Mode check berjalan di Mac. Mode connect membuka sesi SSH interaktif khusus rilis dan memeriksa penanda target. Status hanya membaca daftar container. Sesi dapat dipakai kembali selama 10 menit tanpa aktivitas. Jika koneksi ditutup saat login, periksa akses jaringan dan autentikasi bersama admin server sebelum mencoba lagi. Preflight juga mengisi cache image Docker server, menguji koneksi TLS dan pool, lalu mengakhiri uji migrasi dengan ROLLBACK. Pastikan hasil akhir menyatakan preflight lulus. Jika ada job, lease, atau pengiriman undangan yang aktif, tunggu hingga selesai.

```bash
bash scripts/deploy-production-140.sh --deploy && \
  bash scripts/deploy-production-140.sh --status
bash scripts/deploy-production-140.sh --disconnect
```

Deploy mengulangi preflight dan meminta password PostgreSQL di terminal. API dan scheduler berhenti sementara untuk pemeriksaan ulang dan commit migrasi. Simpan lokasi cadangan yang dicetak. Verifikasi versi 1.4.0, sesi login, satu dataset yang diizinkan, Analyze, Lineage, dan presentasi. Periksa status worker dan uji Telegram hanya untuk penerima yang telah menyetujui pengiriman.

## Telegram di production

1. Masuk ke Lobby sebagai pengelola grup. Pilih **Groups & Access → Telegram → System bot**. Siapkan token baru khusus production di BotFather. Tempel token hanya di formulir, lalu klik **Verify and save bot**. Mengganti bot akan memutus tautan semua penerima sebelumnya.
2. Di **My Telegram**, buka bot, tekan **Start**, masukkan Chat ID pribadi, lalu pilih **Data Health**, **Data Forensics** dan **Daily report · 07.00 WIB**. Tekan **Send verification code** dan masukkan kode enam angka di aplikasi dalam 10 menit.
3. Pastikan status **Connected** dan waktu **Next** muncul. Tekan **Send Telegram test** dan periksa pesan di chat pribadi. Pada image API `444f3e11dcfb`, keterangan pesan tes masih menampilkan “Docker lokal” meski dikirim dari production.
4. Periksa hasil berikut di Terminal Mac. Pemeriksaan hanya membaca status agregat, tanpa mengirim pesan atau menampilkan token, Chat ID maupun data pasien.

```bash
bash scripts/deploy-production-140.sh --connect && \
  bash scripts/deploy-production-140.sh --notifications
```

Penerima harus aktif, terverifikasi, dan memilih setidaknya satu topik. Data Health mengikuti kepemilikan dataset. Data Forensics mengikuti kepemilikan atau penugasan sebagai PIC. Keduanya memerlukan akses menu yang sesuai. Worker memeriksa temuan dan pemulihan setiap menit. Laporan pertama dijadwalkan pukul 07.00 WIB setelah verifikasi. Jika gagal, worker mencoba lagi setiap 15 menit. Periksa waktu laporan berhasil setelah jadwal tersebut. Tes langsung tidak membuktikan bahwa pengiriman terjadwal telah terjadi.

## Pemulihan

Jika validasi layanan gagal sesudah commit, skrip mencoba memulihkan konfigurasi dan image sebelumnya. Jika SSH terputus, jalankan status sebelum mengulangi tindakan. Untuk kembali dari rilis 1.4.0 yang sudah aktif, gunakan path cadangan dari deploy tersebut.

```bash
bash scripts/deploy-production-140.sh --rollback /root/coreanalytics-rollback-140.XXXXXXXX
```

Rollback aplikasi mempertahankan perubahan database yang sudah di-commit, termasuk fungsi akses dan trigger. Jika perlu memulihkan database, koordinasikan dengan DBA agar data baru tetap terjaga.

## Paket terpisah untuk PT Nitrasanata Dharma Tbk

Rilis native awal tidak membawa registrasi SaaS lokal. Paket tambahan ini memasang registri organisasi khusus production, satu skema terisolasi dengan penanda identitas, dan tampilan baca-saja **Lobby → SaaS Admin**. Paket juga memperbaiki label pesan tes Telegram di API. Gunakan setelah rilis native 1.4.0 sukses.

Organisasi baru dimulai tanpa Owner, anggota pelanggan, koneksi, dataset, akses OSS, dan pengaturan Telegram. Domain `jec.co.id` masih berupa usulan. Login anggota, undangan, pendaftaran mandiri dan Data Studio organisasi belum dibuka. Sembilan akun instalasi asal dan izin yang sudah ada tidak diubah. Penugasan internal mengacu pada ID akun native `ronald` yang aktif, tidak terkunci, dan telah memegang hak admin untuk Pengguna serta Grup & akses. Setiap pembacaan memeriksa ulang penugasan dan hak tersebut. Penugasan tidak berlaku otomatis untuk organisasi lain.

Jalankan dari Terminal Mac pada direktori proyek. Jangan jalankan ulang `--deploy` rilis awal untuk paket ini. Gunakan image pada `scripts/images-140-org.lock`. Pemeriksaan awal menguji pembuatan skema dalam transaksi yang dibatalkan.

```bash
bash scripts/deploy-production-140.sh --connect &&
bash scripts/deploy-production-140.sh --org-preflight
```

Setelah preflight lulus, lakukan pada jendela pemeliharaan karena dashboard, API, worker undangan EA dan worker notifikasi akan dibuat ulang. Masukkan sandi database hanya di terminal ketika diminta. Simpan direktori cadangan yang dicetak.

```bash
bash scripts/deploy-production-140.sh --org-deploy &&
bash scripts/deploy-production-140.sh --status
```

Masuk kembali sebagai `ronald`. Periksa **Lobby → SaaS Admin → PT Nitrasanata Dharma Tbk** dengan status menunggu Owner. Lonceng dan Telegram di instalasi asal tetap mengikuti hak akses dataset asal.

Jika verifikasi setelah penerapan gagal, skrip mencoba memulihkan image sebelumnya. Untuk pemulihan aplikasi manual gunakan direktori cadangan dari `--org-deploy`, bukan dari rilis awal.

```bash
bash scripts/deploy-production-140.sh --org-rollback /root/coreanalytics-rollback-140.XXXXXXXX
```

Pemulihan aplikasi tidak menghapus skema yang sudah dibuat. Migrasi dapat diulang pada konfigurasi yang sama dan berhenti jika penugasan dicabut atau identitas skema berbeda. Jangan menjalankan migrasi khusus Docker Desktop 133–147 terhadap registri ini. Tahap berikutnya memerlukan penunjukan Owner, verifikasi domain, isolasi penyimpanan, serta pengujian akses pelanggan sebelum mengaktifkan layanan organisasi.

## Paket SQL Server untuk instalasi native 1.4.0

Paket ini memperbarui API dan worker tanpa migrasi PostgreSQL. Dashboard yang aktif dan registri organisasi tetap dipertahankan. Gunakan image yang dikunci dalam `scripts/images-140-sql.lock`. Untuk membangunnya ulang secara offline gunakan `python3 -B scripts/build-production-140.py --sql` sebelum pengujian.

```bash
bash scripts/deploy-production-140.sh --sql-check &&
bash scripts/deploy-production-140.sh --connect &&
bash scripts/deploy-production-140.sh --sql-probe
```

Probe menguji layanan sementara di server. Pilih waktu ketika worker tidak menjalankan Spark. Selama penggantian container, API dapat terputus sementara. Simpan lokasi cadangan yang dicetak.

```bash
bash scripts/deploy-production-140.sh --sql-deploy &&
bash scripts/deploy-production-140.sh --sql-verify
```

Perintah terakhir khusus untuk kasus ALBEDO KEDOYA. Pemeriksaan menggunakan izin akun native ronald, akses Datasets, dan query JOIN dengan TOP (0). Pemeriksaan ini tidak membuat dataset atau menjalankan refresh. Jika pemeriksaan sumber gagal setelah deploy, periksa hasil `--status` dan kode kesalahan. Kegagalan sumber tidak membatalkan deploy yang sudah selesai.

Koneksi SQL Server aktif dengan izin yang sesuai dapat langsung dipilih di Datasets. Akun SQL harus khusus baca-saja. API dan worker memeriksa identitas, izin tingkat database, SELECT dan hak tulis pada tabel yang dirujuk. Pemeriksaan ini tidak mengaudit seluruh hak akun di server. Jaringan privat dan sertifikat tetap mengikuti kebijakan server. Koneksi utama tetap memakai akun yang dikunci sebelumnya. Koneksi lain memakai identitas dari penyimpanan kredensial untuk satu pekerjaan. Kebijakan ini tidak berlaku pada slot organisasi.

Untuk memulihkan versi sebelumnya, gunakan direktori dari pembaruan SQL. Jika beberapa paket dipasang secara berurutan, pulihkan paket yang dipasang terakhir terlebih dahulu.

```bash
bash scripts/deploy-production-140.sh --sql-rollback /root/coreanalytics-rollback-140.XXXXXXXX
```
