# Status migrasi Data Studio lokal

Cutover selesai pada **24 November 2026 pukul 16.39.51 WIB**. PostgreSQL adalah provider aktif untuk cakupan migrasi Data Studio. Checklist cutover mencapai **24 dari 24 tahap (100%)**. Jurnal mencatat 31 objek yang dipindahkan, dengan nol pointer versi bermasalah dan nol objek shadow dalam cakupan. Ketujuh jadwal impor berada dalam status dijeda.

| Modul | Status | Hasil dan syarat tersisa |
|---|---|---|
| Identity dan grup | PASS | Login langsung `coreanalytics_app`, pemeriksaan akses bertanda tangan, dan suite regresi lulus. |
| Connections | PASS | Tujuh SQL Server, satu PostgreSQL, dan satu Typesense aktif di katalog lokal, termasuk seluruh delapan koneksi impor. |
| Datasets | Aktif | Tiga belas dataset impor menunjuk revisi native dengan UUID asal. Kedua SQL tersimpan lulus uji Spark baca-saja dengan batas baris asli. Lima snapshot terverifikasi, termasuk `postresitem`. `app info` dan `auto number` belum memiliki snapshot siap. |
| ETL & Pipelines | Aktif | Delapan pipeline impor menunjuk revisi native. Tujuh grafik kompatibel dan satu pipeline berupa draft. Riwayat, revisi lama, serta referensi Parquet telah dipertahankan. Uji publikasi end-to-end memakai data terisolasi. |
| Scheduler | Dijeda | Tujuh definisi native sudah berpindah. Jurnal mencatat nol jadwal aktif dan nol waktu eksekusi berikutnya. Riwayat STORED native tersedia melalui gateway PostgreSQL sesuai izin dataset. |
| Chart Library | Aktif | Tiga chart impor menunjuk revisi native. Dua chart memakai satu output Parquet historis yang terpaut pada revisi pipeline penghasilnya. |
| Dashboard Designer | Aktif | Uji browser dengan data sintetis lulus untuk draft, chart native, dan publikasi lokal. Dua dashboard legacy berada di luar cakupan cutover. |

## Verifikasi dan uji lokal

Mode `--dry-run` menampilkan kesiapan berdasarkan checkpoint PostgreSQL. Mode `--verify --cutover` menjalankan regresi, uji publikasi kedua jenis sumber dengan fixture terisolasi, serta simulasi handoff, rollback, dan cutback. Preflight mencocokkan ketujuh definisi jadwal BEAM dengan checkpoint dan membaca run `QUEUED` atau `RUNNING` yang terlihat oleh pemilik untuk target PIPELINE dan STORED.

Gunakan `--commit-cutover` untuk aktivasi setelah skema pendukung dipasang. Runner menjalankan pemeriksaan backend, worker, frontend, browser dan database. Masukkan password PostgreSQL melalui prompt Terminal. Setelah pemeriksaan lulus dan sesi Data Studio lokal berhenti, runner meminta frasa `ACTIVATE POSTGRESQL DATA STUDIO`. Runner memverifikasi backup serta memeriksa ulang bukti BEAM sebelum memindahkan 31 pointer katalog dalam satu transaksi. Ketujuh jadwal tetap dijeda. Sesi `--start-local` berikutnya memilih provider PostgreSQL dari jurnal handoff.

Sebelum cutover, mode `--pause-beam-schedules` menjeda tujuh jadwal dalam cakupan yang disetujui. Runner mencocokkan definisi, cakupan, dan izin edit, lalu memperbarui checkpoint PostgreSQL setelah backup.

Untuk memperbarui kredensial, edit koneksi yang sudah dirujuk dataset lalu pilih **Test & Activate**. Membuat koneksi baru memberi UUID berbeda, sehingga dataset yang ada tetap menunjuk ke koneksi sebelumnya.

```bash
cd ~/CoreAnalyticsV2 && voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_native_complete_one_pass.py --verify --build --start-local --connections-trial --pipeline-drafts-trial --pipeline-worker-trial --pipeline-direct-trial --scheduler-trial --dashboard-drafts-trial
```

Runner memakai password PostgreSQL yang dimasukkan pada prompt Terminal. Buka URL `LOCAL_UI` yang ditampilkan. Untuk sumber privat, tambahkan opsi allowlist yang sesuai dengan alamat koneksi saat menjalankan perintah.

