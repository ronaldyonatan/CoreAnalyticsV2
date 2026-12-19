# Sinkronisasi laporan Executive Briefing di Docker Desktop lokal

Container `briefing-sync` memeriksa arsip XBRL publik di idx.id setiap enam jam sejak mulai berjalan. Tidak ada koneksi ke basis data aplikasi. Container menulis hasil ke `.release-backups/idx-local/idx.json` secara atomik. Frontend lokal membaca direktori tersebut melalui volume baca-saja. Jangan simpan kredensial atau data privat di dalam direktori ini.

## Pengoperasian di Mac pengembangan

- `bash scripts/briefing-sync-local.sh --status` menampilkan status penjadwal dan frontend.
- `bash scripts/briefing-sync-local.sh --apply` menerapkan ulang ketiga layanan lokal dengan overlay yang berisi volume. Dibutuhkan konfigurasi pengembangan yang ada serta image lokal `coreanalytics-dashboard:briefing-qa-fit-local` dan `coreanalytics-voice-auth:menu-access-local`.
- Buka http://localhost:8080 lalu Executive Briefing dan pilih tombol BEI. Buka ulang briefing untuk memuat laporan baru setelah presentasi dimulai.
- Untuk kembali ke konfigurasi sebelumnya, jalankan Compose pengembangan tanpa overlay `docker-compose.briefing.local.yml` dan gunakan image frontend `coreanalytics-dashboard:briefing-peers-local`. Hentikan container lokal `coreanalyticsv2-briefing-sync-1` dan `coreanalyticsv2-briefing-lasik-1` jika tidak lagi digunakan.

## Batas data

Periode mulai 30 September 2026. Proses memeriksa triwulan yang sudah berakhir sampai laporan terbaru yang tersimpan untuk tiap emiten, termasuk revisi laporan terbaru. Data yang gagal divalidasi tidak menggantikan data terakhir. Revisi atas periode yang lebih lama dari laporan aktif tidak dipantau. Laporan tahunan memakai folder Audit. Neraca memakai pembanding Desember tahun sebelumnya. Laba rugi memakai periode kumulatif yang sama satu tahun sebelumnya.

Narasi yang dikurasi beserta rincian catatan 9M 2026 hanya berlaku untuk arsip yang sudah ditinjau. File berbeda memakai grafik dan narasi berbasis pos XBRL dalam bahasa Indonesia. Rincian seperti penyebab operasional, gaji, dan data wilayah dari catatan lama tidak diproyeksikan ke periode baru. Pembanding non-BEI dikelola terpisah.

## Uji

- `python3 -B tools/briefing-sync/test_sync.py` menggunakan arsip sintetis tanpa akses jaringan.
- `node voice-dashboard/scripts/test-briefing-idx.mjs` menggunakan hasil sinkronisasi lokal dan menyimulasikan periode baru di memori.
- `node voice-dashboard/scripts/test-briefing-voice.mjs` menggunakan Chrome lokal dengan simulasi pengenalan dan sintesis suara.

## Pembanding LASIK di Tanya CORA

Tab Jaringan JEC mengikuti pos LASIK JECX pada laporan briefing. Rincian semester pertama dan triwulan ketiga 2026 hanya tampil untuk angka sembilan bulan yang cocok dengan catatan sumber. Tab Global memakai periode tetap sesuai laporan tiap perusahaan. Nama fasilitas, lokasi dan angka pembanding luar negeri dikurasi terpisah di `voice-dashboard/src/executiveIntelligence/data/lasikGlobal.ts`. Sinkronisasi BEI tidak memperbarui daftar tersebut. Tarif dua mata per metode dan sumbernya ada di `voice-dashboard/src/executiveIntelligence/data/branchComparisons.ts`. Tarif cabang JEC menjadi acuan. Label kuning ↓ Lebih murah menandai setiap tarif dua mata di bawah acuan cabang JEC dalam kelompok yang sama (SMILE termasuk SMILE Pro, atau LASIK termasuk 7D, Femto dan Z-LASIK). Tahun, metode dan paket dapat berbeda. Estimasi dan arsip tetap diberi keterangan. Promo kedaluwarsa dan tarif tanpa acuan kelompok tidak ditandai. Arahkan kursor ke label untuk melihat selisih rupiah. Tarif lain tetap netral. Simulasi tindakan dan omzet per cabang menyimpan isian agregat sementara di memori browser. Pergantian cabang menghapus isian.

