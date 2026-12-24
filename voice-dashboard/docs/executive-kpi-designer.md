# Membuat Executive KPI di CORA

Buka **Data Studio → Chart Library**. Untuk melihat grafik terpisah yang dipakai draf **JEC · Executive KPI · Designer**, cari **KPI YTD ·**. Grafik gabungan **JEC · KPI Rules YTD** tetap tersedia untuk perbandingan. Untuk membuat versi sendiri, mulai dari grafik baru.

Di kanvas Dashboard Designer, klik **Sumber** di samping Drill pada kartu KPI untuk melihat nama grafik, versi, dataset, kolom, agregasi dan status minimum. **Tampilkan di panel Chart Library** mencari grafik tersimpan itu untuk dipakai kembali. Untuk mengedit grafik sumber, buka Data Studio → Chart Library, cari namanya, lalu pilih **Buka Analyzer**.

Untuk membuat kartu dari awal, buka **Data Studio → Chart Library → Buat komponen KPI**, pilih visual lalu pilih dataset dan lanjut ke langkah 2. Jalur lengkap melalui **+ Chart baru** juga tersedia.

1. Pilih dataset. Di **Chart Types → Executive & Intelligence**, pilih satu visual. Sebelum kolom lengkap, bagian tengah menampilkan **Data contoh**. Setelah pemetaan lengkap, pratinjau beralih ke hasil dataset. Simpan setiap visual secara terpisah dan susun di Dashboard Designer.
2. Di **Properties → KPI Rules**, petakan Unit, Nama KPI, dan Skor / aktual. Misalnya, cabang, indikator, dan nilai. Nama kolom bebas.
3. Periksa agregasi Measure dan periode. MAX cocok bila hanya ada satu skor untuk setiap pasangan unit dan KPI. Jika ada beberapa bulan, filter satu periode terlebih dahulu. MAX memilih skor tertinggi, bukan skor terbaru. Label YTD tidak menghitung YTD.
4. Pilih metode penilaian. Skor dataset menerima bilangan bulat 1–5. Batas aktual membandingkan nilai agregat dengan empat batas. Aktual / target membandingkan persentase terhadap satu target positif. Untuk indikator yang semakin rendah semakin baik, centang opsi tersebut lalu susun batas menurun. Jika target dan arah berbeda per KPI, siapkan skor per baris di dataset atau gunakan grafik terpisah.
5. Atur label, warna, dan status minimum. Orb menghitung jumlah pasangan yang mencapai status minimum dibagi seluruh pasangan yang dilaporkan. Setiap pasangan berbobot sama. Hasil sampel atau hasil terpotong tidak digunakan. Maksimal 250 pasangan per grafik.
6. Biarkan narasi kosong untuk ringkasan otomatis atau gunakan misalnya “{LowestKPI} mencapai {LowestAchievement}. Sebanyak {BelowTarget} dari {TotalAssessment} penilaian masih di bawah {MinimumStatus}.” Variabel {Achievement} menunjukkan persentase keseluruhan.
7. Simpan grafik dan tambahkan ke dashboard baru di **Dashboard Designer**. Perbesar kartu sesuai kebutuhan. Klik dua kali kartu dalam mode edit untuk mengatur **Section Container**. Buka judul bagian untuk mengatur lebar, judul, urutan, atau opsi lipat. Perubahan di sini berlaku pada kartu tersebut. **Ikuti Chart Library** mengembalikan tata letak asal.
8. Simpan draf dan buka Preview. Uji filter unit, klik indikator atau status, lalu buka rincian. Status dan indikator memfilter matriks dalam komposisi yang sama. Rincian aktual tambahan membutuhkan pemetaan kolom Parquet, izin Analyze, dan satu baris per pasangan dalam draf internal. Viewer menggunakan hasil agregat.

## Menyusun kartu terpisah langsung di kanvas

Di Chart Library, buat dan simpan satu grafik untuk setiap baris berikut. Pilih satu jenis di Executive & Intelligence untuk setiap grafik KPI. Gunakan dataset, kolom, agregasi, urutan, batas hasil, filter dan aturan penilaian yang sama. Matikan filter internal setiap kartu dan gunakan latar transparan agar menyatu dengan kanvas. Simpan filter fasilitas sebagai grafik Dropdown dengan kategori yang sama dengan kolom unit.

| Grafik | Lebar × tinggi grid | Posisi |
| --- | --- | --- |
| Filter fasilitas | Slot di header HTML | Paling atas |
| Smart Narrative | 4 × 6 | Kiri |
| Executive Orb | 4 × 6 | Tengah |
| Status Distribution | 4 × 6 | Kanan |
| KPI Repeater | 12 × 7 | Baris berikutnya |
| Performance Matrix | 12 × 9 | Paling bawah |

Di Dashboard Designer, gunakan tampilan Cosmic. Tambahkan header HTML 12 × 2 dan seret filter ke slot header. Seret setiap grafik ke kanvas. Atur ukuran memakai pegangan sudut kartu dan posisi memakai bilah judul. Gunakan **Filter yang memengaruhi chart ini** untuk menghubungkan filter fasilitas ke kolom unit di semua kartu. Pilih interaksi otomatis untuk menghubungkan status dan indikator ke matriks pada halaman yang sama. Pada matriks, aktifkan **Bisa dilipat**. Simpan dan buka preview.

## Alternatif komposisi dalam satu kartu

Pilih Smart Narrative, lalu tambahkan komponen berikut melalui **Tambah komponen**. Atur lebar dalam satuan dari 12 kolom. Bagian yang tidak muat akan pindah ke baris berikutnya.

| Urutan | Bagian | Lebar |
| --- | --- | --- |
| 1 | Smart Narrative | 4 |
| 2 | Executive Orb | 4 |
| 3 | Status Distribution | 4 |
| 4 | KPI Repeater | 12 |
| 5 | Performance Matrix | 12 |

Aktifkan filter unit, latar cosmic, ikon dan grafik batang. Pilih Auto untuk jumlah kolom repeater. Centang **Bisa dilipat** pada matriks. Gunakan **KPI Scorecard** untuk menampilkan satu indikator tertentu dengan nama yang sama persis seperti dalam dataset.
