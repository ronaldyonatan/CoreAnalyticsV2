# CoreAnalytics 1.4.0 · Rilis native PostgreSQL dan OSS

Paket ini memperbarui instalasi native 1.3.4 yang sudah menjalankan Menu Access, Executive Briefing dan Forensics OSS. Skrip memeriksa tag dan digest image awal. Jika baseline berbeda, hentikan proses dan periksa hasil `--status`.

## Cakupan

- Dashboard dan riwayat versi tersedia dalam bahasa Indonesia dan Inggris. Buka nomor versi di Login atau Lobby.
- Migrasi 126–132 mencakup presentasi, kesehatan dataset, analisis tersimpan, berbagi koneksi, transfer kepemilikan, lineage dan notifikasi. Pembacaan Data Health dan Analyze menggunakan reader privat serta ruang sementara untuk mengunduh bagian Parquet dari OSS. Sediakan kapasitas disk sesuai dataset terbesar dan pantau durasi serta biaya transfer.
- Dua worker baru memakai maksimal satu koneksi PostgreSQL per proses. Anggaran satu instans tiap layanan menjadi 24 koneksi, termasuk 13 untuk role worker. Periksa kapasitas server dan koneksi aplikasi lain sebelum menambah replika.
- Konfigurasi bot dan langganan Telegram lokal tidak disalin. Konfigurasikan bot di Groups & Access dan verifikasi penerima di lingkungan tujuan. Gunakan token baru jika token lama pernah terlihat di tangkapan layar.
- Pembatasan SQL Server pada koneksi yang disetujui di production dipertahankan. Persetujuan tambahan untuk ALBEDO_KEDOYA di Mac tidak berlaku di production.
- Registrasi SaaS, organisasi, kuota, notifikasi Owner dan migrasi 133–147 masih khusus pengembangan lokal. Instalasi tersebut menggunakan agen macOS, Docker Desktop, koneksi postgres-db dan penyimpanan tenant lokal. Diperlukan jalur provisioning Linux, konfigurasi penyimpanan dan kredensial terpisah serta uji isolasi sebelum mengaktifkannya di server.

## Terminal Mac

Gunakan Mac yang menyimpan image terkunci di Docker Desktop. Jalankan pemeriksaan sebelum jendela pemeliharaan. Pastikan cadangan PostgreSQL terbaru dapat dipulihkan. Jangan mengetik kata sandi dalam argumen perintah atau mengirimkannya melalui chat.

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

## Pemulihan

Jika validasi layanan gagal sesudah commit, skrip mencoba memulihkan konfigurasi dan image sebelumnya. Jika SSH terputus, jalankan status sebelum mengulangi tindakan. Untuk kembali dari rilis 1.4.0 yang sudah aktif, gunakan path cadangan dari deploy tersebut.

```bash
bash scripts/deploy-production-140.sh --rollback /root/coreanalytics-rollback-140.XXXXXXXX
```

Rollback aplikasi mempertahankan perubahan database yang sudah di-commit, termasuk fungsi akses dan trigger. Jika perlu memulihkan database, koordinasikan dengan DBA agar data baru tetap terjaga.
