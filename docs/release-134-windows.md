# CoreAnalytics 1.3.4 · Forensics, incremental refresh dan pool PostgreSQL

## Paket rilis dari Docker Desktop

Versi aplikasi tetap **1.3.4**. Empat image telah dikunci di [images-134-windows.lock](../scripts/images-134-windows.lock). Instalasi menjalankan migrasi 120–125 dalam satu transaksi. Skrip menyalakan `STUDIO_OSS_CANDIDATES=1` untuk `voice-auth`, `studio-worker` dan `historical-validation-worker`. Produksi hanya berubah saat operator menjalankan langkah yang berhubungan dengan server.

## Menu Access dan Create Group

Gunakan skrip khusus berikut untuk memperbarui server yang sudah menjalankan rilis 1.3.4 dengan migrasi 120–123. Image yang berubah adalah `studio-api` dan `voice-dashboard`. Tidak diperlukan tambahan izin OSS. Pilih waktu dengan aktivitas rendah dan pastikan cadangan PostgreSQL tersedia.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-134-groups.sh --check
bash scripts/deploy-production-134-groups.sh --preflight
```

Tanpa argumen atau dengan `--check`, skrip hanya memeriksa paket lokal. Tahap `--preflight` mengirim image ke cache Docker server, memeriksa konfigurasi dan koneksi API, memvalidasi checksum migrasi sebelumnya, lalu menguji migrasi 124–125 dengan `ROLLBACK`. Masukkan password PostgreSQL hanya saat Terminal meminta. Setelah pesan **Preflight lulus**, jalankan perintah berikut.

```bash
bash scripts/deploy-production-134-groups.sh --deploy
```

Setiap eksekusi membuka sesi SSH tersendiri dan menutupnya saat selesai. Tidak perlu menjalankan `ssh -MNf` secara manual. Jika SSH terputus saat preflight, ulangi `--preflight`. Image yang sudah ada di cache server akan diperiksa tanpa diunggah ulang. Pesan `Loaded image` hanya menandakan image sudah diterima. Jika SSH terputus saat deploy, periksa status layanan dan migrasi sebelum mencoba kembali.

Skrip mengulang preflight, memverifikasi dua image melalui registry, mencadangkan konfigurasi dan menerapkan migrasi 124–125 yang belum terpasang. Hanya `voice-auth` dan `voice-dashboard` yang dibuat ulang. Akses aplikasi dapat terputus sebentar. Worker undangan EA tetap berjalan dan akan memakai image API baru ketika dibuat ulang di kemudian hari. Jika pemeriksaan layanan gagal sesudah pergantian, skrip mencoba mengembalikan kedua container dan konfigurasi sebelumnya. Fungsi database yang sudah dibuat tetap tersedia. Simpan lokasi cadangan yang dicetak di Terminal.

Pesan berhasil adalah **Update Menu Access 1.3.4 selesai. API, dashboard dan pemeriksaan sesi terverifikasi.** Pemeriksaan ini memakai permintaan anonim tanpa data grup. Muat ulang halaman dan lakukan verifikasi dengan akun berizin.

Uji lokal dengan `python3 scripts/test-local-group-create.py` menggunakan image API rilis dan PostgreSQL 16 sementara di jaringan internal Docker Desktop. Setelah deploy, buka **Groups & Access → Tambah grup** dengan akun yang memiliki izin lihat dan edit `GROUP_MANAGEMENT`. Gunakan kode unik. Deskripsi boleh kosong. Grup baru harus terlihat setelah daftar dimuat ulang, aktif tanpa anggota dan tanpa akses menu. Periksa nama atau kode melalui pencarian jika daftar sedang difilter. Pembuatan grup dan pencatatan audit disimpan dalam satu transaksi.

### Memeriksa Menu Access

Tutup dialog pengaturan grup yang sudah terbuka sebelum migrasi dan muat ulang aplikasi. Di **Groups & access → Manage Access**, katalog standar memiliki 21 pilihan. Grup baru belum memiliki izin. Pilihan aktif merupakan gabungan semua grup aktif milik pengguna. Pengguna perlu memuat ulang halaman untuk melihat navigasi terbaru.

| Kategori | Pilihan |
| --- | --- |
| Lobby | Dashboards (tersimpan dan dibagikan), My Account |
| Financial | Executive Briefing, Company Performance, Daily Tracking, IOL Usage, Revenue Composition |
| Management | User Management, Group Management, Dashboard Designer versi lama |
| Data Studio | Connections, Datasets termasuk Data Explorer, ETL & Pipelines termasuk riwayat, Data Forensics, Chart Library, Dashboard Designer, Scheduler |
| Enterprise Architecture | Renstra 5 Tahun, Corporate KPI, Annual RKAT, Project Management |

- Saat instalasi pertama, grup lama mendapat My Account yang sebelumnya tersedia untuk semua pengguna. Grup dengan izin Connections lama mempertahankan tujuh menu Studio dan akses katalog dashboard. Laporan Financial tetap bisa dibuka lewat folder Dashboards sesuai centangnya sendiri.
- Centang menu mengatur navigasi. Izin objek, berbagi dashboard, pembatasan baris, dan hak edit tetap berlaku. Modul dapat memakai layanan baca yang sama, misalnya daftar dataset untuk Chart Library. My Account mengatur tombol navigasi akun sendiri.
- EA menggunakan satu dokumen bersama. Izin menu EA berlaku untuk anggota workspace yang sudah ada. Migrasi mengisi empat pilihan EA untuk grup yang memiliki anggota workspace dan tidak menambah anggota atau hak edit. Centang per halaman EA mengatur navigasi di dalam dokumen bersama. Data tiap bagian dokumen tidak dipisahkan.
- Workspace, Unit & Konsolidasi RKAT, P&L Projection dan KPI Cascading masih berstatus Coming Soon.
- Untuk uji akses, pakai grup uji tanpa izin dari grup lain. Centang hanya Datasets, simpan, lalu muat ulang. Pastikan hanya Datasets yang bisa dibuka di Data Studio. Cabut izin, simpan dan muat ulang untuk memeriksa penutupan akses. Hindari mengubah grup admin untuk uji ini.

Jika terjadi pemulihan ke image lama, katalog PostgreSQL tetap terpasang dan aplikasi lama masih memakai satu izin Connections untuk Studio. Tunda pengaturan izin terpisah sampai kedua image baru aktif.

Bagian selanjutnya menjelaskan instalasi lengkap untuk server yang belum menerima pembaruan Forensics, incremental refresh, dan pool.

## Sebelum preflight

1. Periksa [JSON tambahan izin hapus OSS](../scripts/oss-134-candidate-delete-policy.json) bersama admin RAM. Contoh mengikuti bucket `coreanalytics` dan prefix `coreanalytics/parquet` dari keluaran server sebelumnya. Cocokkan dengan `--oss-info` sebelum memasang kebijakan pada role ECS yang dipakai aplikasi. Skrip tidak mengubah akses RAM.
2. Pastikan izin `oss:GetObject` dan `oss:PutObject` tetap tersedia untuk data aktif, audit, kandidat, dan berkas uji sesuai fungsi masing-masing layanan. Hapus atau sempitkan izin hapus luas yang mungkin sudah ada setelah meninjau dampaknya bersama admin. Penambahan kebijakan `Allow` terbatas tidak mencabut hak dari kebijakan lain. Lihat [pembatasan menurut prefix pada RAM](https://www.alibabacloud.com/help/en/oss/user-guide/access-control-base-on-ram-policy).
3. Tinjau konfigurasi versioning bucket. Bila aktif, [DeleteObject tanpa version ID](https://www.alibabacloud.com/help/en/oss/developer-reference/deleteobject) dapat menambahkan penanda hapus dan menyisakan versi lama. Jika diperlukan, tinjau retensi versi nonaktif khusus dua prefix sementara. Jangan kedaluwarsakan kandidat aktif berdasarkan umur.

| Lokasi relatif terhadap prefix Parquet | Isi | Izin hapus tambahan |
|---|---|---|
| `_candidates/<run>/` | Bagian Parquet dan manifest kandidat Forensics | Ya |
| `_preflight/134/` | Berkas sintetis pemeriksaan izin | Ya |
| `<run>/` | Snapshot aktif, versi aman selama menunggu PIC dan versi lama | Tidak |
| `<audit>/audit.parquet` | Bukti perubahan historis | Tidak |

Worker memilih jalur kandidat berdasarkan kebijakan Forensics dan lease PostgreSQL. Refresh berikutnya membaca kandidat tertunda secara terpisah dari data aktif. Persetujuan otomatis atau PIC memicu penyalinan per bagian dan pemeriksaan SHA-256 sebelum transaksi dapat selesai. Jika transaksi gagal, pembaca tetap memakai versi sebelumnya. Worker membersihkan salinan sementara setelah keputusan tersimpan. Kandidat yang digantikan mengikuti antrean retensi yang sudah ada. Jangan menerapkan penghapusan berdasarkan umur pada kandidat yang masih menunggu PIC.

Transaksi persetujuan tetap terbuka selama penyalinan dan verifikasi. Jika proses mati mendadak, bagian tanpa manifest atau salinan permanen yang belum terdaftar dapat tertinggal. Tinjau terhadap metadata PostgreSQL sebelum membersihkannya. Kandidat lama di jalur permanen tidak dipindahkan atau dihapus otomatis.

## Dari Terminal Mac

Jalankan dari checkout yang menyimpan keempat image di Docker Desktop. Gunakan waktu dengan aktivitas rendah. Pastikan cadangan PostgreSQL tersedia dan ada ruang untuk image, Parquet aktif, kandidat yang tertunda, periode masuk, hasil gabungan, serta salinan verifikasi. Selama pergantian container, API dan penjadwalan berhenti sementara.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-134-windows.sh --check
bash scripts/deploy-production-134-windows.sh --oss-info
```

