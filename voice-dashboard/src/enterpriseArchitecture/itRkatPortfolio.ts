import type { Activity } from './model';

const outcomes = {
  revenue: 'Financial',
  patient: 'Customer',
  process: 'Internal Process',
  team: 'Learning & Growth',
} as const;

type Quarter = 1 | 2 | 3 | 4;
type Initiative = {
  code: `IT-${string}`;
  title: string;
  opening: string;
  result: string;
  priority: string;
  score: string;
  quarters: [Quarter, Quarter];
  pages: string;
  outcome: keyof typeof outcomes;
  measure: string;
  target: string;
  unit: string;
  reference: string;
  milestones?: string;
  steps: [string, string][];
  partners: [string, string][];
  data: string;
  decision: string;
};

const initiatives: Initiative[] = [
  {
    code: 'IT-14',
    title: 'Satu ringkasan kinerja untuk direksi',
    opening: 'Mulai dari angka yang disepakati bersama, agar rapat kinerja membahas penyebab dan tindakan yang diperlukan.',
    result: 'Sediakan ringkasan capaian RKAT per unit, pendapatan dan margin per layanan, serta kinerja dokter. Angka awal menjadi acuan untuk mengukur hasil inisiatif lain.',
    priority: 'Fondasi awal',
    score: '3,45',
    quarters: [1, 1],
    pages: '21–22 dan 24–26',
    outcome: 'process',
    measure: 'Ketersediaan angka awal RKAT per unit uji',
    target: 'Tersedia pada akhir Q1',
    unit: '',
    reference: 'Dokumen menempatkan IT-14 paling awal sebagai fondasi pelaporan bagi tujuh inisiatif lain. Versi awal diperkirakan 3–4 bulan.',
    milestones: 'Q1 siapkan angka awal per unit agar hasil inisiatif lain dapat diukur sejak awal.',
    steps: [
      ['Sepakati angka', 'Tetapkan definisi, periode, dan pemilik setiap ukuran kinerja.'],
      ['Satukan ringkasan', 'Sajikan capaian RKAT, margin layanan, dan kinerja dokter dalam satu tampilan.'],
      ['Tinjau bersama', 'Cocokkan angka dengan laporan unit sebelum dipakai dalam rapat.'],
    ],
    partners: [['Finance', 'Validasi pendapatan, biaya, dan margin.'], ['Operational', 'Konfirmasi capaian unit bersama pimpinan layanan.'], ['HC', 'Sepakati informasi kinerja dokter yang boleh ditampilkan.']],
    data: 'Target RKAT per unit, ringkasan pendapatan dan biaya per layanan, data kunjungan, dan laporan kinerja dokter yang sudah disetujui.',
    decision: 'Tentukan penanggung jawab setiap angka dan unit pertama yang akan menyusun ringkasan kinerja.',
  },
  {
    code: 'IT-09',
    title: 'Optimasi kapasitas dokter, ruang, dan alat',
    opening: 'Gunakan kapasitas yang tersedia sebelum menambah jam layanan, ruang, atau alat.',
    result: 'Tunjukkan kapasitas terjadwal dan terpakai. Gunakan hasilnya untuk memperbaiki jadwal dokter, ruang konsultasi, kamar operasi, dan alat diagnostik.',
    priority: 'Prioritas 1',
    score: '4,15',
    quarters: [1, 3],
    pages: '17–18, 23, dan 26',
    outcome: 'process',
    measure: 'Utilisasi jam konsultasi per dokter',
    target: '≥85',
    unit: '%',
    reference: 'Target ≥85% per dokter berasal dari lampiran L10. Kebutuhan utilisasi muncul di sembilan lampiran.',
    milestones: 'Q1 pemetaan pemakaian ruang dan kamar operasi. Q3 uji penjadwalan lintas lokasi.',
    steps: [
      ['Petakan kapasitas', 'Bandingkan slot tersedia, jadwal terisi, dan pemakaian aktual.'],
      ['Cari slot kosong', 'Tinjau ruang, kamar operasi, dan alat yang paling sering kosong atau penuh.'],
      ['Uji jadwal baru', 'Coba penataan jadwal lintas lokasi dan komunikasikan perubahan kepada pasien.'],
    ],
    partners: [['Operational', 'Koordinasikan dokter, kamar operasi, dan diagnostik untuk uji jadwal.'], ['HC', 'Selaraskan jadwal dan cuti dokter.'], ['Finance', 'Nilai dampak kapasitas terhadap volume dan biaya.']],
    data: 'Jadwal dan cuti dokter, slot konsultasi, waktu operasi terjadwal dan aktual, serta pemakaian alat diagnostik.',
    decision: 'Pilih unit dan layanan dengan selisih terbesar antara kapasitas tersedia dan kapasitas terpakai.',
  },
  {
    code: 'IT-03',
    title: 'Tindak lanjut pasien dan konversi tindakan',
    opening: 'Pastikan pasien yang perlu kontrol atau masih mempertimbangkan tindakan mendapat tindak lanjut yang tepat.',
    result: 'Mulai dari pengingat dan konfirmasi janji melalui WhatsApp, lalu satukan tindak lanjut dari rekomendasi dokter sampai pasien membuat janji atau menjalani tindakan.',
    priority: 'Prioritas 2',
    score: '4,10',
    quarters: [1, 2],
    pages: '12–13, 23, dan 26',
    outcome: 'revenue',
    measure: 'Proporsi pasien yang berlanjut ke tindakan',
    target: '>10,21',
    unit: '%',
    reference: 'Target >10,21% berasal dari L2. Untuk kelanjutan uji coba, dokumen meminta perbaikan konversi dan ketidakhadiran dibanding kondisi awal unit uji.',
    milestones: 'Q1 pengingat dan konfirmasi janji. Q2 tindak lanjut pasien yang mempertimbangkan tindakan. Bandingkan konversi dan ketidakhadiran sebelum tahap berikutnya.',
    steps: [
      ['Ingatkan lebih awal', 'Kirim pengingat kontrol dan konfirmasi janji kepada pasien yang telah menyetujui komunikasi.'],
      ['Atur tindak lanjut', 'Bantu tim memprioritaskan pasien yang masih mempertimbangkan tindakan atau belum kembali kontrol.'],
      ['Tinjau hasil', 'Bandingkan tindak lanjut, kehadiran, dan tindakan yang akhirnya dijalani.'],
    ],
    partners: [['Marketing', 'Sepakati pesan, waktu tindak lanjut, dan pembagian tugas dengan PEC.'], ['Operational', 'Validasi rekomendasi dokter dan ketersediaan jadwal tindakan.'], ['Legal', 'Tinjau persetujuan pasien, akses, dan penggunaan data komunikasi.']],
    data: 'Rekomendasi tindakan yang tercatat, tanggal janji dan kehadiran, status tindak lanjut, serta persetujuan komunikasi pasien.',
    decision: 'Sepakati satu jalur layanan untuk uji coba dan kondisi awal konversi serta ketidakhadiran yang akan dipakai.',
  },
  {
    code: 'IT-04',
    title: 'Skrining, rujukan, dan kemitraan pasien',
    opening: 'Lihat kegiatan skrining dan kemitraan mana yang menghasilkan kunjungan dan tindakan.',
    result: 'Perluas EyeCheck dan sediakan cara bagi mitra untuk mengirim rujukan serta mengetahui tindak lanjutnya. Catat asal pasien dari skrining sampai pendaftaran.',
    priority: 'Prioritas 3',
    score: '3,95',
    quarters: [2, 2],
    pages: '13–14, 23, dan 26',
    outcome: 'revenue',
    measure: 'Jumlah pemeriksaan EyeCheck per bulan di unit acuan',
    target: '100',
    unit: 'pemeriksaan per bulan',
    reference: 'L2 mengusulkan 100 EyeCheck per bulan dan minimal empat kegiatan Goes to School per tahun. Kebutuhan skrining dan rujukan muncul di sepuluh lampiran.',
    steps: [
      ['Catat titik masuk', 'Kenali peserta dari skrining, kegiatan sekolah, kampanye, atau mitra rujukan.'],
      ['Tindak lanjuti', 'Beri mitra cara yang jelas untuk mengirim dan memantau rujukan sesuai kewenangan.'],
      ['Ukur hasil kegiatan', 'Lihat berapa rujukan berlanjut ke kunjungan dan tindakan.'],
    ],
    partners: [['Marketing', 'Koordinasikan kegiatan EyeCheck, kampanye, dan penelusuran asal pasien.'], ['BisDev', 'Tetapkan kelompok dokter, klinik, optik, atau perusahaan untuk uji rujukan.'], ['Operational', 'Hubungkan rujukan dengan pendaftaran serta tindak lanjut layanan.']],
    data: 'Daftar kegiatan skrining, asal rujukan, status pendaftaran dan tindak lanjut, serta hasil kunjungan atau tindakan.',
    decision: 'Pilih kegiatan EyeCheck dan kelompok mitra pertama untuk menguji hubungan rujukan dengan kunjungan.',
  },
  {
    code: 'IT-05',
    title: 'Suara pasien dan penyelesaian keluhan',
    opening: 'Gunakan masukan pasien untuk menemukan layanan yang perlu diperbaiki dan pastikan keluhan ditangani sampai selesai.',
    result: 'Kirim survei setelah kunjungan, sediakan kanal ulasan bagi pasien, dan tetapkan penanggung jawab serta waktu penyelesaian setiap keluhan.',
    priority: 'Hasil cepat',
    score: '3,65',
    quarters: [1, 2],
    pages: '14–15, 23, dan 26',
    outcome: 'patient',
    measure: 'Keluhan yang selesai dalam dua hari kerja',
    target: '≥95',
    unit: '%',
    reference: 'Target ≥95% dalam dua hari kerja berasal dari L12. Target kepuasan dan ulasan berbeda antarunit.',
    milestones: 'Q1 survei kepuasan dan permintaan ulasan. Q2 penugasan dan pemantauan tenggat keluhan.',
    steps: [
      ['Dengarkan pasien', 'Kirim survei kepuasan setelah kunjungan dan permintaan ulasan secara konsisten.'],
      ['Tindak lanjuti keluhan', 'Teruskan masukan yang memerlukan tindakan ke tim yang bertanggung jawab.'],
      ['Pelajari pola', 'Tinjau jenis keluhan, waktu penyelesaian, dan masalah berulang bersama unit.'],
    ],
    partners: [['Operational', 'Tetapkan petugas penanganan dan alur eskalasi bersama Komite Mutu.'], ['Marketing', 'Siapkan survei serta cara meminta ulasan secara konsisten.']],
    data: 'Data kunjungan yang memenuhi syarat untuk survei, hasil survei, ulasan, jenis keluhan, dan waktu penyelesaian.',
    decision: 'Sepakati standar tanggapan dan siapa yang memantau keluhan lewat tenggat.',
  },
  {
    code: 'IT-08',
    title: 'Tarif, paket layanan, dan komposisi penjamin',
    opening: 'Nilai paket dan tarif dari pemakaian serta marginnya, dengan gambaran yang jelas tentang tiap kelompok penjamin.',
    result: 'Uji pengelolaan paket dan promo di kasir, lalu tinjau pemakaian kuota BPJS, komposisi penjamin, dan perbandingan tarif dengan biaya.',
    priority: 'Pendukung pendapatan',
    score: '3,65',
    quarters: [2, 3],
    pages: '17, 23, dan 26',
    outcome: 'revenue',
    measure: 'Pertumbuhan pengguna tarif bundling di unit acuan',
    target: '+20',
    unit: '%',
    reference: 'Kenaikan pengguna tarif bundling +20% adalah target L11. Penilaian paket juga perlu mempertimbangkan margin dan tarif penjamin.',
    milestones: 'Q2 paket dan promo. Q3 tinjau kuota BPJS dan komposisi penjamin.',
    steps: [
      ['Tata paket', 'Tetapkan isi, harga, masa berlaku, dan syarat paket yang akan diuji.'],
      ['Pantau pemakaian', 'Lihat transaksi paket, promo, dan margin per layanan.'],
      ['Tinjau penjamin', 'Bandingkan tarif, biaya tindakan, dan kuota BPJS sebagai bahan evaluasi.'],
    ],
    partners: [['Finance', 'Setujui tarif dan cara menghitung margin paket.'], ['Marketing', 'Tetapkan paket dan promo yang akan diuji.'], ['BisDev', 'Selaraskan paket dengan kerja sama penjamin dan perusahaan.'], ['Operational', 'Uji alur pendaftaran, kasir, dan layanan BPJS.']],
    data: 'Daftar tarif dan paket, transaksi kasir, komposisi penjamin, pemakaian kuota BPJS, dan biaya tindakan.',
    decision: 'Pilih paket awal dan sepakati batas margin yang menjadi dasar evaluasi.',
  },
  {
    code: 'IT-10',
    title: 'Biaya bahan per tindakan dan persediaan',
    opening: 'Ketahui selisih pemakaian bahan terhadap standar sebelum selisih tersebut menekan margin.',
    result: 'Tetapkan paket bahan habis pakai per tindakan, pantau pemakaian aktual, dan gunakan informasi stok serta harga pemasok untuk mengendalikan biaya.',
    priority: 'Efisiensi biaya',
    score: '3,50',
    quarters: [2, 4],
    pages: '18–19 dan 23–26',
    outcome: 'process',
    measure: 'Kepatuhan terhadap paket bahan habis pakai standar',
    target: '≥90',
    unit: '%',
    reference: 'Kepatuhan paket ≥90% berasal dari L16. Dokumen menempatkan proyek ini dalam perbaikan biaya dan margin.',
    milestones: 'Q2 paket bahan standar per tindakan. Q4 batas stok, pengingat kedaluwarsa, dan permintaan penawaran pemasok.',
    steps: [
      ['Sepakati standar', 'Tetapkan kebutuhan bahan per tindakan bersama tim operasi dan Komite Medik.'],
      ['Bandingkan pemakaian', 'Catat pemakaian aktual dan tinjau selisih per tindakan.'],
      ['Atur persediaan', 'Gunakan batas stok, pengingat kedaluwarsa, dan perbandingan pemasok.'],
    ],
    partners: [['Operational', 'Koordinasikan uji di kamar operasi dan persetujuan substitusi bahan.'], ['Finance', 'Validasi biaya standar, selisih biaya, dan efek pada margin.'], ['Procurement', 'Bandingkan harga dan alternatif pemasok.'], ['Logistik', 'Tetapkan batas stok dan pengingat kedaluwarsa.']],
    data: 'Daftar paket bahan per tindakan, pemakaian aktual, biaya dan harga pemasok, data kedaluwarsa, serta posisi stok.',
    decision: 'Tentukan jenis tindakan pertama dan cara menyetujui perubahan bahan sebelum paket diuji.',
  },
  {
    code: 'IT-02',
    title: 'Waktu layanan dan antrean pasien',
    opening: 'Temukan titik tunggu yang paling menghambat perjalanan pasien dari datang hingga selesai dilayani.',
    result: 'Pantau waktu setiap tahap layanan, tampilkan antrean, dan gunakan hasilnya untuk menata alur pasien serta mengevaluasi ketepatan jadwal.',
    priority: 'Alur layanan',
    score: '3,45',
    quarters: [3, 3],
    pages: '11–12, 23, dan 26',
    outcome: 'patient',
    measure: 'Waktu perjalanan pasien di unit acuan',
    target: '≤90',
    unit: 'menit',
    reference: 'Target ≤90 menit ada di L6 dan L11. Unit lain menggunakan ukuran waktu yang berbeda.',
    steps: [
      ['Ukur tiap tahap', 'Catat waktu dari pendaftaran, pemeriksaan, konsultasi, hingga farmasi atau kasir.'],
      ['Tunjukkan titik tunggu', 'Identifikasi tahap dan jam dengan penumpukan pasien.'],
      ['Ubah alur dan ukur ulang', 'Bandingkan waktu layanan sebelum dan sesudah perubahan.'],
    ],
    partners: [['Operational', 'Libatkan pendaftaran, poli, diagnostik, farmasi, dan kasir dalam uji alur.'], ['IT', 'Tampilkan waktu antre dan titik layanan yang melewati batas waktu.']],
    data: 'Waktu masuk dan selesai pada setiap tahap, jadwal dokter, antrean per jam, dan hasil pengukuran perjalanan pasien sebelum uji.',
    decision: 'Pilih satu alur layanan yang akan diukur dari awal sampai akhir.',
  },
  {
    code: 'IT-15',
    title: 'Penjualan dan persediaan optik',
    opening: 'Bantu toko memilih produk yang tepat dan lebih mudah melayani pasien yang membawa resep dari klinik.',
    result: 'Gabungkan informasi penjualan, margin, dan ketersediaan per toko. Uji alur resep kacamata dari klinik sampai transaksi optik.',
    priority: 'Pertumbuhan layanan optik',
    score: '3,45',
    quarters: [3, 3],
    pages: '22–24 dan 26',
    outcome: 'revenue',
    measure: 'Pertumbuhan pendapatan optik di unit acuan',
    target: '+15',
    unit: '%',
    reference: 'L1 menetapkan target pendapatan +15%, margin kotor 47%, dan pemenuhan ≥85%. Prioritas pengujian Q3 adalah analitik optik dan alur resep ke kasir optik.',
    steps: [
      ['Pahami penjualan toko', 'Tinjau produk, merek, dan kelas toko menurut volume serta margin.'],
      ['Jaga ketersediaan', 'Kenali produk yang cepat habis dan tingkat pemenuhan pesanan.'],
      ['Sambungkan resep', 'Uji alur resep kacamata dari klinik sampai transaksi optik.'],
    ],
    partners: [['Optik', 'Pilih toko uji dan verifikasi alur resep.'], ['Procurement', 'Tinjau pilihan produk dan kecukupan stok.'], ['Finance', 'Validasi pendapatan dan margin per toko.'], ['Marketing', 'Tinjau konversi pengunjung menjadi pembeli.']],
    data: 'Penjualan, margin, stok, dan pemenuhan pesanan per toko serta rujukan resep dari klinik.',
    decision: 'Pilih kelas toko dan kelompok produk untuk pengukuran pertama.',
  },
  {
    code: 'IT-01',
    title: 'Pendaftaran digital dan layanan mandiri',
    opening: 'Kurangi pekerjaan di loket dengan memberi pasien pilihan untuk mendaftar dan menyiapkan kunjungan lebih awal.',
    result: 'Mulai dari pendaftaran via WhatsApp, lanjutkan antrean Mobile JKN dan pemeriksaan administrasi asuransi, lalu uji kios dan pembayaran mandiri.',
    priority: 'Akses layanan',
    score: '3,30',
    quarters: [1, 4],
    pages: '10–11 dan 24–26',
    outcome: 'patient',
    measure: 'Proporsi registrasi digital di unit acuan',
    target: '≥50',
    unit: '%',
    reference: 'L2 menargetkan ≥50% registrasi digital dan L7 ≥40%. L9 punya target Mobile JKN ≥80% yang diukur terpisah.',
    milestones: 'Q1 pendaftaran WhatsApp. Q2 antrean Mobile JKN dan pemeriksaan syarat asuransi. Q4 kios dan pembayaran mandiri.',
    steps: [
      ['Permudah pendaftaran', 'Berikan opsi untuk membuat janji dan mendaftar sebelum pasien datang.'],
      ['Siapkan administrasi', 'Uji alur Mobile JKN dan pemeriksaan syarat asuransi.'],
      ['Percepat kedatangan', 'Uji kios serta pembayaran mandiri dan siapkan bantuan bagi pasien yang membutuhkan.'],
    ],
    partners: [['Operational', 'Sepakati alur pendaftaran, rekam medis, dan layanan BPJS.'], ['Finance', 'Uji pembayaran mandiri dan pencatatan kasir.'], ['Marketing', 'Siapkan komunikasi cara mendaftar bagi pasien.'], ['Legal', 'Tinjau persetujuan dan penggunaan data pasien.']],
    data: 'Jumlah registrasi per kanal, waktu layanan loket, penggunaan Mobile JKN, dan status persiapan administrasi asuransi.',
    decision: 'Pilih unit uji dan tetapkan ukuran registrasi digital sebelum mengubah alur di loket.',
  },
  {
    code: 'IT-06',
    title: 'Mutu klinis dan keselamatan pasien',
    opening: 'Beri pimpinan layanan gambaran yang rutin dan konsisten tentang hasil tindakan serta kejadian yang perlu ditinjau.',
    result: 'Sediakan pencatatan hasil operasi, pelaporan insiden, dan daftar tindak lanjut mutu yang bisa ditinjau oleh tim berwenang.',
    priority: 'Mutu dan keselamatan',
    score: '3,30',
    quarters: [3, 3],
    pages: '15–16, 24, dan 26',
    outcome: 'process',
    measure: 'Proporsi komplikasi operasi katarak di unit acuan',
    target: '≤1,5',
    unit: '%',
    reference: 'Beberapa lampiran memakai batas ≤1,5%. Unit lain memakai hingga ≤2%. Komite Medik dan Komite Mutu perlu menegaskan definisi sebelum membandingkan hasil.',
    steps: [
      ['Sepakati ukuran', 'Tetapkan definisi hasil operasi, komplikasi, dan jadwal tindak lanjut.'],
      ['Tinjau hasil tindakan', 'Gunakan laporan berkala untuk memilih kasus yang perlu ditelaah.'],
      ['Pantau perbaikan', 'Catat insiden, tindakan perbaikan, serta jadwal peninjauan prosedur.'],
    ],
    partners: [['Operational', 'Koordinasikan definisi dan tinjauan kasus bersama Komite Medik, Komite Mutu, dan Rekam Medis.'], ['Legal', 'Tinjau kewenangan akses dan perlindungan informasi pasien.']],
    data: 'Ringkasan tindakan, hasil pemeriksaan penglihatan yang berwenang, pencatatan komplikasi, laporan insiden, dan daftar tindakan perbaikan.',
    decision: 'Sepakati unit uji, definisi ukuran klinis, dan pihak yang akan meninjau hasilnya.',
  },
  {
    code: 'IT-07',
    title: 'Pengembangan layanan unggulan',
    opening: 'Uji apakah layanan unggulan menjangkau pasien yang sesuai dan memberi hasil yang layak untuk dikembangkan.',
    result: 'Dukung layanan myopia dan dry eye dari rekomendasi hingga kunjungan tindak lanjut. Pantau pemakaian, pendapatan, dan biaya layanan sebelum memperluas cakupan.',
    priority: 'Pertumbuhan layanan',
    score: '3,25',
    quarters: [3, 4],
    pages: '16–17, 24, dan 26',
    outcome: 'revenue',
    measure: 'Waktu menuju imbal hasil positif',
    target: '≤12',
    unit: 'bulan',
    reference: 'L6 mengusulkan imbal hasil positif dalam 12 bulan dan target 84 pasien untuk Dry Eye Spa. Uji wisata medis pada Q4 tercantum sebagai usulan untuk Orbita.',
    milestones: 'Q3 uji alur layanan myopia dan dry eye. Q4 pertimbangkan uji layanan premium dan wisata medis sesuai kesiapan unit.',
    steps: [
      ['Pilih layanan awal', 'Sepakati layanan dan kriteria pasien bersama dokter.'],
      ['Pantau tindak lanjut', 'Catat rekomendasi, kunjungan, dan kepatuhan program.'],
      ['Tinjau kelayakan', 'Bandingkan pemakaian, pendapatan, dan biaya sebelum memperluas layanan.'],
    ],
    partners: [['Operational', 'Sepakati alur layanan bersama dokter, PEC, dan pendaftaran.'], ['Marketing', 'Siapkan edukasi pasien yang sesuai.'], ['Finance', 'Validasi biaya dan imbal hasil layanan.'], ['Optik', 'Koordinasikan dukungan optik untuk layanan myopia.']],
    data: 'Rekomendasi layanan, kunjungan dan tindak lanjut, pendapatan dan biaya per layanan, serta definisi imbal hasil yang disepakati.',
    decision: 'Tentukan layanan pertama dan ukur pemakaian serta biaya pada unit yang bersedia menjalankan uji.',
  },
  {
    code: 'IT-12',
    title: 'Hasil pemeriksaan digital dan pengurangan kertas',
    opening: 'Permudah pasien menerima hasil dan kuitansi, sekaligus mengurangi pekerjaan cetak dan pengarsipan.',
    result: 'Uji pengiriman hasil dan kuitansi lewat kanal yang aman, lalu pindahkan formulir dan surat rutin ke proses digital dengan persetujuan yang sesuai.',
    priority: 'Hasil cepat dan efisiensi',
    score: '3,25',
    quarters: [1, 4],
    pages: '20–21 dan 24–26',
    outcome: 'process',
    measure: 'Proporsi hasil pemeriksaan yang tersedia secara digital',
    target: '80',
    unit: '%',
    reference: 'L7 menargetkan 80% hasil pemeriksaan tersedia online dan 90% surat tanpa kertas. Sasaran penghematan listrik dan air perlu diukur terpisah.',
    milestones: 'Q1 hasil pemeriksaan dan kuitansi digital. Q4 persetujuan surat dan tanda tangan digital.',
    steps: [
      ['Mulai dari hasil dan kuitansi', 'Sediakan jalur aman untuk pasien menerima dokumen setelah kunjungan.'],
      ['Kurangi formulir kertas', 'Pilih formulir rutin yang dapat dipindah ke alur digital.'],
      ['Tata surat dan persetujuan', 'Uji surat internal dan tanda tangan digital sesuai kebutuhan.'],
    ],
    partners: [['Operational', 'Tentukan hasil yang boleh dikirim bersama diagnostik dan Rekam Medis.'], ['Finance', 'Validasi kuitansi digital dengan kasir.'], ['Legal', 'Tinjau persetujuan, akses dokumen, dan tanda tangan digital.']],
    data: 'Jumlah dokumen dan hasil yang dapat dikirim, status pengiriman, penggunaan kertas, dan daftar surat yang memerlukan tanda tangan.',
    decision: 'Pilih jenis hasil dan kuitansi yang bisa diuji terlebih dahulu dan sepakati pihak yang menyetujui pengiriman.',
  },
  {
    code: 'IT-13',
    title: 'Kompetensi, pelatihan, dan jadwal staf',
    opening: 'Lihat kesiapan tim dan celah pelatihan sebelum memengaruhi jam layanan.',
    result: 'Pantau pelatihan, sertifikasi, dan kesiapan staf di tiap unit. Bandingkan jadwal, lembur, dan beban kerja untuk menentukan kebutuhan pendampingan.',
    priority: 'Kesiapan tim',
    score: '3,15',
    quarters: [4, 4],
    pages: '21, 24, dan 26',
    outcome: 'team',
    measure: 'Jam pelatihan per staf di unit acuan',
    target: '25',
    unit: 'jam per staf',
    reference: 'Target 25 jam pelatihan per staf berasal dari L7. Kompetensi, pelatihan, lembur, dan produktivitas muncul dalam 12 lampiran.',
    steps: [
      ['Petakan kebutuhan', 'Identifikasi kompetensi inti dan kelompok yang memerlukan pelatihan.'],
      ['Pantau kesiapan', 'Tampilkan jam pelatihan, status sertifikasi, dan ketersediaan pengganti.'],
      ['Tinjau beban kerja', 'Bandingkan jadwal, lembur, dan volume layanan untuk menindaklanjuti selisih.'],
    ],
    partners: [['HC', 'Tetapkan ukuran kompetensi dan pelatihan yang akan dipakai.'], ['Operational', 'Koordinasikan jadwal dan kesiapan tim bersama pimpinan unit.'], ['Finance', 'Validasi data lembur dan pembanding anggarannya.']],
    data: 'Status sertifikasi, jam pelatihan, jadwal kerja, lembur, dan volume layanan dengan akses yang sesuai.',
    decision: 'Pilih kelompok staf pertama dan sepakati laporan kesiapan yang akan ditinjau pada akhir uji.',
  },
  {
    code: 'IT-11',
    title: 'Pemeliharaan dan kesiapan alat medis',
    opening: 'Jaga alat siap digunakan dengan memantau pemeliharaan terjadwal dan penyebab alat berhenti beroperasi.',
    result: 'Catat jadwal pemeliharaan, kalibrasi, waktu alat tidak bisa dipakai, dan tindak lanjut perbaikan. Mulai setelah migrasi data aset dari Albedo ke Vlexio selesai.',
    priority: 'Efisiensi biaya dan kesiapan alat',
    score: '2,95',
    quarters: [4, 4],
    pages: '19–20 dan 24–26',
    outcome: 'process',
    measure: 'Proporsi waktu alat medis tidak siap digunakan',
    target: '≤5',
    unit: '%',
    reference: 'Batas ≤5% muncul di L6 dan L11. Estimasi modul 3–4 bulan dihitung setelah migrasi aset selesai.',
    steps: [
      ['Rapikan daftar alat', 'Pastikan identitas, lokasi, dan riwayat alat tersedia setelah migrasi aset.'],
      ['Susun jadwal', 'Catat kalender pemeliharaan, kalibrasi, dan tenggat perbaikan.'],
      ['Pantau gangguan', 'Tinjau durasi alat berhenti, penyebab berulang, dan tindak lanjut penyedia.'],
    ],
    partners: [['Operational', 'Libatkan Biomedis, kamar operasi, dan diagnostik dalam pengujian pemeliharaan.'], ['Finance', 'Validasi daftar aset bersama tim pengelola aset.'], ['Procurement', 'Tinjau kontrak pemeliharaan dan tanggapan penyedia.']],
    data: 'Daftar aset hasil migrasi, jadwal kalibrasi, riwayat perbaikan, durasi gangguan, dan kontrak pemeliharaan.',
    decision: 'Konfirmasi kesiapan migrasi aset dan pilih kelompok alat kritis untuk uji coba.',
  },
];

