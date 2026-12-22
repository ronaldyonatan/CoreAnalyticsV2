# Data Studio organisasi di Docker Desktop

## Masuk dan memilih organisasi

- Buka [Login lokal](http://localhost:8080/?core_view=login) lalu pilih **Manual Access**. Gunakan username untuk akun lama atau email kerja dan sandi pendaftaran untuk akun organisasi. **Voice Access** tetap memakai profil suara akun lama. Pengguna baru dapat memilih **Sign up** lalu mengaktifkan **Data Studio** dan **Dashboards** saat membuat organisasi.
- **Forgot Password** menerima username akun lama atau email organisasi. Untuk email organisasi, kode enam digit berlaku sepuluh menit dengan maksimal lima percobaan. Penggantian sandi mencabut seluruh sesi akun organisasi itu.
- Satu keanggotaan aktif membuka Lobby langsung. Jika ada beberapa, pilih kartu organisasi. Sebelum pilihan dibuat, sesi tidak memiliki organisasi aktif. Di Lobby, buka nama organisasi untuk berpindah, membuka pengaturan, membuat atau bergabung. Saat beralih dari Lobby akun lama, pilih **Organizations**, konfirmasi keluar lalu masukkan email.
- Tautan lama `/?core_view=organization` tetap membuka sesi organisasi yang masih aktif. Jika sesi berakhir, pengguna diarahkan ke halaman login utama. Akun dan hak akses platform serta organisasi tetap terpisah.
- Migrasi lokal 144 menambahkan penyimpanan kode pemulihan dan token sekali pakai dalam bentuk hash. Jalankan uji API dengan `docker --context desktop-linux exec -i coreanalyticsv2-voice-auth-1 python -B - < scripts/unified-studio/check-unified-login.py`. Uji Chrome menggunakan `node scripts/unified-studio/check-unified-login.cjs` memerlukan playwright-core. Uji ini menggunakan sesi simulasi dan tidak mengirim email.

## Tahap 6 · SaaS Admin

Masuk melalui `http://localhost:8080/?core_view=login` dengan akun utama CoreAnalytics, lalu pilih **Lobby → SaaS Admin**. Akses memerlukan akun aktif yang tidak terkunci dalam grup native `ADMIN` aktif dengan hak melihat Users serta melihat dan mengedit Groups & Access. Sesi organisasi saja tidak memberikan akses ini.

- Cari organisasi atau pilih filter **Peringatan kuota** dan **Belum siap / gagal**. Pilih baris untuk melihat aktivitas dan pemakaian. Anggota aktif dihitung per organisasi. Sesi berlaku belum kedaluwarsa dan tidak menunjukkan kehadiran pengguna secara langsung.
- Angka pekerjaan mencakup pekerjaan Studio yang diajukan dalam 24 jam terakhir dan berapa yang berstatus gagal. Angka antre dan berjalan mencakup seluruh pekerjaan dalam status itu saat diukur.
- Ukuran Studio menjumlahkan database PostgreSQL organisasi dan ruang disk volume Parquet serta audit. Berkas di luar ketiga komponen itu tidak dihitung. Tanda — berarti belum ada pengukuran lengkap. Total hanya mencakup organisasi yang terukur. CPU dan RAM mencerminkan beban layanan bersama.
- **Paket & kuota** mengisi batas awal Trial (5 anggota, 10 GiB), Team (25, 100 GiB), atau Enterprise (100, 1.000 GiB). Kedua batas bisa disesuaikan. Peringatan muncul mulai 80%. Kuota diterapkan tanpa penagihan otomatis. Organisasi tanpa perubahan paket memakai Trial. Riwayat menampilkan lima perubahan terakhir.

Migrasi lokal 141 berada di database kontrol. Agen lokal mengambil statistik sekitar satu menit sekali. Agen mencocokkan identitas database dengan organisasi sebelum menghitung aktivitas dan memasang volume secara baca-saja dalam container sementara tanpa jaringan untuk mengukur ruang. API tidak menerima soket Docker. Tampilan mengambil pembaruan setiap 30 detik saat tab terlihat. Jika waktu pengukuran lebih dari tiga menit, periksa agen dan Docker Desktop. Untuk menjalankan pengukuran langsung gunakan `python3 -B scripts/unified-studio/admin_metrics.py`.

Uji API lokal menggunakan `docker --context desktop-linux exec -i coreanalyticsv2-voice-auth-1 python -B - < scripts/unified-studio/check-admin.py`. Identitas disimulasikan di proses uji terpisah dan transaksi dibatalkan. Uji tampilan dengan Chrome dan `playwright-core` menggunakan `node scripts/unified-studio/check-admin-ui.cjs`. Respons API browser memakai data simulasi.

### Kuota organisasi di Docker lokal

- Owner dan Admin membuka **Lobby organisasi → lonceng Kuota** untuk melihat pemakaian. Indikator kuning muncul mulai 80% dan merah mulai 100%. Angka pada lonceng menunjukkan jumlah jenis peringatan saat ini. Peringatan kapasitas hilang saat penggunaan turun. Pekerjaan yang ditolak karena kapasitas ditampilkan selama 24 jam. Pembaruan tampilan setiap 30 detik mengikuti pengukuran storage sekitar satu menit sekali.
- **Notifikasi Owner** di **Lobby → Organisasi Saya** tersedia untuk Owner. Verifikasi alamat email akun dan Chat ID Telegram pribadi secara terpisah untuk setiap organisasi. Buka tautan bot dan tekan **Start** sebelum memasukkan Chat ID. Pilih **Kirim kode** lalu masukkan enam digit dalam sepuluh menit. Maksimal lima percobaan per kode. **Ulangi** membatalkan kode, dengan jeda satu menit untuk pengiriman berikutnya. **Putuskan** menghentikan kanal tersebut. Penonaktifan akun anggota atau perubahan peran dari Owner menghapus pengaturan organisasi itu.
- Worker lokal `data-alert-worker` memeriksa kuota sekitar setiap menit, termasuk saat Owner tidak login. Saat kanal aktif, pemakaian yang sudah mencapai ambang langsung memenuhi syarat pada pemeriksaan berikutnya. Peringatan kuning mulai 80% dan merah mulai 100% mengikuti setiap jenis kuota. Jika keduanya bermasalah, pesan merangkum keduanya. Status yang tetap tidak memicu pengiriman baru. Setelah pemakaian turun melewati ambang, kenaikan kembali memicu pesan lagi. Sampel storage yang hilang atau lebih lama dari tiga menit tidak dianggap sebagai pemulihan.
- Klik **Muat ulang** untuk melihat status kirim terakhir. Status terkirim menandakan penerimaan oleh SMTP atau Telegram. Untuk kegagalan sementara yang dipastikan belum terkirim, worker mencoba lagi setelah 1, 5, dan 15 menit. Jika hasil belum terkonfirmasi, worker tidak otomatis mengirim ulang pesan yang sama.
- Migrasi lokal 143 dan `CORE_LOCAL_QUOTA_ALERTS=YES_LOCAL_ONLY` digunakan oleh API dan worker Docker lokal. Dibutuhkan bot sistem yang dikonfigurasi di Groups & Access serta SMTP dengan TLS di konfigurasi privat aplikasi. Jika versi bot berubah, verifikasi ulang Telegram. Verifikasi dan peringatan dari aplikasi lokal menggunakan tujuan asli yang diaktifkan Owner. Skrip uji `check-quota-delivery.py` menggunakan transport simulasi dan membatalkan transaksi sesudah pengujian.
- Migrasi lokal 142 memeriksa anggota aktif, termasuk Owner, saat menambah pengguna, menerima undangan, menyetujui permintaan dan mengaktifkan kembali pengguna. Undangan yang belum diterima tidak mencadangkan kursi. Jika penuh, kosongkan kursi dengan menonaktifkan anggota atau naikkan paket di **SaaS Admin → Paket & kuota**. Penurunan paket tidak menonaktifkan pengguna yang sudah ada.
- Untuk Studio organisasi dengan worker bersama, batas storage dibaca dari paket saat worker diluncurkan. Perubahan paket berlaku untuk pekerjaan berikutnya. Worker memeriksa ukuran database Studio serta blok disk Parquet dan audit sebelum menjalankan pipeline dan sebelum menerbitkan hasil. Penulisan pipeline dan Forensics bergantian per organisasi. Jendela incremental memerlukan ruang untuk snapshot gabungan. Jika hasil terlalu besar, worker menolak penerbitan dan mempertahankan versi lama. Kode kegagalan pipeline adalah `STORAGE_QUOTA`.
- Ini batas penerbitan data aplikasi. File sementara selama pemrosesan dapat memakai ruang tambahan. Penyimpanan metadata PostgreSQL untuk sesi, log dan pemeliharaan tetap bisa bertambah. Pemeriksaan awal di API untuk pembuatan objek dan refresh menggunakan pengukuran terakhir. Pembacaan data lama, pembatalan pekerjaan dan pengelolaan akun tetap tersedia. Instalasi dedicated lama di luar pool tidak menjalankan pemeriksaan worker ini.

Pengujian dari direktori proyek dengan Docker Desktop lokal

```sh
python3 -B scripts/unified-studio/check-quotas.py
python3 -B scripts/unified-studio/check-storage.py
python3 -B scripts/unified-studio/check-scheduler.py --workers
docker --context desktop-linux exec -i coreanalyticsv2-voice-auth-1 python -B - < scripts/unified-studio/check-quota-api.py
docker --context desktop-linux exec -i coreanalyticsv2-voice-auth-1 python -B - < scripts/unified-studio/check-quota-delivery.py
```

## Data Studio terpadu

Organisasi lokal yang sudah memiliki instance membuka form native yang sama dengan Data Studio utama. Gunakan akun organisasi untuk masuk, lalu pilih **Data Studio**. Hak menu berasal dari **Groups & Access** di organisasi aktif. Akses ke masing-masing objek tetap mengikuti kepemilikan dan sharing di Studio.

**Uji dengan sumber data lokal**

1. Administrator lokal dapat menjalankan `python3 -B scripts/unified-studio/example.py <slot-uuid>` untuk menyiapkan PostgreSQL terpisah berisi tiga transaksi fiktif. Perintah menampilkan IP privat dan lokasi berkas kata sandi. Tidak ada port yang dipublikasikan. Jalankan saat tidak ada pekerjaan aktif karena penerapan ulang dapat memulai ulang worker.
2. Di Connections, pilih **New connection → PostgreSQL**. Masukkan IP yang tercetak, port `5432`, database `example`, username `example_reader`, dan kata sandi dari berkas lokal. Gunakan pengaturan tanpa TLS hanya untuk contoh di jaringan privat ini. Simpan, uji, lalu aktifkan koneksi.
3. Di Datasets pilih tabel `public.sales`, gunakan mode **Stored**, lalu tunggu sampai refresh berhasil. Di Analyze pilih `branch` sebagai baris dan `SUM(amount)` sebagai nilai. Total Jakarta 600, Surabaya 400, keseluruhan 1.000. Kunci untuk uji Forensics adalah `id` dan kolom tanggalnya `sale_date`.
4. Simpan grafik ke Chart Library, gunakan di Dashboard Designer, lalu terbitkan ke Dashboard Library. Cek hasil melalui akun organisasi yang berhak.

**Pemasangan di Docker Desktop pengembangan yang sudah memiliki stack native, migrasi 133–139, dan override lokal**

```sh
bash scripts/presentation-local.sh --api
bash scripts/presentation-local.sh --ui
bash scripts/unified-studio/apply-local.sh
python3 -B scripts/unified-studio/agent.py
```

**Pendaftaran otomatis**

Pemasangan agen cukup sekali per Mac. Setiap transaksi pendaftaran organisasi baru memesan satu ID di `ca_saas.studio_instance` dengan `deployment=shared`. Pendaftaran yang dibatalkan ikut membatalkan pemesanan. Hak untuk membuka menu tetap mengikuti modul yang dipilih dan hak grup pengguna.

Agen macOS `local.coreanalytics.studio-provisioner` berjalan sebagai pengguna yang sedang login dan memeriksa antrean setiap lima detik. Agen hanya mengakses Docker Desktop melalui konteks `desktop-linux` lokal. Server web tidak memiliki akses ke Docker socket. Proses berurutan mengikat database ke ID organisasi dan memeriksa status container, akses database melalui TLS, reader dan koneksi gateway sebelum mengaktifkan instance.

**Arsitektur tahap 5A–5E**

- Database kontrol tetap menyimpan akun, organisasi, grup dan antrean. Server PostgreSQL Data Studio berjalan terpisah sebagai `ca-studio-shared-postgres-1`. Setiap organisasi mendapat database `studio_<slot>` dan empat akun PostgreSQL tersendiri untuk API, worker, Scheduler dan sinkronisasi direktori. Slot berupa UUID internal tanpa tanda hubung. Hak CONNECT untuk PUBLIC dicabut dari database tenant. Pengujian mencakup koneksi TLS memakai akun organisasi A ke database B dan sebaliknya.
- Gateway memvalidasi sesi, organisasi aktif dan identitas pengguna sebelum memanggil `ca-studio-shared-api-1`. API memeriksa kunci internal dan pasangan slot dengan organisasi. Proses Python untuk tenant aktif memakai konfigurasi tetap serta pool tersendiri, paling banyak empat koneksi pool API per proses. Koneksi sinkronisasi direktori dibuat terpisah. Runtime yang tidak digunakan selama 90 detik dilepas saat pemeriksaan berkala. Maksimal empat runtime tenant aktif. Saat keempatnya sibuk, permintaan tenant kelima dapat menerima HTTP 503 sampai kapasitas tersedia.
- Data Studio mode shared memakai tiga container tetap untuk PostgreSQL, API dan Scheduler. Setiap organisasi memiliki nol container khusus yang harus terus hidup. Di luar layanan platform dan sumber uji, ada tambahan hingga enam worker sementara serta empat reader aktif. Angka ini tidak mencakup container singkat saat pendaftaran atau pemeriksaan konfigurasi. PostgreSQL lokal memakai batas 100 koneksi server dan 28 per database tenant. Kapasitas aktual bergantung pada beban kerja dan belum diuji untuk skala produksi.
- API bersama bergabung ke jaringan privat masing-masing organisasi. Worker dan reader tetap memakai kunci dan volume masing-masing. API menghubungi reader melalui nama DNS khusus slot. API memiliki akses baca ke direktori progres terpisah dan akses tulis ke direktori sinyal kebutuhan reader. File konfigurasi dan kunci seluruh organisasi hanya boleh diakses komponen tepercaya.
- Untuk memindah katalog khusus yang benar-benar kosong, gunakan `python3 -B scripts/unified-studio/move-empty.py <slot-uuid>` saat tidak ada aktivitas. Skrip memeriksa tabel dan volume, menyimpan compose lama, lalu menghentikan API dan database lama tanpa menghapus volumenya. Katalog yang sudah berisi data tetap di mode dedicated. Jangan melakukan perpindahan balik setelah ada perubahan data tanpa rekonsiliasi terlebih dahulu.

**Scheduler bersama di Docker lokal**

Satu container `ca-studio-shared-scheduler-1` memeriksa jadwal dataset dan pipeline di jaringan SQL internal. Saat organisasi baru siap, agen memperbarui daftar organisasi aktif. Agen memeriksa daftar lagi setiap 30 detik. Hanya organisasi berstatus `ready` dalam mode `shared` yang ikut. Akun `scheduler_<slot>` terhubung melalui TLS ke database sendiri dan memanggil `public.studio_poll` dengan ID organisasi yang sesuai. Scheduler tidak mendapat kunci API, kredensial sumber data, volume Parquet, ataupun akses Docker.

Scheduler memeriksa hingga empat organisasi sekaligus, dengan maksimal sepuluh jadwal per giliran. Setelah antrean habis, pemeriksaan berikutnya dimulai sekitar delapan detik kemudian. Jika satu koneksi gagal, Scheduler mencoba lagi setelah 5 sampai 80 detik. Log `SHARED_SCHEDULER_RETRY` berisi delapan karakter awal slot. Status Docker `healthy` menunjukkan bahwa proses pemeriksa aktif. Cek History untuk hasil pekerjaan.

Fungsi bawaan `ca_studio.c1_native_schedule_tick()` mengunci jadwal jatuh tempo dan mencatat pekerjaan, riwayat pengiriman serta waktu berikutnya dalam satu transaksi. Antrean `ca_studio.job_run` tetap berada di database organisasi dan dibaca worker sementara yang terikat ke organisasi tersebut. Jadwal yang tertinggal mengikuti perhitungan waktu berikutnya dari fungsi bawaan. Tidak ada pemutaran ulang semua interval yang terlewat. Scheduler khusus mode dedicated dan sistem native tetap berjalan sendiri.

**Pool worker lokal tahap 5D**

Agen lokal membaca permintaan dari Scheduler setiap tiga detik. Setiap permintaan hanya berisi slot dan jenis worker. Agen memeriksa kembali status organisasi di database kontrol lalu menjalankan layanan dari profil Compose `pool`. Aplikasi web, Scheduler dan worker tidak memiliki akses ke Docker socket. Pastikan agen dan Docker Desktop aktif. Jika agen berhenti, pekerjaan baru tetap di antrean dan dapat diambil setelah agen aktif kembali.

- Maksimal dua worker Spark/ingest, dua worker Forensics dan dua worker Data Health berjalan bersamaan. Setiap organisasi dapat memakai satu worker per jenis. Agen memberikan giliran terlebih dahulu kepada organisasi yang paling lama menunggu sejak giliran sebelumnya.
- Tiap giliran memakai container sementara dengan jaringan privat, kredensial dan volume milik satu organisasi. Worker memeriksa database, akun PostgreSQL, slot dan organisasi sebelum mengambil pekerjaan. Container berakhir setelah satu giliran. Waktu mulai pekerjaan mencakup waktu menunggu pemeriksaan berkala, ketersediaan kapasitas dan waktu memulai container.
- Worker Spark juga menangani pemulihan lease kedaluwarsa dan jadwal Forensics mingguan. Jika organisasi memiliki dataset tersimpan, worker Forensics sesekali dijalankan untuk memperbarui status kesiapan yang diperlukan saat aktivasi. Pemeriksaan status Docker Scheduler saja tidak menjamin worker menyelesaikan pekerjaan. Periksa riwayat eksekusi di Studio.
- Saat migrasi dari 5C, hentikan dahulu penambahan pekerjaan dan tunggu antrean kosong. Skrip memeriksa ketiga konfigurasi worker dan menolak peralihan jika mendeteksi pekerjaan aktif. Container lama dihentikan. Volume dan riwayat dipertahankan.

**Pool reader lokal tahap 5E**

Reader Parquet dan Data Health menggunakan satu container sementara untuk setiap organisasi yang sedang membaca data. Pratinjau, agregasi grafik, analisis Pivot, detail duplikat, perbandingan historis dan pembacaan audit memakai rute internal yang sama seperti sebelumnya. API per organisasi memeriksa token dan meneruskan permintaan melalui alamat loopback. Hanya nama slot, penanda permintaan aktif dan waktu akses yang dicatat di direktori `reader-demand`. Kueri dan hasil data tidak ditulis di sana.

Agen macOS memeriksa penugasan `shared` berstatus `ready` sebelum membuka reader. Setiap reader berada di jaringan privat organisasinya dengan token tersendiri, volume Parquet baca-saja, dan akses ke volume audit untuk penguncian berkas. Cache Data Health hanya digunakan dalam container tersebut. Ketika tidak ada permintaan selama 90 detik, agen menghentikan container tanpa menghapus volume. Agen juga dapat melepas reader yang paling lama tidak digunakan saat empat slot terisi. Permintaan pertama menunggu startup hingga sekitar 12 detik. Bila keempat reader tetap sibuk atau agen berhenti, permintaan dapat menerima 503. Hentikan agen hanya saat tidak ada pekerjaan atau sesi aktif.

Untuk meningkatkan instalasi Docker Desktop tahap 5D, jalankan `python3 -B scripts/unified-studio/shared.py --readers-only` lalu `python3 -B scripts/unified-studio/agent.py`. Perintah pertama memperbarui API bersama dan menguji konfigurasi sebelum menghentikan kedua reader lama setiap organisasi. PostgreSQL dan Scheduler tetap aktif. Container lama yang berhenti dapat muncul sebagai orphan saat Compose membaca profil baru. Jangan menghapus volume organisasi.

Selama persiapan, Lobby memperbarui status otomatis setiap tiga detik. Pengguna dapat memakai menu lainnya. Saat ada kegagalan, sistem mengulang dengan ID dan volume yang sama. Jeda percobaan bertambah dari 10 detik hingga lima menit. Jika Docker berhenti atau pengguna logout dari Mac, pekerjaan tersimpan dan dapat dilanjutkan setelah Docker Desktop dan agen aktif kembali.

- Status agen bisa dilihat dengan `launchctl print gui/$(id -u)/local.coreanalytics.studio-provisioner`.
- Log lokal berada di `.release-backups/unified-local/provision.log`.
- Periksa antrean dengan `SELECT tenant,slot,deployment,state,attempts,next_attempt FROM ca_saas.studio_instance` di PostgreSQL kontrol lokal.
- Untuk menghentikan otomatisasi dan menghapus agen dari akun Mac, jalankan `python3 -B scripts/unified-studio/agent.py --remove`. Instance yang sudah dibuat tetap ada.
- `python3 -B scripts/unified-studio/local.py --existing` hanya untuk organisasi lama dengan katalog kosong. Katalog lama yang sudah berisi data tetap memakai alur sebelumnya. Belum ada konversi otomatis.

Untuk memuat ulang aplikasi satu instance gunakan `python3 -B scripts/unified-studio/local.py --update <slot-uuid>`. Pembaruan image tidak menerapkan migrasi baru di database instance yang sudah aktif.

**Isolasi**

Sesi, keanggotaan, dan grup berada di database kontrol. Gateway mengecek organisasi dan akun untuk setiap permintaan. Tiap instance menggunakan database, kunci, jaringan internal, volume Parquet, audit dan antrean pekerjaan tersendiri. Salinan skema awal hanya mengambil struktur dan definisi menu. Jangan menghapus atau membagikan direktori `.release-backups/unified-local` karena berisi kunci dan konfigurasi lokal. Jangan memakai ulang slot organisasi lain.

Secara default sumber eksternal tidak dihubungkan. Hanya IP sumber khusus organisasi di jaringan internal yang boleh masuk ke `sources.txt` dalam direktori `unified<slot tanpa tanda hubung>`. Untuk mengizinkan penyimpanan SQL Server, administrator juga harus menyiapkan `sql-query.json` berisi `connection_id` dan `execution_login` baca-saja milik organisasi itu, lalu menjalankan `--update`. Password koneksi diisi di Connections. Pemeriksaan hak SQL Server tetap berlaku. Pengujian lokal menggunakan PostgreSQL. Data dan akun sistem utama tetap terpisah.

**Regresi**

Jalankan `python3 -B scripts/unified-studio/check-readers.py` untuk menguji dua organisasi sementara dengan ID eksekusi yang sama dan isi Parquet berbeda. Uji mencakup pratinjau, agregasi grafik, Pivot, detail duplikat, token salah dan pelepasan otomatis dengan waktu tunggu yang dipersingkat.

Jalankan `python3 -B scripts/unified-studio/check-scheduler.py` untuk menguji trigger pendaftaran, pemilihan organisasi yang siap, isolasi, pemeriksaan serentak, rollback, kegagalan satu koneksi dan pemulihan setelah restart. Tes memakai dua database sintetis dalam satu PostgreSQL sementara dengan tmpfs di Docker lokal. Tes berakhir saat pekerjaan masuk antrean tanpa menjalankan Spark.

Tambahkan `--workers` untuk menjalankan dua pekerjaan Spark berbarengan di jaringan privat terpisah, memeriksa isi file Parquet, dan menguji worker Forensics serta Data Health tanpa pekerjaan. Skrip membaca struktur skema dan konfigurasi dasar dari Docker lokal lalu membuat data uji sementara.

Uji pendaftaran dengan `python3 -B scripts/unified-studio/check-signup.py /private/tmp/qa-directory-baru`. Pengujian membuat dua akun simulasi beserta dua instance lokal. Kredensial uji hanya tersimpan di direktori privat yang ditentukan. Pengujian ini menahan slot cadangan sampai kedua pendaftaran selesai agar jalur tanpa cadangan ikut diuji. Setelah mengisi dataset contoh di akun pertama dan memastikan akun kedua masih kosong, uji isolasi dengan `python3 -B scripts/unified-studio/check-shared.py /path/alpha.json /path/beta.json`. Bersihkan data uji setelah verifikasi.

Gunakan dua akun QA lokal berdomain example.org dengan organisasi berbeda. Siapkan berkas JSON privat masing-masing berisi `email`, `password`, dan `slug`. Akun pertama perlu dataset tersimpan, pipeline, chart, dan dashboard.

```sh
STUDIO_LOCAL_TEST=/path/alpha.json node voice-dashboard/scripts/test-signup-preview.mjs --unified
python3 -B scripts/unified-studio/check-isolation.py /path/alpha.json /path/beta.json
```

## Alur sebelumnya untuk katalog organisasi yang belum dipindahkan

1. Buka **Lobby → Data Studio → Connections**, beri nama sumber CSV dan simpan.
2. Klik **Dataset baru**, beri nama, lalu pilih **Gunakan contoh CSV** atau unggah berkas. Klik **Impor ke Parquet**.
3. Klik **Pipeline baru**. Untuk contoh CSV, kelompokkan berdasarkan Branch dan jumlahkan Revenue. Klik **Simpan & jalankan**. Total Jakarta 900000, Surabaya 700000 dan Semarang 505000.
4. Di Datasets, buka **Impor versi baru** untuk mengganti seluruh isi dataset. Versi lama tetap tersimpan. Nama, urutan dan tipe kolom harus tetap sama.
5. Jalankan ulang pipeline untuk memakai dataset terbaru. Pilih **Riwayat versi** untuk memeriksa keluaran sebelumnya.

Owner dan Admin dapat mengelola semua objek. Anggota grup dapat melihat dan membuat objek pada menu yang diberikan. Membuat atau memperbarui dataset memerlukan Connections dan Datasets. Menjalankan pipeline memerlukan Datasets dan ETL & Pipelines. Hak baca Datasets saja cukup untuk melihat pratinjau dan riwayat. Model ini berlaku untuk semua objek dalam menu organisasi, tanpa aturan akses per baris.

## Penyimpanan lokal

Migrasi 136–138 dipanggil oleh `bash scripts/presentation-local.sh --organizations` sesudah 133–135. Schema v3 menyimpan koneksi, definisi dataset dan pipeline di `studio_asset`, serta versi di `studio_snapshot`. Sesi aktif menentukan organisasi. Katalog memakai fungsi `ca_saas.local_studio`. File di volume Docker `organization-parquet` dipisahkan dalam direktori UUID organisasi dengan nama UUID versi. Direktori baru dibuat ketika versi pertama diterbitkan. Cadangkan database dan volume sebagai satu kesatuan.

Impor berjalan sinkron. Batas CSV 4 MiB, UTF-8, pemisah koma, maksimum 100 kolom dan 100.000 baris. Tipe diinferensikan sehingga kode numerik dengan nol di depan bisa berubah. Batas tabel Arrow 16 MiB. Pratinjau memuat 20 baris pertama. Pembaruan selalu berupa satu versi lengkap. Incremental refresh, retensi otomatis dan kanvas Spark native belum terhubung. Jangan menghapus versi lama hanya berdasarkan usia file. Jika proses berhenti sebelum commit, periksa file yang belum terdaftar terhadap katalog dan pekerjaan aktif sebelum pembersihan.

## Fitur tahap 3E

Schema v4 menambahkan `studio_plan` dan `studio_run`. Worker `organization-studio-worker` memakai role pipeline dan berbagi volume Parquet organisasi. Worker memeriksa organisasi, status anggota, dan izin pembuat saat mengambil serta menyelesaikan pekerjaan. Pekerjaan yang belum selesai setelah lima menit ditandai gagal saat worker memeriksa antrean berikutnya. Hasil dari versi sumber yang sudah berubah ditolak. Bila Docker tidak aktif, jadwal yang terlewat digabung menjadi satu eksekusi pada pemeriksaan berikutnya.

- **Spark Designer** memakai akses ETL & Pipelines dan Datasets. Pilih dataset, filter kesamaan opsional, kolom pengelompokan dan fungsi SUM, COUNT, AVG, MIN atau MAX. Spark lokal memproses Parquet. Buka hasil dari riwayat atau ETL & Pipelines. Desain tahap ini berupa alur linear. Buat pipeline baru untuk definisi berbeda.
- **Scheduler** memerlukan akses tambahan Scheduler. Pilih pipeline, impor tabel SQL lengkap atau pemeriksaan Forensics. Jadwal harian dan mingguan memakai WIB. Jeda menghentikan pemicu berikutnya. Pekerjaan yang sudah masuk antrean tetap diproses. Jalankan sekarang dapat dipakai saat jeda. CSV hanya bisa diperbarui dengan unggah ulang.
- **Data Forensics** memerlukan izin Data Forensics dan menu sumber. Untuk CSV contoh, pilih Branch bersama Quarter sebagai kunci. Coba juga Branch saja untuk melihat kunci ganda. Perbandingan memakai dua versi terbitan terbaru. Satu versi menjadi acuan pertama. Kunci kosong atau ganda menghentikan perbandingan. Contoh dibatasi sepuluh baris dan lima kolom perubahan per baris. Status tinjauan dicatat per pekerjaan. Tinjauan ini tidak menahan atau membatalkan publikasi.
- **Chart Library** memerlukan akses Chart Library dan menu sumber. Pilih dataset atau hasil pipeline lalu tentukan kategori dan nilai. Tersedia bar, line, area dan pie. Grafik dihitung ulang dari versi terbaru saat dibuka atau dimuat ulang. Maksimal 40 kategori ditampilkan. Grafik hanya tersedia dalam organisasi ini.
- Riwayat di antarmuka memakai 100 pekerjaan terbaru yang dapat dilihat pengguna di organisasi. Daftar ini tidak menghapus metadata atau file lama.

## Sumber SQL opsional

Tanpa konfigurasi tambahan, organisasi baru hanya melihat CSV. Variabel Compose lokal `CORE_LOCAL_ORG_SQL` berisi JSON dengan UUID organisasi dari registry sebagai kunci. Contoh format berikut memakai alamat dokumentasi.

```json
{
  "00000000-0000-4000-8000-000000000001": [
    {"kind":"postgresql","ip":"192.0.2.10","database":"sample"},
    {"kind":"sqlserver","ip":"192.0.2.11","database":"sample"}
  ]
}
```

Gunakan hanya sumber uji yang disetujui, port standar, TLS terverifikasi dan akun baca-saja dengan akses terbatas ke organisasi tersebut. Kredensial dimasukkan melalui Connections. Jangan memasukkan sandi ke JSON. Izin jaringan dan kebijakan TLS konektor tetap berlaku. Perubahan konfigurasi memerlukan pembuatan ulang layanan voice-auth lokal dengan overlay Compose yang sama. Impor SQL menerima nama schema dan tabel sederhana. Query bebas belum didukung.

## Tahap 3F · Dashboard Designer dan Dashboard Library

1. Di **Data Studio → Chart Library**, buat grafik dari dataset atau keluaran pipeline organisasi aktif. Contoh untuk CSV cabang memakai Branch dan jumlah Revenue.
2. Buka **Data Studio → Dashboard Designer → Dashboard baru**. Pilih **Chart Library**, klik **＋** di samping grafik, sesuaikan ukuran dan posisi, lalu isi nama dashboard dan klik **Simpan dashboard**.
3. Klik **Terbitkan** di daftar Designer. Semua anggota organisasi dengan izin **Dashboards → Dashboard Library** dapat melihat hasil grafik dan menelusuri tingkat detail yang diterbitkan. Periksa dulu kolom yang bisa ditelusuri.
4. Kembali ke **Lobby → Dashboards**. Klik **Buka** untuk melihat dashboard. Grafik membaca versi Parquet terbaru dari sumber yang dipilih ketika dashboard dibuka atau saat pengguna memilih **Muat ulang data**.
5. Mengedit draf tidak mengganti tata letak di Library sampai **Terbitkan perubahan** dipilih. **Tarik publikasi** mengeluarkan dashboard dari Library dan mempertahankan draf. **Arsipkan** juga menghapusnya dari daftar aktif Designer.

Pembuat draf dan admin organisasi dapat mengedit melalui Dashboard Designer. Untuk memakai grafik, anggota grup perlu akses Chart Library beserta menu sumber data terkait. Izin Dashboard Library saja tidak memberikan izin ke editor, data mentah, atau grafik lain. Belum ada pembagian per dashboard. Organisasi dengan modul Data Studio saja dapat membuat draf.

Migrasi 138 memasang tabel `dashboard` dan `dashboard_chart` di schema v5 setiap organisasi lokal. Referensi grafik dilindungi selama dipakai draf aktif atau versi terbit. Saat ada penyuntingan bersamaan, aplikasi menolak penyimpanan dengan versi lama. Buka ulang sebelum melanjutkan. Editor dan penampil memakai komponen Dashboard Designer yang sama dengan aplikasi utama. Katalog organisasi memakai sesi dan API organisasi lokal. Panel khusus laporan legacy tidak diimpor.

## Tahap 4 · Unified CoreAnalytics

Login organisasi menggunakan tampilan Login Portal dengan email dan kata sandi. Lobby, Data Universe, tema, pilihan bahasa, jendela folder, daftar dashboard, editor dashboard dan komponen grafik memakai komponen bersama dengan aplikasi utama. Untuk berganti organisasi, kembali ke Lobby dan pilih nama organisasi di atas. Menu mengikuti izin keanggotaan aktif.

### Analyze

1. Buka **Data Studio → Datasets** atau **ETL & Pipelines**, pilih objek yang sudah memiliki Parquet. Pilih versi pada **Riwayat versi**, lalu klik **Analyze**.
2. Buka **Pivot Table**. Pada contoh CSV pilih Branch untuk baris dan jumlah Revenue untuk nilai. Total semua cabang 2.105.000. Coba layar penuh, geser pembatas grafik, dan ubah jenis grafik.
3. Klik **Simpan**. Di **Tersimpan**, buka kembali analisis atau bagikan kepada anggota yang memiliki akses ke sumber di organisasi ini. Penerima hanya dapat membaca dan menyimpan salinan. Hak baca diperiksa kembali pada setiap permintaan.
4. Untuk menampilkan grafik pada dashboard, buat melalui **Chart Library**. Tombol pembuatan chart langsung dari pivot masih khusus katalog native.

Migrasi lokal 139 membuat tabel `analysis_view` di setiap schema organisasi (v6). Yang disimpan adalah konfigurasi tampilan, termasuk filter, dan daftar penerima. Hasil baris tidak disalin ke tabel ini. Saat dibuka, konfigurasi diterapkan ke versi Parquet yang sedang dipilih. Perintah organisasi selalu melewati `/voice-api/api/local-org/`. Backend memeriksa sesi, identitas, organisasi, izin menu, sumber dan versi. Pembaca lokal hanya menerima file yang dipilih server. Build lokal `bash scripts/presentation-local.sh --api` menggunakan runtime DuckDB dari image lokal amd64 `coreanalytics-historical-reader:channel-local`. Migrasi ada dalam opsi `--organizations`.

Beberapa formulir pengelolaan data dan anggota masih khusus organisasi. Login suara, OTP, notifikasi native, Workspace, EA, Project Management dan Executive Briefing belum terhubung ke data organisasi. Aplikasi tidak mengambil isi modul tersebut dari akun lama.

## Uji regresi lokal

- `python3 scripts/test-local-organizations.py` menguji isolasi, akses grup, dua sesi bersamaan dan pembaruan versi.
- `node voice-dashboard/scripts/test-signup-preview.mjs --organizations` menguji UI desktop dan ponsel di Chrome.
- `python3 scripts/test-local-studio-tools.py` menguji Spark, jadwal nyata, Forensics, hak akses dan grafik. Biarkan worker aktif selama tes.
- `python3 scripts/test-local-organization-dashboards.py` menguji datasheet, pivot, penyimpanan dan pencabutan akses analisis, publikasi, pembacaan agregat dan pembatasan antarorganisasi.
- Empat uji di atas membuat organisasi dan akun simulasi dengan akhiran unik yang dicetak di terminal. Jalankan hanya di lingkungan pengembangan.
- `bash scripts/test-organization-source-local.sh` menjalankan sumber PostgreSQL sementara dengan TLS dan menghentikannya setelah pengujian.