Setelah izin OSS dikonfirmasi oleh admin, jalankan pemeriksaan server.

```bash
bash scripts/deploy-production-134-windows.sh --preflight
```

- `--check` memeriksa empat digest, platform linux/amd64, nomor versi frontend, sintaks Python dan pembuatan berkas SQL. Tanpa parameter, skrip hanya menjalankan tahap ini.
- `--preflight` mengakses server live melalui SSH. Skrip menaruh berkas di direktori privat sementara dan memuat image yang belum ada ke cache Docker server. Skrip menjalankan container sementara untuk memeriksa koneksi TLS, akun, batas pool, izin worker dan OSS. Skrip menguji tulis, baca, dan hapus satu bagian dan satu manifest kandidat sintetis dengan UUID baru. Audit dan dua snapshot sintetis untuk uji penggabungan tiga hari memakai subdirektori `_preflight/134/`. Skrip menguji promosi salinan, memeriksa hash dan meminta penghapusan berkas uji. Uji ini tidak pernah mencoba menghapus data di jalur aktif. Jika izin hapus ditolak, hentikan dan periksa ID yang dilaporkan. Migrasi diuji dengan **ROLLBACK**. Ada kunci tabel singkat selama uji. Layanan aktif dan konfigurasi aplikasi tetap berjalan.
- Skrip menggunakan SSH ke `root@192.167.10.5`, soket privat per eksekusi, direktori `/root/project/coreanalytics` dan profil production 2. Masukkan password hanya saat Terminal meminta. Akun migrasi mengikuti prosedur sebelumnya, `jecisuser`. Set `EA_MIGRATOR_USER` jika administrator menggunakan akun migrasi lain. Server perlu akses registry, CA PostgreSQL, dan izin OSS dari peran ECS.
- Jika preflight melaporkan baseline berbeda, periksa tag yang sedang berjalan. Jika antrean atau lease masih aktif, tunggu sampai selesai. Jangan menghapus job atau mengubah hak akses agar lolos pemeriksaan.