const quarterMonths = [1, 4, 7, 10];
const quarterStarts = ['2027-01-01', '2027-04-01', '2027-07-01', '2027-10-01'];
const quarterEnds = ['2027-03-31', '2027-06-30', '2027-09-30', '2027-12-31'];
const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function initiativeCover(code: string) {
  return `<div data-layout="briefing-image"><img src="/rkat-art/${code.toLowerCase()}.webp" alt=""></div>`;
}

export function refreshItPortfolioCover(activity: Activity): Activity {
  const code = /^rkat-it-2027-(it-(?:0[1-9]|1[0-5]))$/.exec(activity.id)?.[1];
  const originalCover = '<div data-layout="briefing-orb"></div>';
  if (!code || !activity.notesHtml?.split('<hr', 1)[0].includes(originalCover)) return activity;
  return { ...activity, notesHtml: activity.notesHtml.replace(originalCover, initiativeCover(code)) };
}

function presentation(initiative: Initiative, windowLabel: string) {
  const cards = initiative.steps.map(([title, description], index) => `
        <div><strong>0${index + 1}</strong><h3>${escapeHtml(title)}</h3><p>${escapeHtml(description)}</p></div>`).join('');
  const targetLabel = initiative.unit === '%' ? `${initiative.target}%` : [initiative.target, initiative.unit].filter(Boolean).join(' ');
  const partners = initiative.partners.map(([division, description]) =>
    `<li><strong>${escapeHtml(division)}</strong> · ${escapeHtml(description)}</li>`).join('');
  return `
    <div data-layout="briefing-slide">
      <div data-layout="briefing-cover">
        <div>
          <p><strong>RKAT 2027 · DIVISI IT / ${initiative.code}</strong></p>
          <h2>${escapeHtml(initiative.title)}</h2>
          <p>${escapeHtml(initiative.opening)}</p>
        </div>
        ${initiativeCover(initiative.code)}
      </div>
      <div data-layout="metrics">
        <div><h3>${escapeHtml(initiative.priority)}</h3><p>Posisi dalam usulan RKAT</p></div>
        <div><h3>${initiative.score} / 5</h3><p>Skor usulan dalam dokumen</p></div>
        <div><h3>${windowLabel} 2027</h3><p>Periode indikatif</p></div>
      </div>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>RENCANA PELAKSANAAN</strong></p>
      <h2>Apa yang dilakukan di unit uji</h2>
      <div data-layout="briefing-path">${cards}
      </div>
      <div data-layout="callout"><p>${escapeHtml(initiative.result)}</p></div>
      <p>${escapeHtml(initiative.milestones ?? 'Mulai di satu unit. Tinjau hasilnya bersama pemilik proses sebelum memperluas penerapan.')}</p>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>UKURAN HASIL DAN KEPUTUSAN</strong></p>
      <h2>${escapeHtml(initiative.measure)}</h2>
      <div data-layout="columns">
        <div>
          <h3>${escapeHtml(targetLabel)}</h3>
          <p>${escapeHtml(initiative.reference)}</p>
        </div>
        <div>
          <h3>Kolaborasi</h3>
          <ul>${partners}</ul>
        </div>
      </div>
      <div data-layout="callout"><p><strong>Keputusan yang diminta</strong> · ${escapeHtml(initiative.decision)}</p></div>
      <p>Sumber RKAT IT, hal. ${initiative.pages}. Biaya menunggu estimasi waktu tim dan penawaran vendor.</p>
    </div>
  `;
}

