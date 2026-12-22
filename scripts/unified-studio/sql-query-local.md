# Dataset SQL Server di Docker lokal

## Pemeriksaan akses sumber

Jalankan [pemeriksaan izin](check-sql-access.sql) di SQL Server dengan identitas yang dipakai koneksi ALBEDO_KEDOYA. Skrip ini memeriksa metadata dan mengembalikan nol baris dari tabel sumber. Hasil 1 berarti izin SELECT tersedia untuk objek, 0 berarti tidak tersedia, dan NULL perlu ditelusuri karena objek mungkin tidak terlihat oleh akun tersebut. Jika muncul kode 229, minta DBA meninjau akses baca yang diperlukan sesuai kebijakan data. Jangan gunakan akun administrator untuk menjalankan query aplikasi.

Uji ulang di **Datasets → Dataset baru → SQL Query**. Tambahkan TOP (0) setelah SELECT untuk memeriksa nama tabel dan kolom tanpa menampilkan data. Periksa alias pada kondisi WHERE jika muncul kesalahan kolom ambigu.

## Penyimpanan ke Parquet

Preview mengikuti izin akun sumber. Penyimpanan dan ingest membutuhkan persetujuan koneksi tambahan. Koneksi utama tetap menggunakan pengaturan semula. File kebijakan lokal hanya berlaku untuk layanan internal di Docker Desktop. Organisasi SaaS tetap memakai konfigurasi masing-masing.

Setelah akun baca-saja dan cakupan aksesnya ditinjau, operator lokal dapat membuat berkas JSON di luar Git. Gunakan UUID koneksi lokal sebagai kunci dan nama login SQL Server yang sesuai sebagai nilai. Contoh dengan identitas simulasi berikut dapat diganti dengan identitas yang disetujui.

```json
{
  "11111111-1111-4111-8111-111111111111": "reader_demo"
}
```

Jangan masukkan kata sandi. Pastikan berkas dapat dibaca oleh proses API dan worker. Skrip lokal membaca `.release-backups/unified-local/sql-query-logins.json` secara otomatis. Variabel CORE_LOCAL_QUERY_POLICY dapat menunjuk ke berkas lain jika diperlukan. Jika keduanya tidak ada, daftar tambahan kosong. Jalankan dari akar repositori ketika worker sedang tidak menjalankan ingest.

```bash
bash scripts/unified-studio/apply-local.sh --with-query-worker
```

Muat ulang Datasets. Periksa bahwa tombol simpan hanya aktif untuk koneksi yang disetujui dan nama dataset yang valid. Untuk mencabut semua persetujuan tambahan, isi berkas kebijakan aktif dengan `{}` dan jalankan kembali perintah apply di atas. Perubahan konfigurasi ini tidak memberikan izin apa pun di SQL Server.