Lanjutkan hanya jika terminal menampilkan **Preflight lulus. Migrasi dibatalkan dan layanan tetap berjalan.** Jalankan perintah berikut saat siap mengganti layanan.

```bash
bash scripts/deploy-production-134-windows.sh --deploy
```

Tahap ini mengulang preflight, melakukan push dan pull melalui registry dari server, memverifikasi image, mencadangkan konfigurasi dan mencatat image yang benar-benar berjalan. Setelah scheduler dan API berhenti, migrasi memeriksa kembali antrean, lease dan undangan yang sedang dikirim. Migrasi 120–125 memakai satu transaksi dan mencatat checksum terpisah untuk blok 120–122, 123, dan 124 di `ca_studio.native_release_migration`. Migrasi memerlukan instalasi Forensics dan dukungan SQL Query yang sudah ada pada seri 1.3.4. Tidak ada perubahan batas PostgreSQL atau kredensial SQL Server.

Skrip memperbarui `studio-compose-prod.env`, menambahkan `docker-compose.windows.prod.json` ke jalur production di `scripts/compose-native.sh`, lalu memeriksa image, status container, heartbeat baru Forensics dan respons HTTP tanpa autentikasi. Scheduler dinyalakan terakhir. Pesan sukses akhir menyebut tujuh container. Simpan lokasi cadangan yang dicetak. Untuk melihat status setelah selesai, jalankan dari Mac.

```bash
ssh -S none root@192.167.10.5 'cd /root/project/coreanalytics && bash scripts/compose-native.sh ps'
```

## Jika OSS menolak DeleteObject

Jangan mengulang preflight sebelum meninjau penolakan. Setiap percobaan dapat menyisakan objek uji. Jalankan perintah berikut untuk mencetak contoh kebijakan sesuai bucket dan prefix yang dipakai worker saat ini.