export const itRkatPortfolio: Activity[] = initiatives.map(initiative => {
  const [first, last] = initiative.quarters;
  const windowLabel = first === last ? `Q${first}` : `Q${first}–Q${last}`;
  return {
    id: `rkat-it-2027-${initiative.code.toLowerCase()}`,
    year: 2027,
    entity: 'div-IT',
    name: `${initiative.code} · ${initiative.title}`,
    pic: 'Usulan · Koordinator Divisi IT',
    ownerDivision: 'IT',
    kpi: '',
    target: initiative.result,
    perspective: '',
    notes: `${initiative.opening} ${initiative.result} Periode indikatif ${windowLabel} 2027. ${initiative.reference}`,
    notesHtml: presentation(initiative, windowLabel),
    data: initiative.data,
    roles: initiative.partners.map(([department, description]) => ({ department, description, pic: '' })),
    volume: 0,
    price: 0,
    cost: 0,
    from: quarterMonths[first - 1],
    to: last * 3,
    startDate: quarterStarts[first - 1],
    endDate: quarterEnds[last - 1],
    outcomeChange: initiative.outcome,
    suggestedPerspective: outcomes[initiative.outcome],
    outcomeMeasure: initiative.measure,
    outcomeTarget: initiative.target,
    outcomeUnit: initiative.unit,
    outcomeDate: quarterEnds[last - 1],
    patientTarget: null,
    revenueTarget: null,
    budget: [],
  };
});
