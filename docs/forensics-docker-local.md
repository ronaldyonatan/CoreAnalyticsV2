# Penarikan dataset dan Forensics di Docker Desktop

Buka [Data Studio lokal](http://127.0.0.1:8080), lalu pilih **Datasets → DailyTrackingQuery → History**. Di sini terlihat cara data diambil dari sumber ke Parquet, waktu pembaruan berikutnya, dan riwayat eksekusi.

## Penarikan sumber ke Parquet

1. Pilih **Atur penarikan** atau buka tab **Penarikan data** pada pengaturan jadwal. Pemilik dataset dapat menyimpan perubahan tanpa mengubah jam jadwal. Mode berlaku juga untuk **Run now** dan **Refresh data**.
2. **Full** membaca seluruh hasil query dan mengganti isi Parquet. Gunakan untuk membuat versi awal yang lengkap. **Incremental** membaca 1–366 hari kalender, termasuk hari eksekusi terjadwal menurut WIB. Untuk penarikan manual, acuannya tanggal permintaan. Pilih kolom tanggal dan 1–8 kolom identitas unik yang stabil. Jika Forensics aktif, kolom tanggal dan identitas otomatis mengikuti kebijakannya.
3. Pilih **Simpan penarikan**. Untuk mengubah jam, jeda jadwal aktif, pilih **Edit jadwal → Jadwal**, lalu aktifkan kembali setelah disimpan. Jadwal baru perlu diaktifkan terpisah.
4. Di **History → Detail**, bandingkan jumlah baris yang dikirim sumber dengan hasil Parquet gabungan. Periode dan angka berasal dari pekerjaan yang dipilih. Tanda pisah berarti informasi belum ada. Selama tinjauan PIC, jumlah baris kandidat bisa berbeda dengan versi aman yang dibaca dashboard dan ETL.

Simpan query dasar yang mencakup seluruh riwayat tanpa batas tiga hari. Worker mengirim batas periode langsung ke SQL Server sebelum data ditransfer. Untuk jadwal 17 Desember pukul 01.00 WIB dengan rentang tiga hari, worker meminta mulai 15 Desember pukul 00.00 hingga sebelum 18 Desember pukul 00.00. Baris lama di luar periode diambil dari Parquet lokal. Operasi gabung dan pemeriksaan tetap membaca riwayat lokal.

Incremental tersedia dengan atau tanpa Forensics untuk dataset STORED berbasis SQL Query SQL Server dengan Parquet awal dan tanpa pembatasan baris. Gunakan akun sumber baca-saja. Tanpa Forensics, jika ada identitas lama yang hilang, proses berhenti dan Parquet sebelumnya tetap digunakan. Pengaturan Full memerlukan query yang mengembalikan seluruh riwayat.

## Pemeriksaan historis

Buka **Data Forensics → DailyTrackingQuery → Jadwal Forensics**. Jeda di sini hanya menghentikan jadwal pemeriksaan mingguan. Pengaturan harian sebelumnya dipindahkan satu kali ke dataset. Bila sudah ada jadwal dataset, jadwal tersebut dipertahankan.

- Minggu pukul 02.00 WIB membaca 12 bulan kalender penuh secara berurutan, lalu bulan berjalan sampai tanggal jadwal. Bagian terakhir menutup selisih antara akhir bulan sebelumnya dan rentang harian. Panel menghitung 13 periode pembacaan.
- Status dibaca otomatis. Jumlah periode menunjukkan pembacaan sumber. Penggabungan dan pemeriksaan memiliki indikator tersendiri.
- Jadwal diproses saat worker ingest tersedia. Slot yang terlewat saat Docker berhenti diproses menurut urutan waktu. Tombol **Jalankan** membuat pekerjaan manual tanpa menggeser jadwal. Jeda menghentikan penjadwalan Forensics berikutnya dan tidak membatalkan pekerjaan yang telah masuk antrean.
- Worker hanya mengganti baris dalam rentang pembacaan. Ia memeriksa skema, tanggal, kunci unik, dan jumlah baris sebelum mendaftarkan satu kandidat lengkap. Hasil kosong untuk seluruh rentang, kunci berpindah melintasi batas, atau kehilangan baris pada periode yang belum historis menghentikan pembaruan.
- Forensics membandingkan kandidat gabungan dengan snapshot aktif. Selama pemeriksaan, versi aktif tetap tersedia. Setelah pemeriksaan, versi yang dipakai dashboard dan ETL memuat data terbaru dengan riwayat sebelumnya. **Jeda hari sebelum menjadi historis** menentukan batas persetujuan PIC. Untuk jeda 0, hanya hari ini yang masuk otomatis. Untuk jeda 1, kemarin dan hari ini masuk otomatis. Baris yang melintasi batas historis tetap diperiksa.
- Pembaruan incremental berikutnya tetap berjalan ketika PIC belum memutuskan. Sistem membawa usulan historis di luar rentang yang dibaca ke kandidat berikutnya. Di dalam rentang tersebut, hasil pembacaan terbaru menggantikan usulan sebelumnya. Perbandingan selalu memakai versi aman yang aktif. PIC memeriksa rincian terbaru, karena keputusan terhadap kandidat lama tidak berlaku pada versi baru. Menolak perubahan mempertahankan data terbaru yang sudah lolos pemeriksaan.

## Uji ulang di instalasi lokal yang sudah ada

Skrip memeriksa konteks Docker Desktop `desktop-linux`, mode native, PostgreSQL lokal dan penyimpanan Parquet lokal. Diperlukan image dasar lokal yang tercantum di `scripts/local-forensic-windows.py`, container validasi historis yang berjalan, serta lingkungan Compose lokal yang sudah dikonfigurasi. Jangan menghapus container validasi historis saat Compose melaporkannya sebagai layanan di luar overlay.

```sh
python3 scripts/local-forensic-windows.py check
LOCAL_TEST_DATASET_REFRESH=1 python3 scripts/test-local-historical-integration.py
node voice-dashboard/scripts/test-dataset-refresh-browser.mjs
node voice-dashboard/scripts/test-forensic-windows-browser.mjs
```

Uji integrasi memakai fixture Parquet sementara dan transaksi PostgreSQL yang di-rollback. Gunakan saat antrean idle dan kebijakan berstatus siap atau menunggu PIC. Secara bawaan skrip menggunakan ID DailyTrackingQuery pada instalasi ini. Variabel `LOCAL_FORENSICS_TEST_DATASET` dapat menunjuk ke UUID dataset uji lain yang memenuhi syarat. Uji tambahan dengan `LOCAL_TEST_DATASET_REFRESH=1` membutuhkan satu dataset SQL Query STORED lain dengan Parquet awal dan tanpa kebijakan Forensics. Uji Chrome menggunakan API simulasi dan profil sementara.

## Pasang ulang setelah rebuild lokal

```sh
VITE_STUDIO_DATASET_REFRESH=YES_LOCAL_ONLY VITE_STUDIO_FORENSIC_WINDOWS=YES_LOCAL_ONLY bash voice-dashboard/scripts/build-local-postgres.sh
python3 scripts/local-forensic-windows.py build
python3 scripts/local-forensic-windows.py install
```

Untuk build tanpa akses indeks Python, tambahkan `--wheel` dengan lokasi wheel DuckDB 2.0.0 yang kompatibel dengan image worker Linux amd64. Perintah install menerapkan migrasi 121 dan 122 dalam satu transaksi dan memakai overlay lokal untuk worker, backend dan dashboard. Jika container dibuat ulang menggunakan konfigurasi Compose dasar, pasang kembali overlay ini. Jadwal tersimpan di PostgreSQL.