### Pendapatan LASIK

Ucapkan “Cora, berapa pendapatan LASIK di Surabaya?” atau pilih Pendapatan LASIK di samping Tarif 2 mata. Angka grup sebelum honor dokter mengikuti laporan JECX. Laporan tahunan 2025 dan omzet klinik LASIK RS Mata Undaan tahun 2025 adalah referensi tetap. Angka bedah laser di tab Global memakai mata uang dan metode masing-masing penyedia.

Di localhost, **Muat dari Daily Tracking** mencari satu dataset tersimpan DailyTrackingQuery berstatus READY sesuai izin pengguna. Satu permintaan agregasi Parquet menjumlahkan Amount untuk akun 4.01.01.01.01 dan 4.01.01.01.02 per HealthcareID dan HealthcareName. Periode mengikuti TransactionDate selama 2025 dan sejak Januari hingga tanggal laporan terkini. Sentra hanya mencakup LASIK dan XTRA LASIK. RLEX SMILE yang ikut dihitung oleh revenueSentra dikecualikan di sini. Kelengkapan periode bergantung pada snapshot dan akses baris. Data sampel atau terpotong ditolak. Tab kota mencocokkan nama cabang sebagai kata utuh. Gunakan Jaringan JEC untuk memeriksa semua nama fasilitas yang tersedia.

### Pertumbuhan dan sebaran pasien LASIK

Pilih **Pasien LASIK** di Tanya CORA atau ucapkan “Cora, bagaimana pertumbuhan jumlah pasien LASIK di Jakarta?”. Tab Volume LASIK di localhost meminta satu agregasi dari DailyTrackingQuery sesuai akses pengguna. Data diambil dari Januari sampai bulan laporan JECX dan bulan yang sama setahun sebelumnya. Definisi transaksi LASIK mengikuti dua akun dan dua sentra pada bagian Pendapatan LASIK di atas.

Reader menghitung PatientID unik per fasilitas dan periode, termasuk saat ada beberapa transaksi untuk pasien yang sama. Hasil ke browser berupa nama dan kode fasilitas serta hitungan agregat. Ini adalah pasien dengan transaksi tercatat. Data tidak membuktikan tindakan selesai atau pasien berpindah. Orang yang sama di dua fasilitas dihitung di masing-masing fasilitas. Cakupan diperiksa dari jumlah bulan transaksi fasilitas. Data yang terpotong ditolak, sedangkan bulan yang hilang, transaksi LASIK dengan ID kosong, atau periode tanpa transaksi LASIK mengosongkan angka fasilitas pada periode itu. Pemeriksaan ini tidak menjamin setiap hari lengkap.

Jaringan JEC menampilkan fasilitas yang terdeteksi. Pilih kota dan **Isi data pembanding** untuk memasukkan jumlah pasien unik penyedia lokal yang belum tersedia, sesuai periode dan definisi yang sama. Data agregat manual disimpan dalam memori selama tampilan kota terbuka. Porsi hanya menggunakan penyedia yang memiliki dua angka. Perubahan porsi dihitung dalam poin persentase. Pertumbuhan tahunan tidak dihitung dari basis nol. Persentase ini menggambarkan sampel yang terlihat oleh pengguna, tanpa klaim pangsa pasar.

### Pemantauan volume publik

`bash scripts/briefing-sync-local.sh --lasik` menjalankan ulang pemantau LASIK saja. Setiap 12 jam sejak pemindaian selesai, layanan membaca situs resmi JEC dan tujuh penyedia Indonesia di `lasik_public.py`. Tiap situs dibatasi pada halaman awal dan maksimal empat tautan terkait pada host yang sama, mengikuti robots.txt. Pemeriksaan mencakup teks HTML berbahasa Indonesia dan tabel tahunan berformat sederhana. Situs yang membutuhkan JavaScript, arsip PDF, berita eksternal dan halaman lain di luar daftar ini belum dipantau otomatis. Tidak ada data pasien yang dikirim ke situs publik.