Opsi `--start-local --native-provider-trial` memakai katalog aktif PostgreSQL di Connections, Datasets, ETL, Scheduler, dan Chart Library. Runner menampilkan jumlah objek impor yang masih menunggu handoff dan belum tampil dalam mode ini. Dashboard legacy tetap memakai jalurnya sendiri. Opsi `--postgres-tls IP:PORT CERT_NAME CA_FILE` juga diterapkan pada Spark worker untuk endpoint PostgreSQL yang sama.

Worker lokal memakai daftar IP sumber yang eksplisit. Tambahkan `--allow-sql-host 192.167.10.246` untuk sumber SQL Server `bi center` saat menguji pipeline. Pengecualian sertifikat SQL Server terbatas pada IP privat yang diizinkan untuk trial.

Buka chart impor melalui Chart Library untuk memakai konfigurasi tersimpan dan hasil Parquet terverifikasi.

Dari Datasets, buat dataset dengan opsi **Store in CoreAnalytics** dan buka tab **Data** setelah ingest selesai. Gunakan **Refresh data** di Overview untuk mengambil snapshot baru. Dataset siap dapat dipilih di Chart Library. Jadwal refresh STORED baru dapat dibuat dari katalog Datasets atau Scheduler dan diaktifkan dari daftar jadwal.

## Cutback

Hentikan sesi lokal dengan **Ctrl+C**. Jika katalog native belum menerima perubahan sejak handoff, jalankan `--cutback` dan konfirmasi dengan frasa `RESTORE BEAM DATA STUDIO`. Runner membuat backup dan memulihkan pointer serta definisi jadwal asal dalam satu transaksi. Jika metadata, hak akses, jadwal, atau hasil native berubah setelah aktivasi, runner melaporkan `CATALOG_HANDOFF_CUTBACK_RECONCILIATION_REQUIRED`. Perubahan tersebut harus direkonsiliasi sebelum cutback agar data pengguna tetap tersimpan.

## Perubahan tahap ini

- Ketujuh jadwal Data Studio di BEAM dijeda melalui gateway Scheduler resmi. Definisi jadwal cocok sebelum dan sesudah perubahan. PG lokal menyimpan checkpoint terbaru setelah backup terverifikasi, dan tujuh salinan jadwal tetap nonaktif.
- Run STORED `postresitem` (`0c3fcfad-6d5a-47b2-a82e-ef86c06d51d8`) yang tertahan di antrean selesai dengan status BEAM `SUCCEEDED` setelah diproses lewat `ClaimSpecific` atas persetujuan pengguna. Spark membaca `public.item` lewat TLS `verify-full` dengan sertifikat `devops-sedna` dan alamat sumber yang dipatok di JVM lokal. Manifest dan metadata file Parquet sama-sama mencatat 111.509 baris.
- Pemeriksaan setelah run menemukan nol pekerjaan PIPELINE atau STORED berstatus `QUEUED` atau `RUNNING` yang terlihat oleh pemilik untuk target tujuh jadwal. Tujuh jadwal asal dan tujuh salinan PostgreSQL masih dijeda.
- Migrasi `092` dipasang setelah backup terverifikasi. Scheduler menampilkan satu entri per UUID dan membuka detail run STORED native dari PostgreSQL. Tes terisolasi memverifikasi akses pemilik, penolakan akses lintas pengguna, dan penolakan tanda tangan yang diubah.
- Migrasi `093` menyiapkan jurnal privat dan transaksi handoff/cutback. Pada katalog terisolasi, percobaan ulang bersifat idempoten, guard menolak cutover saat sesi lokal berjalan, dan cutback menolak pemulihan saat ada perubahan native.
- Preflight memverifikasi kecocokan 39 objek BEAM, dua pemeriksaan login worker di MAIN, dan nol run aktif yang terlihat pada target tujuh jadwal. Verifikasi setelah aktivasi mengonfirmasi login langsung `coreanalytics_app`, 31 pointer native, dan sembilan koneksi aktif.
- Simulasi memindahkan 13 dataset, delapan pipeline, tiga chart, dan tujuh jadwal pada salinan katalog terisolasi. Uji menjaga revisi lama dan permissions, mempertahankan jadwal lokal nonaktif, dan mengembalikan katalog ke keadaan awal lewat rollback.
- Migrasi `091` terpasang setelah backup terverifikasi. Uji menolak aktivasi saat BEAM masih aktif, mengizinkan jadwal setelah bukti jadwal asal nonaktif, dan menolak kemajuan slot saat checkpoint kembali aktif.
- Pemeriksaan Spark membaca kedua rencana query dengan kebijakan batch dan hanya memeriksa agregat terhadap batas baris. Hasil bisnis tidak disimpan. Dua query lulus. Pengujian lease, penjadwalan, dan penulisan snapshot telah memakai fixture terisolasi.
- Kedua uji publikasi terisolasi lulus, dari penjadwalan hingga preview dan agregasi chart. Uji PostgreSQL memakai tabel sumber sintetis. Uji SQL Server memeriksa SQL yang dibentuk Spark dan memasukkan data sintetis pada pemanggilan JDBC.

