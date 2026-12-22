# Pengguna organisasi di Docker Desktop

Lingkup uji adalah aplikasi lokal di http://localhost:8080 dengan migrasi sampai 147.
Data dan akun internal lama tetap terpisah. Untuk mengelola PT, masuk memakai
email akun organisasi dan periksa nama PT di Lobby.

## Domain email PT

Organisasi baru menggunakan domain email Owner sebagai domain utama. Saat
membuat PT, pilih **Buat kode TXT**. Minta pengelola DNS memasang nilai yang
ditampilkan pada nama `_coreanalytics.<domain>`, lalu pilih **Verifikasi DNS**
dalam 24 jam. Pemeriksaan menggunakan Google Public DNS. Aplikasi tidak
mengubah DNS. Satu domain hanya dapat terdaftar di satu PT.

Untuk PT yang sudah ada, migrasi mempertahankan domain Owner dengan status
**Domain lama**. Owner dapat memverifikasinya atau menambah domain lain dari
**Lobby → Kelola organisasi → Domain email organisasi**. Domain tambahan,
termasuk subdomain, wajib lolos verifikasi DNS sebelum bisa dipilih.

Saat membuat atau mengundang pengguna, ketik bagian sebelum @ atau tempel
alamat lengkap. Sistem memeriksa domain yang sama persis saat membuat akun,
mengundang, meminta akses dan bergabung. Kecocokan domain tidak otomatis
memberi keanggotaan atau hak akses. Aturan berlaku juga untuk Admin PT.

## Penambahan anggota

Buka **Users → Add User** sebagai Owner atau Admin. Periksa nama PT yang terkunci,
kuota, peran, dan grup. Hanya Owner yang dapat membuat Admin PT. Anggota
tanpa grup belum mendapat akses menu. Satu grup bisa dipilih saat penambahan.
Gunakan **Groups & access** untuk menambah atau mengubah grup.

- **Create User** membuat akun baru dan menampilkan sandi sementara sekali.
  Sampaikan melalui saluran pribadi. Penerima punya waktu 24 jam untuk login
  dan wajib mengganti sandi. Jika kedaluwarsa, gunakan **Forgot password**.
- **Invite by Email** mengirim tautan sekali pakai yang berlaku tujuh hari.
  Untuk uji lokal, buka tautan pada komputer yang menjalankan Docker.
  Pengguna baru mengisi nama dan sandi. Akun yang sudah terdaftar tetapi
  belum memiliki PT menggunakan sandi akunnya. Undangan tidak memesan kursi.
  Saat aktivasi sistem memeriksa ulang kuota, grup dan keanggotaan.
  Pengiriman ulang yang berhasil menggantikan tautan lama.
- Persetujuan permintaan bergabung mengirim undangan ke email pemohon.
  Periksa identitas sebelum menyetujui. Jika alamat tidak dikenal, tolak permintaan.

Menonaktifkan pengguna mencabut sesinya. Akunnya tetap terikat pada PT asal.
Tidak ada pemindahan PT melalui formulir pengguna.

## Akses admin internal

Di Lobby utama, masuk dengan akun platform yang berwenang membuka **SaaS Admin**.
Pilih tab **Admin internal**. Admin PT tidak dapat mengatur akses lintas PT.

1. Pilih **Buat admin internal** dan isi nama, email khusus yang belum terdaftar
   pada login organisasi, serta alasan. Pastikan identitas petugas sebelum
   mengonfirmasi. Berikan sandi sementara melalui saluran pribadi. Sandi ini
   hanya ditampilkan sekali, berlaku 24 jam dan harus diganti saat login pertama.
   Gunakan **Lupa sandi** jika sudah kedaluwarsa.
2. Pilih petugas dan cari PT. Periksa nama dan kode PT. Dapatkan persetujuan PT
   di luar aplikasi dan masukkan referensinya di kolom alasan. Klik **Beri akses**
   dan konfirmasi. Ulangi untuk setiap PT yang menyetujui.
3. Petugas masuk dengan email akun khusus melalui login manual. Jika ada beberapa
   PT, pilih salah satu dan gunakan pilihan organisasi di Lobby untuk beralih.
4. Untuk mencabut akses, pilih petugas, isi alasan dan klik **Cabut akses** di baris PT.
   Setiap perubahan izin memutus semua sesi akun tersebut. Akses ke PT lain
   tetap berlaku setelah masuk kembali.
5. Buka **Riwayat akses** untuk melihat 10 perubahan terakhir per petugas.
   Tabel ca_saas.review_audit juga mencatat saat petugas masuk PT.

Akun baru tidak mendapat akses PT otomatis. Pemberian akses menggunakan satu
kursi aktif dan memberikan hak Admin penuh termasuk perubahan data. Pemilihan
PT tidak memberikan akses ke konsol SaaS Admin. Tidak ada konversi akun pelanggan.
Pencatatan persetujuan oleh operator tidak mengirim permintaan persetujuan ke Owner.

## Pengujian lokal

Berkas check-unified-login.py menguji API dan penolakan akses lintas PT
dengan role aplikasi. Berkas check-review-grants.sql menguji pembatasan
database, akses petugas dan pencabutan. Berkas check-users-ui.cjs menggunakan
Chrome, frontend lokal dan rute Flask di container, dengan DNS dan pengiriman email
disimulasikan. Ketiganya membatalkan transaksi data uji.

Berkas check-internal-admin.py menguji API konsol dengan sesi PostgreSQL dan
akun sementara dalam transaksi yang dibatalkan, termasuk batas kursi, revisi
izin, perpindahan dan pencabutan. check-admin-ui.cjs menguji bundle lokal di
Chrome dengan data simulasi.
