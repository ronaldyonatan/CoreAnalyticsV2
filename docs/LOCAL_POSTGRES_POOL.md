# Pool PostgreSQL di Docker lokal

Jalankan perintah dari direktori CoreAnalyticsV2 di Mac yang memakai Docker Desktop.

```sh
python3 scripts/local-pg-pool.py status
```

Kolom **Open** menghitung koneksi dari alamat setiap container ke database `coreanalytics`. **Active** berarti sedang menjalankan perintah. **Idle** mencakup sesi siap dipinjam kembali. **Idle TX** berarti koneksi sedang menunggu dengan transaksi terbuka. Jika angka terakhir terus bertahan, periksa transaksi yang belum selesai. Permintaan yang masih menunggu pool di Python belum memiliki sesi PostgreSQL.

Batas berlaku per proses Python. Susunan lokal memakai satu proses layanan per container. API memakai satu pool bersama untuk Dashboard, Identity, EA dan Data Studio. Lima layanan menggunakan paling banyak 22 koneksi. Akun worker memakai paling banyak 12 dari jumlah tersebut. Ketika menambah replika atau proses, hitung kembali jumlah semua batas proses dan sisakan ruang untuk klien lain.

Pool dibuat ketika koneksi pertama diminta. Setiap pool menerima hingga 20 permintaan yang menunggu dan memberikan waktu sampai 10 detik untuk mendapatkan koneksi. Saat penuh atau melewati batas waktu, pemanggil menerima error. Proses tidak mengulang transaksi otomatis. Koneksi diuji sebelum dipinjam dan pengaturan sesi dibersihkan setelah dikembalikan. Saat tidak digunakan, pool menyusut bertahap hingga nol dalam sekitar lima menit.

## Uji dan pemulihan

```sh
python3 scripts/local-pg-pool.py check
python3 scripts/local-pg-pool.py build
python3 scripts/test-local-pg-pool.py
python3 scripts/local-pg-pool.py apply
python3 scripts/local-pg-pool.py status
```

`build` menggunakan image lokal yang sudah ada dan menyimpan tag pemulihan. Dependensi psycopg-pool dipasang dari wheel dengan SHA-256 yang diverifikasi. Image Forensics menerima salinan modul pool yang sama dengan backend. Pengujian beban menggunakan PostgreSQL 16 sementara di jaringan Docker terisolasi. Batas 20 untuk role dan 30 untuk database serta timeout 10 dan 5 menit hanya diterapkan di server uji.

`apply` memeriksa pekerjaan aktif sebelum membuat ulang lima container. Tunggu backend selesai memuat model suara sebelum mengakses aplikasi. Jika menjalankan Compose lain yang membuat ulang container tanpa konfigurasi pool, periksa `status` dan jalankan `apply` kembali jika diperlukan. Gunakan perintah berikut untuk mengembalikan image sebelum uji lokal tanpa mengubah volume atau skema.

```sh
python3 scripts/local-pg-pool.py restore
```

Pengaturan ini hanya mencakup PostgreSQL internal di Docker lokal. Koneksi sumber dataset, SQL Server, BEAM, serta file konfigurasi production tetap terpisah.