```bash
bash scripts/deploy-production-134-windows.sh --oss-info
```

Perintah ini memakai SSH untuk membaca konfigurasi dari container aktif. Perintah tidak memanggil API OSS, mengubah izin, mengirim image, atau menjalankan migrasi. Hasilnya menunjukkan cakupan yang diperlukan, bukan daftar izin efektif.

1. Minta admin memeriksa Request ID dari penolakan kandidat di [diagnostik RAM](https://www.alibabacloud.com/help/en/ram/support/how-to-troubleshoot-an-access-denied-error), kebijakan RAM role ECS serta kebijakan bucket. [Aturan Deny eksplisit lebih diutamakan](https://www.alibabacloud.com/help/en/oss/user-guide/authentication).
2. Pada rancangan baru, batasi [oss:DeleteObject](https://www.alibabacloud.com/help/en/oss/developer-reference/deleteobject) untuk pembersihan kandidat ke `_candidates/*`. Hindari pola lama `*/*/output-0/part-*.parquet` karena mencakup bagian snapshot aktif. Periksa juga izin lain yang sudah dimiliki role.
3. Izinkan akses baca, tulis, dan hapus untuk berkas sintetis di `_preflight/134/` di bawah prefix yang sama. Pertahankan perlindungan audit dan manifest produksi. Contoh JSON hanya mencakup izin hapus tambahan dan mengasumsikan izin baca serta tulis sudah tersedia.
4. Periksa objek sisa sesuai UUID dan nama **persis** dari log. Jangan menghapus direktori atau mengatur kedaluwarsa seluruh prefix Parquet. Ulangi `--preflight` setelah admin selesai dan pastikan pesan akhir menyatakan preflight lulus.

## Verifikasi DailyTrackingQuery

1. Masuk sebagai pemilik. Buka **Data Studio → Datasets → DailyTrackingQuery → History → Atur penarikan**. Pastikan dataset STORED berasal dari SQL Query SQL Server, mempunyai Parquet awal dan memenuhi persyaratan akses. Simpan query sumber lengkap agar pemeriksaan bulanan tetap dapat membaca riwayat.
2. Pilih **Incremental**, `TransactionDate`, **3 hari**, lalu simpan. Tiga hari mencakup hari eksekusi menurut WIB dan dua hari sebelumnya. Identitas mengikuti Forensics bila sudah aktif. Untuk Daily Tracking, periksa kembali bahwa `HealthcareID`, `TransactionNo` dan `SequenceNo` unik dan tetap untuk setiap baris.
3. Jalankan **Run now** satu kali. Pada History, periksa mode, periode dan jumlah baris sumber. Bandingkan hasil tanggal lama dengan snapshot sebelumnya dan cocokkan tanggal terbaru dengan sumber. Filter tanggal diterapkan di query JDBC. Beban pembacaan internal SQL Server tetap bergantung pada indeks dan rencana eksekusi. Di OSS, worker membaca Parquet aktif, kandidat bila ada, lalu menulis dan membaca ulang snapshot gabungan lengkap sebelum publikasi.
4. Periksa jadwal dataset harian **01.00 WIB** di Scheduler. Di **Data Forensics → Jadwal Forensics**, aktifkan pemeriksaan Minggu **02.00 WIB** jika diinginkan. Pemeriksaan itu memproses 12 bulan penuh lalu bulan berjalan dalam 13 bagian. Instalasi tidak mengaktifkan incremental atau jadwal baru untuk semua dataset. Jadwal uji lama yang sudah terdaftar akan dipindahkan oleh migrasi 121.
5. Saat keputusan PIC tertunda, nilai historis yang perlu ditinjau tetap ditahan. Periksa bahwa nilai terbaru di luar periode historis mengikuti aturan jeda yang dipilih. Saat terjadi kegagalan unggah atau lease kedaluwarsa, cek status di History sebelum mencoba lagi. Objek yang sudah terunggah sebelum kegagalan transaksi bisa tertinggal. Jangan menghapus objek tanpa memeriksa referensi katalog dan audit.

## Batas pool

| Layanan | Akun | Maksimum per proses |
| --- | --- | ---: |
| voice-auth | coreanalytics_app | 8 |
| ea-invitation-worker | coreanalytics_app | 2 |
| studio-worker | coreanalytics_pipeline_worker | 6 |
| studio-scheduler | coreanalytics_pipeline_worker | 2 |
| historical-validation-worker | coreanalytics_pipeline_worker | 4 |

Dengan satu proses per layanan, lima pool memakai maksimum 22 sesi termasuk 12 untuk worker. Dibandingkan batas database 30 dan akun worker 20, tersisa kapasitas nominal 8 untuk koneksi lain pada masing-masing batas. Koneksi administrator, migrasi, klien lain dan replika tambahan ikut mengurangi kapasitas. Pool menunggu paling lama 10 detik dan membatasi antrean hingga 20 permintaan per proses. Koneksi JDBC ke sumber berada di luar pool PostgreSQL aplikasi.

## Pemulihan

Jika transaksi belum berhasil, skrip mencoba menyalakan kembali layanan lama. Jika pergantian image gagal, skrip mencoba memulihkan konfigurasi dan tujuh image sebelumnya dari direktori privat `/root/coreanalytics-rollback-134windows.*`. Metadata lama ada di `active.json`, termasuk image scheduler dan EA yang mungkin berbeda dari profil. Periksa ulang dengan `ps` setelah kegagalan. Jika koneksi terminal terputus, periksa status aktual terlebih dahulu.

**Migrasi yang sudah commit tetap tersimpan.** Pemulihan container tidak mengembalikan isi database, objek OSS atau tag registry. Jika pengaturan incremental sudah diaktifkan, jangan menjalankan worker lama untuk dataset itu tanpa meninjau pengaturan dan kandidat PIC. Gunakan kembali migrasi yang sama untuk melanjutkan rilis setelah penyebab kegagalan diperbaiki. Perbedaan checksum memerlukan pemeriksaan terpisah.

## Pengukuran Docker lokal

Uji sintetis memakai image reader rilis amd64, 1 CPU, memori 1.800 MiB tanpa swap, DuckDB 2.0.0 dan 24 kolom dengan tiga kunci. Data tersebar selama 365 hari. Satu koreksi historis menunggu persetujuan dan dua hari data terbaru langsung tersedia pada versi aman. Uji mencocokkan jumlah baris dan total sebelum serta sesudah persetujuan, lalu memeriksa data aktif setelah pembersihan kandidat.

| Baris awal | Baris dalam 3 hari | Ukuran snapshot | Gabung | Forensics dan versi aman | Salin dan verifikasi | RSS puncak proses | Disk sementara puncak |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1.000.000 | 8.217 | 49,6 MiB | 2,90 dtk | 5,68 dtk | 1,18 dtk | 498 MiB | 248 MiB |
| 5.000.000 | 41.094 | 247,8 MiB | 12,86 dtk | 43,13 dtk | 5,99 dtk | 976 MiB | 1.393 MiB |

Setiap angka waktu mengukur satu tahap dalam satu kali uji. Pada 5 juta baris, menulis kandidat dan membacanya kembali membutuhkan tambahan 4,39 dan 3,85 detik. Pengujian memakai SDK Alibaba dengan OSS simulasi berbasis disk pada loopback. Pengukuran ruang sementara mengecualikan penyimpanan simulasi OSS. Pengukuran tidak mencakup SQL Server, trafik OSS aktual, waktu tunggu PIC, atau eksekusi seluruh jadwal mingguan. Transaksi PostgreSQL, TLS, penjadwalan, dan Spark diuji terpisah. Ukuran data, jumlah koreksi dan kecepatan akses OSS dapat mengubah kebutuhan ruang serta durasi produksi.

## Uji lokal dan build ulang

```bash
python3 scripts/test-release-134-windows.py
TEST_RELEASE_TLS=1 python3 scripts/test-local-pg-pool.py
TEST_RELEASE_IMAGES=1 bash scripts/test-local-oss-candidates.sh
bash scripts/benchmark-oss-134.sh
TEST_STORAGE=loopback-oss LOCAL_TEST_DATASET_REFRESH=1 python3 scripts/test-local-historical-integration.py
```

Uji terakhir memakai PostgreSQL aplikasi Docker lokal dengan transaksi rollback. Uji lain memakai konfigurasi sintetis atau PostgreSQL sementara. Pengujian OSS lokal memakai SDK Alibaba dan server loopback. Uji JDBC lokal memeriksa batas tanggal dengan sumber simulasi. Pengujian langsung atas bucket dilakukan oleh preflight server, sedangkan hasil SQL Server aktif perlu dicocokkan saat Run now.

Image sudah disiapkan di Docker Desktop. Build ulang opsional melalui `python3 scripts/build-production-134-windows.py` memerlukan base image dengan digest yang ditentukan di skrip, dependensi frontend dan wheel lokal `.release-backups/pg-pool-local/psycopg_pool-3.3.0-py3-none-any.whl`. Build ulang menulis lock baru dan memerlukan pengujian kembali.