## Handoff snapshot dan chart

- Migrasi `089` menautkan empat snapshot STORED yang cocok dengan metadata BEAM dan footer Parquet lokal. Snapshot impor hanya tersedia setelah revisi native terkait aktif. Hasil refresh native yang valid mengambil prioritas. Uji PostgreSQL membuktikan snapshot tetap di luar antrean dan perubahan versi koneksi membatalkan akses.
- Migrasi `090` menyiapkan tiga calon revisi chart dan akses native untuk satu output Parquet yang dipakai dua chart. Simulasi menguji akses melalui role aplikasi, versi pipeline historis, dan penolakan saat kebijakan baris diaktifkan. Kedua migrasi terpasang setelah backup terverifikasi.
- `--apply --refresh-stored-snapshots` memperbarui bukti snapshot pemilik melalui runner yang sama, tanpa bergantung pada respons Scheduler. Verifikasi metadata tabel dan koleksi lulus untuk 13 sumber impor tanpa mengambil baris bisnis. Eksekusi kedua query tersimpan pada data bisnis masih tertunda.
- Uji end-to-end PostgreSQL sintetis lulus dari jadwal dan query STORED hingga Spark, Parquet, preview, dan chart. Regresi 251 tes backend, 18 identitas, 38 frontend, 22 pembaca Parquet, 2 tes worker query, dan build frontend lulus. Pemeriksaan `--cutover` berhenti ketika status Scheduler BEAM belum dapat diverifikasi.

## Persiapan cutover sebelumnya

- Migrasi `088` dipasang pada PostgreSQL lokal setelah backup terverifikasi. View privat mendeteksi perubahan akses, benturan revisi, dan jadwal dengan target yang belum bisa dijalankan. Simulasi terisolasi mempertahankan versi pipeline historis, mengalihkan pin ke revisi native bila pin semula menunjuk versi terkini, dan membatalkan seluruh perubahan setelah pemeriksaan.
- Preflight menemukan delapan koneksi perlu rekey, 13 dataset dengan koneksi belum siap, dua SQL tersimpan belum teruji pada sumber asli, tujuh snapshot STORED menunggu pengalihan, dan tiga chart menunggu handoff katalog. Dua chart Parquet masih memerlukan pemeriksaan akses BEAM.
- Pembacaan langsung BEAM mengonfirmasi ketujuh jadwal masih aktif dan cocok dengan cakupan impor. Tujuh salinan lokal tetap nonaktif. Pembacaan ulang 39 objek serta pemeriksaan dua manifest Parquet lulus setelah percobaan ulang dan checkpoint terbaru tersimpan. Teks kedua SQL tersimpan cocok dengan BEAM.
- Regresi akhir lulus untuk 249 tes backend, 18 identitas, 38 frontend, 22 pembaca Parquet, dan 2 worker query. Build frontend dan registrasi route Flask lulus. Pemeriksaan PostgreSQL memakai role aplikasi melalui sesi administrator. Login langsung `coreanalytics_app` masih perlu diuji.

## Runtime SQL tersimpan