Hasil ditulis secara atomik ke `.release-backups/idx-local/lasik.json`. Buka **Executive Briefing → Tanya CORA → Pasien LASIK → Sumber publik** untuk melihat waktu, halaman dan status sumber. Muat ulang membaca hasil terakhir. Angka yang ditemukan pada artikel yang keluar dari indeks disimpan hingga empat tahun sebelumnya dengan waktu pemeriksaan terakhir. Angka yang dicabut dari halaman yang terbaca kembali atau bertentangan dalam pemindaian yang sama dikeluarkan.

Pemantau mencari pengungkapan eksplisit nama penyedia, lokasi atau jaringan, satuan dan periode Januari sampai Maret, Juni, September atau Desember yang sudah selesai. Perbandingan memakai periode yang sama setahun sebelumnya. Data publik dua periode yang cocok untuk JEC dan pesaing diprioritaskan. Di kota, angka pasien unik pesaing juga bisa tampil bersama hitungan pasien transaksi per fasilitas dari Daily Tracking sesuai akses pengguna dan periode pembanding. Porsi sampel bergantung pada fasilitas yang terwakili.

Jika pasangan data pasien belum ada dan terdapat pasangan per mata untuk kedua penyedia, tampilan otomatis beralih ke **Tindakan per mata**. Coba “Cora, berapa jumlah tindakan LASIK per mata jaringan JEC?”. Angka JEC tingkat grup dari [laporan tahunan 2025 halaman 10](https://fliphtml5.com/JECEyeHospital/uwsc/FA_Upload_Annual_Report_Annual_Report_JEC_2025_-_Hires/) merupakan acuan yang ditinjau tersendiri. Angka grup tidak dibagi ke cabang. Tidak ada konversi jumlah mata menjadi pasien atau estimasi dari tarif dan omzet. Isian pembanding tetap opsional.

Uji pemantau dengan `python3 -B tools/briefing-sync/test_lasik_public.py` dan logika perbandingan dengan `node voice-dashboard/scripts/test-briefing-analysis.mjs`.

### Referensi internasional LASIK

Buka **Executive Briefing → Tanya CORA → Pesaing LASIK → Global**. Satu grafik menampilkan JEC, penyedia Asia dan pasar Eropa, beserta nominal dan pertumbuhan pendapatan tahunan. Pilih nama penyedia atau sebutkan wilayah untuk menyorot baris dan mendengar penjelasan CORA. Klik ↗ untuk membuka laporan sumber. JEC menampilkan pendapatan LASIK sebelum honor dokter, Aier meliputi semua layanan refraktif, dan Clarity menggabungkan beberapa metode laser untuk April–September. EuroEyes membandingkan Jerman dan Inggris untuk kategori bedah laser refraktif yang sama pada Januari–Juni. Tidak ada peringkat lintas penyedia. Wilayah tanpa angka yang relevan tidak ditampilkan. Bahasa sumber dan mata uang mengikuti laporan asli.

Sumber dan batasan data tertera di bawah grafik. Angka ini dikurasi secara manual pada 18 Desember 2026 di `voice-dashboard/src/executiveIntelligence/data/lasikGlobal.ts`. Sinkronisasi BEI dan pemantau volume Indonesia tidak memperbarui referensi ini.

### Asia Tenggara · SNEC

Ucapkan “Cora, berapa tarif LASIK di Singapura?” atau “Berapa pasien LASIK SNEC tahun 2014?”. [Tarif LASIK Bladeless](https://www.snec.com.sg/our-specialties/clinical-interests/refractive-surgery/lasik) dan [LASIK Xtra](https://www.snec.com.sg/our-specialties/clinical-interests/refractive-surgery/lasik-xtra) berlaku per mata per 24 Agustus 2026 dengan ketentuan pasien dan dokter yang tertera di sumber. [Audit resmi SNEC](https://www.snec.com.sg/our-specialties/clinical-interests/refractive-surgery/audit-and-research) memuat jumlah mata dan pasien yang diaudit pada 2014. Data audit dipisahkan dari tarif dan tidak digunakan untuk menghitung omzet atau pertumbuhan. Pendapatan seluruh layanan ISEC tidak digunakan sebagai pembanding LASIK.
