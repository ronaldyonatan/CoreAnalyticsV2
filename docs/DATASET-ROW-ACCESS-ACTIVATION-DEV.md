# Aktivasi filter dataset untuk trial DEV

Jalur trial ini diminta secara eksplisit oleh pengguna. Kode dan installer sudah
disiapkan, tetapi belum dijalankan terhadap database. Tes lokal tidak membuktikan
integrasi BEAM/SQL Server yang sedang digunakan.

## Pemasangan

1. Hentikan backend dan dispatcher existing dengan Ctrl+C pada terminalnya.
   Frontend dan Parquet reader dapat tetap berjalan.
2. Jalankan `artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-TRIAL-INSTALL-DEV.sql`
   melalui SQL editor. Installer memasang dari awal atau meng-upgrade draft
   yang memiliki backup gateway cocok. Tidak ada policy yang otomatis aktif.
   Jika guard menolak, simpan pesan error; jangan menghapus guard atau mengubah
   enabled secara manual. Installer awal memeriksa hash gateway yang sudah
   diperoleh melalui preflight; upgrade memeriksa kecocokan backup gateway.
3. Jalankan backend dari root repository:

```bash
bash scripts/start_dataset_row_access_trial_dev.sh
```

4. Jika menggunakan dispatcher, jalankan pada terminal lain dari root repository:

```bash
bash scripts/start_dispatcher_row_access_trial_dev.sh
```

Kedua launcher mengaktifkan enforcement pada prosesnya. Jangan menjalankan
backend/dispatcher lama bersamaan. Worker ingest dan scheduler tidak perlu
diganti untuk trial preview dataset existing ini.

## Menguji UI

Refresh browser lalu buka Datasets → Buka dataset → Data Access / PDP. Pilih
kolom, nilai dan nama user/group. Simpan policy (draft), lalu klik Aktifkan
filter. Status berubah menjadi Filter aktif hanya setelah gateway mengonfirmasi
versi berikutnya. Policy aktif tidak dapat diedit; klik Nonaktifkan filter untuk
mengedit, simpan lalu aktifkan kembali. Enable/disable memeriksa owner, CSRF,
versi policy, dan menulis audit.

Login sebagai user penerima pada profil browser berbeda. User tersebut harus
memiliki sharing dataset. Buka ulang Data dan chart: grant HealthcareID 001
hanya menampilkan 001, termasuk hitungan/agregasinya. Gabungan grant user dan
group aktif menjadi IN (nilai...). User tanpa konfigurasi yang cocok tetap
melihat seluruh data, mengikuti kesepakatan. Karena itu mencabut konfigurasi
filter bukan mencabut izin dataset; pencabutan izin dilakukan melalui Sharing.

Gunakan `artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-TRIAL-VERIFY-DEV.sql`
untuk memeriksa status policy, versi dan audit tanpa mengubah data.

Filter ini diterapkan pada dataset Studio, bukan SQL bebas melalui koneksi,
layar dashboard legacy, atau akses langsung ke file storage. Jalur turunan
pipeline yang mempunyai sumber berpolicy aktif ditolak sampai propagasi filter
didukung. Gunakan user trial yang tidak mempunyai akses query bebas ke sumber
agar hasil uji benar-benar menguji akses melalui dataset.

## Mengakhiri trial

Nonaktifkan semua policy trial melalui UI dan periksa active_policy_count = 0
pada SQL verify sebelum kembali ke launcher backend/dispatcher biasa. Jangan
mematikan enforcement global ketika masih ada policy yang dianggap aktif.
Draft dan audit tetap tersimpan. Tidak ada penghapusan data atau rollback tabel
yang diperlukan untuk mengakhiri trial.