- Migrasi `087` menyiapkan rencana terstruktur untuk satu query PostgreSQL dan satu query SQL Server. Keduanya memakai worker STORED yang sama. Teks SQL asli tersimpan secara privat. Perubahan teks setelah lease diberikan membatalkan publikasi hasil.
- Uji PostgreSQL sintetis lulus dari jadwal hingga Spark, Parquet, preview, dan agregasi chart. SQL Server lulus uji kompilasi `TOP` dan pemeriksaan identitas database dengan fixture. Eksekusi SQL Server terhadap server dan kredensial bisnis masih tertunda.
- Pemasangan lokal dan 248 tes backend, 18 tes identitas, 38 tes frontend, 22 tes pembaca Parquet, 2 tes worker query, serta build frontend lulus. BEAM melaporkan `BEAM_SCHEDULE_METADATA_UNAVAILABLE` pada percobaan refresh. Kedua rencana disimpan dari definisi yang telah diverifikasi di checkpoint impor. Tujuh jadwal impor di PostgreSQL tetap nonaktif.

## Pekerjaan sebelumnya

- Migrasi `086` memasang gateway baca bertanda tangan untuk kedua chart impor. Pemeriksaan meliputi izin chart, pipeline, dataset sumber, dan koneksi, serta status PDP. Sebelum cutover, BEAM memeriksa ulang izin dan revisi sebelum dan sesudah agregasi.
- Runner menyimpan versi 2 pipeline sebagai revisi penghasil kedua artefak, terpisah dari versi terbaru pipeline. Pembaca Parquet mencocokkan skema dan jumlah baris saat pratinjau diminta.
- SQL sintetis, 246 tes backend, 18 tes identitas, 38 tes frontend, 22 tes pembaca Parquet, dan build frontend lulus. Uji sintetis Flask hingga pembaca Parquet menghasilkan agregasi yang diharapkan. Pemeriksaan PostgreSQL untuk kedua pemilik chart lulus melalui role aplikasi. Login langsung akun database `coreanalytics_app` dan trial UI dengan data bisnis masih tertunda.

- Migrasi `085` menyiapkan 6 revisi dataset DIRECT, 5 revisi dataset STORED, dan 8 revisi pipeline. Satu revisi pipeline historis ikut tersimpan dengan definisi yang kompatibel dengan runtime native. Penyimpanan kandidat mengikat UUID, versi asal, definisi, dan status verifikasi akses.
- Pemeriksaan SQL terisolasi menguji idempotensi, penolakan kandidat ketika sharing berubah, serta antrean dan publikasi snapshot untuk calon dataset STORED pada skenario simulasi. Validator aplikasi menerima 14 dokumen job yang disiapkan di PostgreSQL lokal.
- Pembacaan ulang BEAM pada 24 November 2026 berhasil. Bukti akses seluruh 19 kandidat dan kecocokan dua artefak Parquet tersimpan di PostgreSQL. Tujuh jadwal impor tersimpan nonaktif di PostgreSQL, sementara tujuh jadwal asal masih aktif di BEAM.

- Migrasi `082`, `083`, dan `084` terpasang pada PostgreSQL lokal setelah backup terverifikasi. Ketiganya menambahkan antrean dan pembacaan STORED, chart dari snapshot, serta refresh terjadwal.
- Uji sintetis menjalankan slot jadwal hingga pembacaan dan agregasi Parquet. Regresi Direct dengan PDP, 245 tes backend, 18 tes identitas, 38 tes frontend, dan build frontend lulus. Login worker dan pemeriksaan izin scheduler pada PostgreSQL lokal juga lulus. Pemeriksaan akses memakai role aplikasi melalui sesi administrator karena password login langsung aplikasi belum tersedia dalam sesi ini.
- `scripts/c1_studio_native_complete_one_pass.py` dan `scripts/c1_studio_beam_reconciliation.py` memverifikasi, mencadangkan, menerapkan dan memeriksa ulang checkpoint dalam satu runner.
- `voice-auth-backend/app/services/studio_native_beam_verification.py` mengambil metadata baca-saja, membandingkan akses, dan menormalisasi definisi serta riwayat terminal.
- Migrasi `080_c1_verified_beam_metadata.sql` dan `081_c1_verified_pipeline_history.sql` menyimpan checkpoint dan membuka pembacaan riwayat melalui gateway bertanda tangan.
- `SchedulerJobMonitor.tsx` menandai riwayat impor. Uji SQL memeriksa bahwa jadwal tetap nonaktif dan riwayat impor berada di luar antrean.
