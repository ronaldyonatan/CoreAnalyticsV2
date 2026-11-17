# Trial Dataset Row Access DEV

Aktivasi DEV terbaru sudah disiapkan sesuai permintaan pengguna. Untuk langkah
instalasi, launcher backend/dispatcher, pengujian UI dan penghentian trial, lihat
`DATASET-ROW-ACCESS-ACTIVATION-DEV.md`. Bagian status awal di bawah mencatat
kondisi sebelum implementasi aktivasi.

## Status saat ini

Preflight pengguna pada 16 November 2026 menunjukkan tabel dan RPC row access
belum terpasang. Gateway SHA-256 cocok dengan installer dan kedua backup cocok.
Pemeriksaan ini tidak mengaktifkan policy.

Implementasi saat ini mendukung editor dan penyimpanan draft yang nonaktif.
RPC menolak `Enabled=1` dengan `ROW_ACCESS_ENFORCEMENT_NOT_READY`; API save
selalu mengirim `Enabled=0`. Mengubah flag backend saja tidak mengaktifkan
policy dataset. Jangan mengubah kolom `enabled` secara manual untuk melewati RPC.

## Kriteria penerimaan trial pembatasan data

Gunakan dataset uji dengan kolom teks HealthcareID dan data sintetis Menteng,
Kedoya, serta Cibubur. Siapkan owner, user A, user B dan group aktif existing.
Catat ID dataset, principal dan hasil setiap pemeriksaan tanpa password/token.

1. Beri user A dan B akses baca dataset melalui sharing.
2. Atur user A hanya Menteng dan group user B hanya Kedoya.
3. Pastikan preview, total baris, halaman berikutnya, filter values dan chart
   hanya memuat nilai yang diperbolehkan untuk masing-masing pengguna.
4. Gabungkan grant user dan group; hasil harus merupakan gabungan nilainya.
5. Pengguna dengan akses dataset tetapi tanpa konfigurasi user/group yang cocok
   melihat seluruh data, tetap mengikuti filter layar. Owner mengikuti filter
   yang sama jika owner atau group-nya mempunyai konfigurasi yang cocok.
6. Uji DIRECT SQL Server, DIRECT PostgreSQL, dan STORED Parquet secara terpisah.
   Kapitalisasi dan spasi harus dicocokkan persis; NULL tidak mendapat akses.
7. Ubah konfigurasi atau membership group dan ulangi request. Hasil lama tidak
   boleh muncul dari cache atau request yang berjalan melewati perubahan policy.
   Jika konfigurasi terakhir yang cocok dihapus, user kembali melihat semua data;
   untuk mencabut akses dataset gunakan sharing.
8. Pipeline yang memakai sumber terlindungi dan akses output turunannya harus
   ditolak sampai propagasi kebijakan didukung. Dispatcher harus memakai
   konfigurasi enforcement yang sama dengan backend.
9. Pengguna tanpa hak kelola tidak boleh menyimpan/mengaktifkan policy.
10. Kegagalan metadata gateway harus menolak akses data terlindungi.

Pembatasan dataset tidak membatasi akun yang juga memiliki akses query langsung
ke koneksi sumber. Trial isolasi harus memakai pengguna tanpa akses koneksi atau
SQL workbench yang dapat membaca sumber di luar dataset uji.

## Kriteria penutupan

Trial editor/draft dapat ditutup setelah save, reload, konflik versi dan
otorisasi owner berhasil diuji melalui BEAM. Itu tidak menutup fitur pembatasan
baris. Penutupan pembatasan baris membutuhkan jalur aktivasi/nonaktivasi
terotorisasi dan teraudit, konfigurasi backend/dispatcher konsisten, serta hasil
uji lintas pengguna di atas. Saat ini jalur aktivasi tersebut belum tersedia.
