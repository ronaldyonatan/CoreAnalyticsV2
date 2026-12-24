# PT Nitrasanata Dharma Tbk di CoreAnalytics 1.4.0

## Cara masuk

- Admin internal menggunakan [login utama](https://coreanalytics.jec.co.id/?core_view=login&mode=manual) dengan username `ronald`. Pilih **SaaS Admin → PT Nitrasanata Dharma Tbk → Masuk organisasi**. Untuk kembali, pilih **Lobby utama** pada daftar organisasi.
- Di Lobby PT, gunakan **Groups & Access** untuk menentukan menu, lalu **Users → Create User** untuk membuat akun atas persetujuan admin. Gunakan alamat kerja dengan domain persis `jec.co.id`. Sampaikan sandi sementara lewat saluran privat yang disetujui. Sandi ditampilkan sekali, berlaku 24 jam dan harus diganti saat pertama masuk.
- Anggota membuka [login utama](https://coreanalytics.jec.co.id/?core_view=login&mode=manual) dan memasukkan email kerja lengkap `@jec.co.id` pada **Manual Access**. Pastikan tulisan **PT Nitrasanata Dharma Tbk** muncul. Saat pertama masuk, ganti sandi sementara dengan sandi pribadi sepanjang 12–128 karakter. Setelah itu, gunakan sandi pribadi. [Tautan khusus PT](https://coreanalytics.jec.co.id/?core_view=login&mode=manual&tenant=nitrasanata-dharma) juga tetap tersedia.
- Jika sedang masuk sebagai admin internal, keluar dulu atau buka jendela privat untuk menggunakan akun anggota. Email anggota hanya dikirim ke layanan PT. Penolakan sandi PT tidak diteruskan ke layanan internal. Hak akses anggota mengikuti grup yang ditetapkan. Menonaktifkan anggota mencabut sesinya.
- Belum ada Owner. Pendaftaran publik, undangan pembuatan akun lewat email dan pemulihan sandi mandiri untuk anggota belum diaktifkan. Domain dibatasi saat pembuatan akun. Kepemilikan kotak surat belum diverifikasi otomatis.

## Akun dan navigasi di Lobby PT

**My Account** tersedia di Lobby PT. Gunakan pemilih organisasi di kanan atas untuk membuka **My organization** atau **Manage organization**. Anggota dapat mengganti foto profil dan sandi PT di **My Account**. Masukkan sandi saat ini dan sandi baru sepanjang 12–128 karakter, lalu masuk kembali. Admin internal mengelola sandi dan pengaturan suara dari Lobby utama.

Layar penggantian sandi sementara mengikuti tema aktif. Perjalanan dari Lobby ke Data Studio dan kembali menggunakan animasi yang sama dengan instalasi utama. Tema statis dan pengaturan perangkat untuk mengurangi gerakan menonaktifkan animasi ini.

## Delegasi admin PT

Pemasangan pembaruan tidak mengubah keanggotaan atau izin grup. Nama grup `ADMIN` tidak otomatis memberikan izin administrasi.

1. Masuk sebagai admin internal `ronald`. Buka **SaaS Admin → PT Nitrasanata Dharma Tbk → Masuk organisasi → Groups & access**.
2. Buat grup khusus atau buka grup yang sudah ada. Periksa semua anggotanya sebelum menyimpan. Semua anggota grup mendapat izin yang dicentang.
3. Pada **PT administration**, centang **Users** untuk membuat, mengubah dan menonaktifkan akun anggota. Centang **Groups & Access** untuk mengelola grup biasa dan membagikan akses menu. Untuk admin yang menjalankan kedua tugas, centang keduanya.
4. Centang menu bisnis yang diperlukan admin PT, pilih anggota, lalu klik **Save access**. Izin efektif adalah gabungan seluruh grup anggota tersebut. Segarkan Lobby anggota untuk melihat perubahan.
5. Untuk mencabut delegasi, hapus centang administrasi atau keluarkan anggota dari grup. Periksa juga grup lain yang memberikan izin yang sama. Server memeriksa ulang izin pada setiap permintaan.

Admin PT dapat membagikan menu bisnis yang ia miliki kepada anggota lain dalam PT yang sama. Akun sendiri, pengelola lain, pengguna dengan izin di luar cakupannya dan grup yang melibatkan akun tersebut dilindungi. Hanya admin internal yang dapat mengangkat admin PT. Izin administrasi tidak memberikan akses ke SaaS Admin, Lobby utama, atau instalasi organisasi lain.

## Fitur organisasi, Workspace dan undangan

Di Lobby utama, **ronald → SaaS Admin → PT Nitrasanata Dharma Tbk → Organization features** menentukan batas fitur bisnis PT. Pilih fitur lalu klik **Save features**. Penonaktifan menangguhkan pemberian akses yang tersimpan. Mengaktifkan kembali fitur memulihkan pemberian tersebut. Selama fitur dinonaktifkan, grup yang berisi izin itu dikunci untuk mencegah pemberian akses secara tidak sengaja. Pengaturan ini khusus untuk PT yang dipasangkan. Keanggotaan dan hak admin diatur terpisah di **Groups & Access**.

Di Lobby PT, buka **Groups & Access** dan centang izin sesuai kebutuhan. Izin dari beberapa grup bisa digabung.

| Kebutuhan | Izin yang perlu dimiliki |
| --- | --- |
| Tugas lintas proyek | Workspace, Enterprise Architecture |
| Menyusun materi pribadi | Workspace, Presentation Designer |
| Memilih grafik tersimpan | Tambahkan Chart Library serta akses ke grafik dan data sumber |
| Menautkan versi slide ke rapat | Enterprise Architecture, Meeting Presentation, Workspace, Presentation Designer |
| Memutar versi yang ditautkan | Enterprise Architecture, Meeting Presentation |
| Mengirim undangan ke alamat @jec.co.id termasuk yang belum terdaftar | Enterprise Architecture, Email Invitations |
| Mengirim undangan kepada tamu di luar domain | Tambahkan External Guests |

Gunakan **Workspace → Presentation Designer** untuk membuat dan menyimpan slide. Di **Enterprise Architecture → Project Management**, pilih proyek dan buat rapat. Pada langkah materi, klik **Pilih atau buat presentasi**. Pilih versi tersimpan. Perubahan berikutnya di Designer tidak mengubah versi rapat secara otomatis.

Di langkah peserta, pilih anggota atau masukkan nama dan alamat email. Centang pengiriman email bila diinginkan. Periksa penerima sebelum mengonfirmasi. Setiap penerima memperoleh email terpisah berisi judul, proyek, PIC, waktu, tempat dan tautan rapat jika diisi, beserta kalender ICS. Tamu tidak memperoleh akun, slide, notulen ataupun izin PT. Perhatikan informasi yang dimasukkan ke judul, lokasi dan tautan. Jika ada tamu luar domain tanpa izin yang sesuai, pengiriman untuk daftar tersebut dinonaktifkan. Penyuntingan rapat tidak mengirim ulang. Periksa status masing-masing penerima di detail rapat. Status diterima server email belum memastikan pesan masuk ke kotak penerima.

## Enterprise Architecture dan pemakaian

Gunakan **Groups & Access** saat berada di Lobby PT. Admin internal dapat membuka dua menu baru secara langsung. Anggota PT memerlukan izin grup masing-masing.

| Izin | Cara membuka | Cakupan |
| --- | --- | --- |
| Enterprise Architecture | Lobby → Enterprise Architecture | Lihat dan ubah seluruh dokumen EA PT, termasuk Renstra, KPI, RKAT, proyek, rapat dan lampiran. |
| Usage Dashboard | Lobby → Dashboards → Usage Dashboard atau My organization → Usage Dashboard | Baca ringkasan pemakaian seluruh PT. Izin ini tidak membuka data EA, katalog atau laporan lain. |

EA menggunakan form dan animasi yang sama dengan instalasi utama. Nama PT tertera di bagian atas. Database PT menyimpan dokumen baru tanpa mengimpor EA utama. Pemilihan anggota memakai direktori PT. Penyimpanan memeriksa revisi dokumen dan menolak perubahan yang berbenturan. Undangan email dan materi tertaut Presentation Designer dari instalasi utama tidak digunakan di PT. Materi manual tetap tersedia. Batas permintaan PT adalah 18 MiB termasuk dokumen dan lampiran, dengan batas 10 MiB per berkas.

Dashboard diperbarui setiap menit saat terbuka. Akun aktif mencakup anggota yang belum mengganti sandi sementara. Sesi berlaku menghitung anggota dengan sesi yang belum kedaluwarsa, bukan jumlah orang yang sedang membuka aplikasi. Kunjungan Lobby dihitung dari pembukaan sesi anggota termasuk muat ulang pada 7 atau 30 hari kalender terakhir dalam WIB. Admin internal tidak masuk hitungan pengguna. Proses Studio mencakup pekerjaan dataset dan pipeline yang diajukan dalam 24 jam terakhir. PostgreSQL mencakup seluruh database PT, termasuk indeks dan lampiran. Parquet diukur pada volume PT tersendiri dan tidak mencakup volume audit. Instalasi ini belum mempunyai batas paket pengguna atau penyimpanan yang ditetapkan.

## Batas instalasi

Instalasi produksi utama memverifikasi sesi PostgreSQL admin, ID akun yang dipasangkan saat aktivasi, username, grup ADMIN, dan akses Users dan Groups. Pemetaan internal pada database PT tidak mempunyai sandi sendiri. Perubahan username atau penggantian ID akun memerlukan peninjauan. Pencabutan izin admin dan penonaktifan organisasi berlaku pada verifikasi permintaan berikutnya.

Layanan PT berada di proyek Compose `ca-nd`. Hanya Nginx dan gateway PT yang terhubung ke `ca-nd_entry`. PostgreSQL, worker, scheduler dan pembaca Parquet memakai `ca-nd_private` dan tidak menerbitkan port host. Data PT berada pada volume `ca-nd_pg`, `ca-nd_parquet` dan `ca-nd_audit`. Jaringan bersifat internal. Sumber SQL eksternal, kredensial database dan OSS instalasi lama tidak terhubung. Layanan undangan terpisah di proyek `ca-nd-mail` terhubung ke jaringan privat PT dan jaringan keluar untuk SMTP. Layanan ini menggunakan pengaturan SMTP internal dan akun PostgreSQL khusus antrean PT. Tidak ada port yang dipublikasikan. Sebelum pemakaian dengan data riil, siapkan jalur koneksi khusus PT yang dibatasi ke tujuan yang disetujui dan uji pemulihan cadangan PT.

## Operasional dari Terminal Mac

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-nd.sh --connect
bash scripts/deploy-production-nd.sh --status
```

Pilih pemeriksaan sesuai versi tampilan yang aktif. Gunakan `bash scripts/deploy-production-nd-workspace.sh --verify` untuk Workspace lama atau `bash scripts/deploy-production-nd-themes.sh --verify` sesudah pembaruan tema. Keduanya memeriksa berkas yang berbeda.

Periksa status layanan, isolasi jaringan, proyeksi admin, HTTP utama, otorisasi dan berkas UI. Angka `Active identities` mencakup proyeksi admin. `Lobby entries` menghitung pembukaan sesi organisasi, termasuk muat ulang. Setelah selesai, tutup sesi dengan `bash scripts/deploy-production-140.sh --disconnect` atau biarkan berakhir otomatis.

Rilis ini memakai overlay `/root/coreanalytics-nd/dashboard.json` yang dipanggil oleh `scripts/compose-native.sh` pada server. Overlay mempertahankan konfigurasi dan aset UI khusus PT setelah pembuatan ulang container. Rilis dashboard berikutnya perlu memperbarui berkas ini dan menguji kembali UI utama serta PT. Mengganti tag image saja tetap menampilkan aset dari overlay.

Simpan cadangan terenkripsi database PostgreSQL PT, kedua volume berkas, direktori `/root/coreanalytics-nd/state`, paket aktif, direktori `live`, overlay dan berkas pemulihan `original` secara konsisten. Batasi akses berkas tersebut. Kunci pada direktori state dibutuhkan saat pemulihan. Jangan menggunakan kredensial pengembangan. Jangan menjalankan `down -v` atau membersihkan volume untuk pemulihan.

## Pemulihan pembaruan PT

### Pembaruan tema setelah Workspace

Paket ini memperbarui antarmuka utama dan PT dari Workspace `b19c927952ad` ke `cd70407bc5c1`. Versi aplikasi tetap 1.4.0. Paket hanya berisi antarmuka dan dua skrip pemasangan. Tidak ada perubahan database, hak akses atau konfigurasi email.

**Pembaruan langsung dari Terminal Mac**

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-nd-themes.sh --deploy
```

Skrip memeriksa paket lokal dan membuka SSH atau menggunakan sesi yang masih aktif. Masukkan sandi hanya saat SSH meminta `password`. Jika koneksi awal gagal, tekan Enter untuk mencoba lagi atau Q lalu Enter untuk keluar. Setelah tersambung, skrip memeriksa versi, mencadangkan halaman lama, memasang pembaruan dan memverifikasi hasil. Jika versi tujuan sudah aktif, skrip hanya memverifikasi. Jika koneksi putus saat pemasangan, jalankan `bash scripts/deploy-production-nd-themes.sh --verify` untuk menyambung dan memeriksa tanpa mengunggah ulang.

**Satu file untuk Mac.** Buka `output/CoreAnalytics-1.4.0-Update-Production.command` di Finder. File memuat paket antarmuka beserta skrip SSH. Gunakan Mac yang sudah mengenali kunci server dan memiliki Python 3. Setelah SSH tersambung, pemeriksaan dan pembaruan berjalan otomatis. Masukkan sandi hanya di prompt SSH. Saat koneksi gagal, periksa akses jaringan lalu tekan Enter untuk mengulang atau Q dan Enter untuk keluar. Jika versi tujuan sudah aktif, file hanya menjalankan verifikasi.

Jika koneksi putus saat pemasangan, jalankan `bash output/CoreAnalytics-1.4.0-Update-Production.command --verify` dari direktori proyek untuk memeriksa tanpa memasang ulang. Gunakan `--local` untuk memeriksa isi file tanpa jaringan. Untuk membangun ulang file dari paket yang sama, jalankan `python3 -B scripts/tenant-nd/package_themes.py`.

**Pemeriksaan lokal tanpa SSH**

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-nd-themes.sh --local
python3 -B scripts/tenant-nd/test_themes.py
```

Simulasi memakai salinan lokal paket Workspace lama. Opsi `--check` dapat digunakan untuk pemeriksaan server saja. Opsi `--apply` sudah mencakup pemeriksaan tersebut, pencadangan halaman lama, pemasangan dan verifikasi. Aset versi lama tetap tersedia untuk tab yang masih terbuka. Skrip berhenti jika versi sumber berbeda atau berkas di Nginx sudah terpasang sebagai volume.

Jika koneksi putus, jalankan `bash scripts/deploy-production-nd-themes.sh --public` untuk mencocokkan dua halaman dan 24 aset lewat HTTPS. Setelah tersambung kembali gunakan `--verify` untuk memeriksa server juga. Periksa versi yang aktif sebelum mengulang pemasangan. Gunakan `--rollback` pada skrip tema untuk mengembalikan tampilan Workspace. Simpan penunjuk `/root/coreanalytics-nd/themes-active` dan direktori cadangan yang dirujuknya.

### Workspace dan rilis sebelumnya

Jika SSH terputus, periksa halaman publik dengan `bash scripts/deploy-production-nd-workspace.sh --public`. Pemeriksaan ini tidak mengulangi pemasangan dan tidak memeriksa status pengirim email. Untuk Workspace, gunakan `bash scripts/deploy-production-nd-workspace.sh --verify` setelah SSH tersambung. Verifikasi melakukan pemeriksaan TLS dan SMTP tanpa mengirim pesan. Jika pembaruan perlu dibatalkan, gunakan opsi `--rollback` pada skrip yang sama. Pemulihan ditolak jika terdapat fitur yang ditangguhkan, grup dengan izin baru, atau kiriman yang masih berjalan. Tinjau hal tersebut dahulu agar tidak membuka kembali akses yang sengaja ditutup. Pemulihan mempertahankan dokumen dan riwayat di database PT serta menghentikan pengirim undangan PT. Untuk memasang dari versi EA gunakan `--check` lalu `--apply`. Cadangkan pula direktori rilis yang dirujuk oleh `workspace-active` dan berkas penunjuknya.

Untuk rilis EA, gunakan `bash scripts/deploy-production-nd-ea.sh --check` sebelum `--apply`. Uji pertama menjalankan migrasi dalam transaksi yang dibatalkan. Pemasangan memeriksa versi lama, mencadangkan antarmuka dan gateway, menambah struktur penyimpanan pada database PT lalu memulai ulang gateway PT saja. Perintah `--verify` memeriksa layanan, pemisahan jaringan, izin dan berkas publik.

Jika pembaruan EA perlu dibatalkan, gunakan `bash scripts/deploy-production-nd-ea.sh --rollback`. Antarmuka dan gateway sebelumnya dipulihkan. Struktur dan isi EA tetap tersimpan. Hindari mengedit grup yang sudah diberi izin EA atau Usage Dashboard selama versi lama aktif.

Saat versi delegasi admin PT terdahulu aktif, gunakan `bash scripts/deploy-production-nd-access.sh --rollback` hanya jika perlu membatalkan versi itu juga. Skrip memeriksa versi aktif sebelum pemulihan dan memulai ulang gateway PT. Periksa kembali layanan dan akses anggota setelah pemulihan.

Hanya jika versi terdahulu untuk form login sudah aktif kembali dan perlu dibatalkan juga, gunakan `python3 -B /root/coreanalytics-nd/login-ui-xMJMTU/update_login.py --rollback` pada server. Skrip memeriksa versi halaman sebelum mengembalikan `previous.html`. Tautan khusus PT tetap tersedia setelah pemulihan ini.

Gunakan `bash scripts/deploy-production-nd.sh --rollback` hanya jika diperlukan untuk membatalkan aktivasi UI pada container Nginx yang sama. Perintah ini mengembalikan index, konfigurasi Nginx dan helper dari cadangan serta memutus akses web PT. Data PT tetap disimpan. Jika container sudah dibuat ulang dan berkas menjadi mount hanya-baca, lakukan pemulihan terjadwal dengan meninjau konfigurasi Compose serta cadangan terlebih dulu.

## Uji paket terpisah

Tahap `--build` memerlukan Docker Desktop lokal, skema sumber kosong dari pg_dump, dan paket `waitress==3.0.2` di `.release-backups/tenant-nd`. Proses memeriksa checksum paket. Tahap `--trial` memakai akun sintetis, port loopback 18094 dan proyek `ca-nd-test`. Hentikan proyek simulasi setelah pengujian. Tahap `--prepare` dan `--publish` dikhususkan untuk aktivasi awal. Keduanya menolak instalasi yang telah diaktifkan.
