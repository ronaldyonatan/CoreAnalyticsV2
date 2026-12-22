// Versions are reconstructed from dashboard image tags and source changes in
// Git. These dates are Git snapshot dates, not unverified registry push times.
export const RELEASE_NOTES_VERSION = '1.4.0';

export interface ReleaseNote {
  version: string;
  date: string;
  title: string;
  summary: string;
  sections: readonly { title: string; items: readonly string[] }[];
  evidence: { label: string; references: readonly string[]; description: string };
}

const RELEASE_1_0_4: ReleaseNote = {
  version: '1.0.4',
  date: '2026-11-04',
  title: 'Satu pengalaman, delapan karakter visual',
  summary: 'Theme yang lebih konsisten, identitas orbital yang berbeda, serta informasi pembaruan yang kini mudah dijangkau dari Login Portal.',
  sections: [
    {
      title: 'Fitur baru',
      items: [
        'Lunar Eclipse menghadirkan orb gerhana dengan corona ice-cyan, partikel orbit, dan atmosfer indigo–violet yang selaras dengan logo CoreAnalytics.',
        'Delapan pilihan theme tersedia: Cosmic Black, Aurora, Solaris, Obsidian, Quartz, Horizon, Skywave, dan Lunar Eclipse.',
        'Nomor versi di header Login Portal dapat diklik untuk membuka catatan perubahan dan memilih arsip versi sebelumnya.',
      ],
    },
    {
      title: 'Peningkatan',
      items: [
        'Theme System dipusatkan agar warna, permukaan, dan kontrol tetap konsisten saat berganti theme di berbagai halaman.',
        'Orb Skywave memiliki kedalaman permukaan, aliran plasma cyan–violet, bintang, dan glow yang lebih lembut.',
        'Animasi Lunar Eclipse diperlambat sekitar 25%: corona 12 detik, partikel 24 detik, dan atmosfer 22 detik.',
        'Nama tampilan Horizon dan Skywave disederhanakan; pilihan theme yang sudah tersimpan tetap kompatibel.',
        'Theme chooser menyesuaikan ruang layar, menyediakan scroll, dan mendukung panah, Home/End, serta Escape.',
      ],
    },
    {
      title: 'Perbaikan',
      items: [
        'Judul, nama akun, dan nilai YTD tahun sebelumnya pada Profit & Loss Skywave diperjelas, termasuk saat fullscreen.',
        'Daftar theme tidak lagi terpotong di layar pendek atau ponsel.',
        'Animasi Lunar Eclipse tetap aktif saat Reduced Motion macOS menyala, sesuai pilihan animasi penuh khusus Lunar.',
        'Nomor versi aplikasi diselaraskan dengan konfigurasi tag image v1.0.4; ketidaksesuaian versi diperiksa sebelum build.',
      ],
    },
  ],
  evidence: {
    label: 'Catatan versi aplikasi saat ini',
    references: ['1308b46', 'Perubahan lokal V1.0.4'],
    description: 'Dirangkum dari refactor Theme System yang tersimpan di Git dan penyesuaian Login Portal yang dikerjakan setelahnya. Catatan ini bukan bukti waktu upload image ke registry.',
  },
};

const RELEASE_1_1_0: ReleaseNote = {
  // The release file is hot-reloaded in development; Vite's config-defined
  // package version is fixed until the dev server restarts.
  version: '1.1.0',
  date: '2026-11-15',
  title: 'Dari data hingga dashboard dalam satu ruang kerja',
  summary: 'Lobby baru, pengelolaan data dan akses, pembuatan chart serta Dashboard Designer menyatukan perjalanan analisis CoreAnalytics.',
  sections: [
    {
      title: 'Fitur baru',
      items: [
        'Lobby menjadi halaman awal setelah login, dengan akses ke dashboard, Data Studio, akun, panduan, dan menu administrasi sesuai izin pengguna.',
        'Dashboard Designer memungkinkan penyusunan dashboard dari Chart Library dengan layout drag-and-drop, pengaturan ukuran, konten, beberapa halaman, serta penyimpanan dan pembukaan kembali.',
        'Chart Library menyediakan filter dropdown dan tanggal untuk digunakan dalam dashboard, dengan pencarian dan kategori chart yang dapat dilipat.',
        'Dataset dapat dibuat dari tabel atau view; percobaan DEV untuk SQL Server juga menyediakan editor SQL dengan pewarnaan sintaks, saran kolom, dan pratinjau hasil.',
        'Dashboard hasil Designer dapat dibagikan menggunakan kontrol ownership dan sharing seperti pada Dataset dan Pipeline.',
      ],
    },
    {
      title: 'Peningkatan',
      items: [
        'Pengaturan ownership dan sharing diperluas pada objek Data Studio; pemilik mengatur akses, sementara izin sumber data tetap diperiksa.',
        'Scheduler dan worker memperoleh jalur BEAM bertanda tangan untuk operasi metadata dan pekerjaan di lingkungan DEV.',
        'Katalog dan panel menu menggunakan tampilan yang lebih konsisten, dengan animasi transisi antara Lobby dan Data Studio.',
        'Asisten suara menggunakan nama CORA; Spotlight Lobby dan Data Studio dipisahkan, dan narasi Executive Briefing mengikuti pilihan bahasa Inggris atau Indonesia.',
        'Pemilih bahasa tersedia di login, Lobby, dan Data Studio; terjemahan antarmuka dan perintah suara lainnya masih dilengkapi.',
        'Animasi tema dan beban rendering Aurora disesuaikan agar pengalaman lebih nyaman.',
      ],
    },
    {
      title: 'Catatan penggunaan',
      items: [
        'Sharing dashboard memerlukan akses terpisah ke chart dan dataset sumber agar isi dashboard dapat dimuat.',
        'Integrasi SQL, sharing dashboard, worker BEAM, dan alur viewer masih memerlukan pengujian menyeluruh pada lingkungan target sebelum penggunaan produksi.',
        'SQL Query Dataset pada mode DEV berjalan menggunakan izin akun Connection; gunakan akun sumber yang dibatasi sesuai kebutuhan.',
      ],
    },
  ],
  evidence: {
    label: 'Ringkasan perubahan sejak 1.0.4',
    references: ['baseline-before-ownership', 'cac0fae', 'ee69811', 'Perubahan lokal sampai 15 November 2026'],
    description: 'Disusun dari riwayat Git dan perubahan lokal. Tanggal menunjukkan penyusunan catatan; bukan bukti image telah dibangun atau dipublikasikan.',
  },
};

const RELEASE_1_2_0: ReleaseNote = {
  version: '1.2.0',
  date: '2026-11-26',
  "title": "Native Data Intelligence",
  "summary": "Data Studio native PostgreSQL dan Parquet dengan katalog koneksi dan pengalaman kerja yang lebih konsisten.",
  "sections": [
    {
      "title": "Fitur baru",
      "items": [
        "Metadata Data Studio menggunakan jalur native PostgreSQL dan output Parquet; worker, scheduler dan reader dipisahkan dalam layanan native.",
        "Katalog connector diperluas dengan BigQuery, Azure SQL, MySQL, MariaDB dan preview konektor enterprise.",
        "Connection Universe menyajikan katalog connector per kategori, logo dan visual orbit yang mengikuti theme."
      ]
    },
    {
      "title": "Peningkatan",
      "items": [
        "Inspector Connections, Datasets dan ETL menggunakan layout konsisten; header katalog lebih compact.",
        "Avatar owner dan pengelolaan ACL STORED serta Pipeline dipulihkan; owner ETL Output mengikuti Pipeline asal.",
        "Filter kolom Include/Exclude dan pemilihan banyak nilai tersedia kembali pada preview STORED dan ETL."
      ]
    },
    {
      "title": "Catatan penggunaan",
      "items": [
        "Filter STORED dan ETL hanya berlaku pada halaman preview, bukan seluruh Parquet.",
        "Sharing independen ETL Output dan akses snapshot STORED bagi penerima sharing belum dinyatakan selesai; izin sumber dan PDP tetap berlaku.",
        "Validasi koneksi enterprise, izin Viewer/Editor, migration dan smoke test production masih diperlukan.",
        "Tanggal catatan bukan bukti publikasi Harbor atau deployment production."
      ]
    }
  ],
  "evidence": {
    "label": "Persiapan release",
    "references": [
      "Native handoff 2026-11-25",
      "Migration 097 / 098",
      "Data Studio patches 2026-11-26"
    ],
    "description": "Disusun dari source handoff dan perubahan trial lokal; publikasi dan deployment production belum diverifikasi."
  }
};

const RELEASE_1_3_0: ReleaseNote = {
  version: '1.3.0',
  date: '2026-12-08',
  title: 'Enterprise Architecture & perencanaan terintegrasi',
  summary: 'Strategi, RKAT dan pengelolaan proyek terhubung dalam Enterprise Architecture.',
  sections: [
    { title: 'Enterprise Architecture', items: ['Strategy Atlas menghubungkan Renstra, Corporate KPI, Annual RKAT dan Project Management.', 'Activity Plan mendukung narasi presentasi, anggaran, kolaborasi dan Balanced Scorecard.', 'Project Management menyediakan Gantt chart, tugas, subtask, pertemuan dan dokumen.'] },
    { title: 'Data Studio dan pengalaman pengguna', items: ['Koneksi sumber data pada jaringan privat dapat diaktifkan melalui konfigurasi lingkungan.', 'Pembaruan theme, transisi dan tutorial Spotlight.'] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.3.0'], description: 'Disusun berdasarkan perubahan aplikasi yang disiapkan untuk versi ini.' },
};

const RELEASE_1_3_1: ReleaseNote = {
  version: '1.3.1',
  date: '2026-12-14',
  title: 'Penyempurnaan Data Studio dan Project Management',
  summary: 'Peningkatan pengalaman analisis, pengelolaan proyek, dan tampilan aplikasi.',
  sections: [
    { title: 'Data Studio', items: ['Penyempurnaan katalog, dashboard dan indikator proses.', 'Data Forensics menampilkan perubahan historis dan persetujuan PIC untuk dataset yang dilindungi. Editor SQL masih khusus pengujian lokal.'] },
    { title: 'Enterprise Architecture', items: ['Peningkatan meeting, task, dokumen dan whiteboard proyek.', 'Penyempurnaan tampilan serta transisi.'] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.3.1'], description: 'Disusun dari perubahan yang disiapkan dalam workspace.' },
};

const RELEASE_1_3_2: ReleaseNote = {
  version: '1.3.2',
  date: '2026-12-14',
  title: 'Filter divisi dan daftar meeting ringkas',
  summary: 'Filter pekerjaan per divisi dan buka rincian meeting saat diperlukan.',
  sections: [
    { title: 'Project Management', items: ['Filter berlaku untuk task dan subtask, termasuk subtask dengan divisi yang berbeda dari induknya.', 'Jumlah pekerjaan dan garis ketergantungan mengikuti filter. Pilihan disimpan per proyek di tab browser ini.', 'Setelah menyimpan subtask, Anda bisa langsung melanjutkan pekerjaan di timeline atau task induk tanpa memuat ulang halaman.', 'Meeting & Updates menampilkan judul dan peserta. Buka Lihat detail untuk membaca notulen atau memproses persetujuan PIC. Pilih Presentasikan untuk membuka materi langsung dari daftar.'] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.3.2'], description: 'Pembaruan tampilan Task & Timeline di Project Management.' },
};

const RELEASE_1_3_3: ReleaseNote = {
  version: '1.3.3',
  date: '2026-12-14',
  title: 'Board di Project Management',
  summary: 'Pantau task dan subtask per status di seluruh proyek atau buka Board di Task & Timeline untuk satu proyek.',
  sections: [
    { title: 'Board', items: [
      'Pindahkan kartu ke kolom status lain dengan menyeretnya atau memilih status dari menu kartu. Gantt dan Board memakai data yang sama.',
      'Klik kartu untuk membuka rincian pekerjaan. Gunakan tombol tambah di kolom untuk membuat task dengan status tersebut.',
      'Filter divisi tetap berlaku saat beralih antara Gantt dan Board. Tab browser mengingat tampilan terakhir setelah halaman dimuat ulang.',
    ] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.3.3'], description: 'Pembaruan tampilan Project Management di Enterprise Architecture.' },
};

export const APP_RELEASE: ReleaseNote = {
  version: RELEASE_NOTES_VERSION,
  date: '2026-12-22',
  title: 'Dari pemeriksaan data hingga presentasi',
  summary: 'Telusuri asal angka, lihat dampak perubahan, dan tampilkan grafik langsung dalam rapat. Fitur yang tersedia mengikuti konfigurasi dan hak akses Anda.',
  sections: [
    { title: 'Data Studio', items: [
      'Buka Lineage untuk menelusuri hubungan dataset, pipeline, grafik, dashboard, presentasi, dan KPI. Perluas cabang, geser diagram, lalu klik objek untuk melihat detailnya.',
      'Atur siapa yang dapat menggunakan koneksi dan dataset. Pemilik dapat mengalihkan kepemilikan kepada pengguna yang memenuhi syarat.',
      'Saat menguji kueri SQL Server, lihat petunjuk jika pratinjau gagal. Penyimpanan ke Parquet mengikuti izin setiap koneksi.',
    ] },
    { title: 'Workspace dan rapat', items: [
      'Susun slide di Presentation Designer dengan grafik dari Chart Library. Gunakan filter tahun atau cabang untuk memperbarui grafik dan judul.',
      'Buat rapat langkah demi langkah, lampirkan presentasi, lalu jalankan slide dengan keyboard atau clicker.',
    ] },
    { title: 'Executive Briefing dan navigasi', items: [
      'Ajukan pertanyaan kepada CORA lewat teks atau suara. Dashboard mengikuti pertanyaan tentang laba, pendapatan, serta perbandingan rumah sakit dan layanan LASIK.',
      'Lihat profil dan pengaturan di menu tiga titik. Tombol Kembali ke Lobby tetap terlihat di Data Studio dan Enterprise Architecture. Di Enterprise Architecture, ikon ringkas mengatur tema, animasi, dan layar penuh.',
    ] },
    { title: 'Kesehatan data dan analisis · sesuai konfigurasi', items: [
      'Klik ikon Data Health untuk memeriksa pembaruan terakhir, baris duplikat, dan saran kombinasi kolom unik untuk Forensics.',
      'Buka Analyze untuk membuat pivot dan grafik berdampingan. Telusuri transaksi, bandingkan periode, lalu simpan atau bagikan analisis beserta tata letaknya.',
      'Buka lonceng untuk melihat temuan aktif dan riwayat penyelesaian selama 30 hari. Telegram dapat mengirim peringatan, kabar pemulihan, dan laporan pukul 07.00 WIB.',
    ] },
    { title: 'Organisasi · uji coba lokal', items: [
      'Masuk lewat satu halaman dan pilih organisasi yang diizinkan. Admin mengelola undangan, domain email, serta akses internal per organisasi.',
      'Owner dapat memantau kuota pengguna dan penyimpanan serta menerima peringatan melalui Telegram dan email.',
    ] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.4.0'], description: 'Ketersediaan modul bergantung pada lingkungan dan konfigurasi organisasi.' },
};

const RELEASE_1_3_4: ReleaseNote = {
  version: '1.3.4',
  date: '2026-12-14',
  title: 'Board ringkas, Gantt mingguan dan booking meeting',
  summary: 'Lihat lebih banyak task di Board, atur skala Gantt per minggu dan buka form meeting dari kalender.',
  sections: [
    { title: 'Project Management', items: [
      'Kartu Board lebih pendek dengan indikator progres di bawah informasi PIC.',
      'Pilih Minggu di Gantt portofolio atau Task & Timeline untuk melihat rentang Senin sampai Minggu.',
      'Klik ganda pada slot kosong untuk membuka form meeting. Klik kanan untuk membuat meeting atau blok sementara. Pembuatan ID juga berfungsi di browser tanpa randomUUID.',
    ] },
    { title: 'Pengalaman aplikasi', items: [
      'Profile menyediakan foto, warna inisial, dan koleksi avatar kosmik untuk identitas pengguna.',
      'Lobby menampilkan Workspace sebagai menu Coming Soon untuk rencana pengelolaan proyek dan tugas.',
      'Nomor versi dapat dibuka dari Lobby, Data Studio, dan Enterprise Architecture untuk melihat catatan pembaruan.',
    ] },
    { title: 'Data Studio', items: [
      'Dashboard Designer mendukung template HTML, pengaturan komponen, dan nilai awal filter saat dashboard dibuka.',
      'Chart Library menyediakan grafik gabungan, tampilan demografi, serta pilihan fullscreen 3D untuk chart yang didukung.',
    ] },
  ],
  evidence: { label: 'Catatan versi', references: ['CoreAnalytics 1.3.4'], description: 'Pembaruan Project Management di Enterprise Architecture.' },
};

export const RELEASE_HISTORY: readonly ReleaseNote[] = [
  APP_RELEASE,
  RELEASE_1_3_4,
  RELEASE_1_3_3,
  RELEASE_1_3_2,
  RELEASE_1_3_1,
  RELEASE_1_3_0,
  RELEASE_1_2_0,
  RELEASE_1_1_0,
  RELEASE_1_0_4,
  {
    version: '1.0.3',
    date: '2026-11-03',
    title: 'Executive Briefing & identitas visual JEC',
    summary: 'Snapshot dashboard ketika konfigurasi image beralih dari v1.0.1 ke v1.0.3, dengan penambahan briefing eksekutif dan pengembangan tampilan JEC.',
    sections: [
      {
        title: 'Fitur baru',
        items: [
          'Executive Briefing ditambahkan dengan scene overview, executive summary, revenue, profitability, balance sheet, dan layanan.',
          'Narasi Friday dan pemicu briefing dari perintah suara disertai mekanisme auto-run saat halaman briefing siap.',
          'Theme JEC Horizon dan JEC Skywave diperkenalkan: pilihan statis dan immersive dengan nuansa biru klinis.',
          'Orb Friday khusus JEC ditambahkan pada Login Portal dengan state listening, speaking, authenticating, verified, dan charging.',
        ],
      },
      {
        title: 'Peningkatan',
        items: [
          'Alur voice login pada ponsel diberi mode fokus yang mengikuti proses autentikasi suara.',
          'Friday dapat membuka jendela perintah lanjutan setelah login biometrik untuk meneruskan permintaan pengguna.',
          'Tampilan fullscreen Daily Tracking dan chart JEC disesuaikan menjadi panggung gelap untuk menjaga keterbacaan.',
          'Tabel ringkasan revenue, material, dan doctor fee mendapat penyesuaian presentasi serta styling.',
        ],
      },
      {
        title: 'Perbaikan',
        items: [
          'Tombol maximize kartu Demography dibuat selalu terlihat dan dipisahkan dari label Patient Mix.',
          'Dropdown healthcare, perpindahan tampilan Company Performance, dan elemen responsif mendapatkan penyesuaian.',
          'Pemicu auto-run briefing dipertahankan sampai halaman siap agar tidak hilang saat pemeriksaan mount ulang React.',
        ],
      },
    ],
    evidence: {
      label: 'Arsip konfigurasi image dashboard v1.0.3',
      references: ['d9cee70', 'Rentang 0cc508a → d9cee70'],
      description: 'Tag dashboard v1.0.3 tercatat pada docker-compose.prod.yml di commit d9cee70, 3 November 2026. Rincian disusun dari perubahan source terhadap snapshot dashboard v1.0.1. Waktu build atau push Docker tidak tercatat.',
    },
  },
  {
    version: '1.0.2',
    date: '2026-10-30',
    title: 'Penyempurnaan Executive Briefing & pengalaman mobile',
    summary: 'Peningkatan pengalaman Executive Briefing, navigasi presentasi, sinkronisasi narasi Friday, serta penyempurnaan voice login pada perangkat mobile.',
    sections: [
      {
        title: 'Fitur dan pengalaman pengguna',
        items: [
          'Voice Login pada perangkat mobile menggunakan tampilan fokus orb selama proses listening, authenticating, dan verified.',
          'Form Login Portal disembunyikan sementara selama autentikasi suara dan ditampilkan kembali ketika autentikasi gagal.',
          'Executive Briefing mendapatkan pengalaman presentasi mobile yang lebih nyaman dengan navigasi yang tetap mudah dijangkau.',
        ],
      },
      {
        title: 'Peningkatan',
        items: [
          'Executive Briefing V5.2 menyempurnakan tampilan Balance Sheet pada perangkat mobile dan menjaga navigasi tetap terlihat.',
          'Highlight pada Executive Briefing mengikuti elemen yang sedang dijelaskan oleh narasi Friday.',
          'Executive Briefing V5.6 menggunakan alur scroll yang lebih alami untuk membaca konten panjang.',
          'Auto-scroll dan highlight membantu menjaga keselarasan antara narasi audio dan informasi yang ditampilkan.',
          'Ukuran label dan keterbacaan informasi Executive Briefing ditingkatkan untuk kebutuhan presentasi.',
        ],
      },
      {
        title: 'Perbaikan',
        items: [
          'Memperbaiki clipping konten dan nested scrolling pada Executive Briefing.',
          'Memperbaiki tata letak Balance Sheet serta akses navigasi pada layar mobile.',
          'Memperbaiki pengalaman kembali ke form login ketika autentikasi suara tidak berhasil.',
          'Mengurangi risiko konten Executive Briefing tertutup atau sulit dijangkau pada layar kecil.',
        ],
      },
      {
        title: 'Deployment',
        items: [
          'Image dashboard v1.0.2 tercatat dalam riwayat deployment dengan image ID 0455cd8a7254.',
          'Dashboard v1.0.2 tercatat dijalankan bersama backend voice-auth v1.0.1.',
          'Persiapan distribusi container mencakup image linux/amd64 dan penggunaan container registry.',
        ],
      },
    ],
    evidence: {
      label: 'Rekonstruksi riwayat pengembangan v1.0.2',
      references: [
        'Percakapan CoreAnalyticsV2 29–30 Oktober 2026',
        'Executive Briefing V5.2',
        'Executive Briefing V5.6',
        'Dashboard image 0455cd8a7254',
      ],
      description: 'Disusun dari riwayat percakapan pengembangan CoreAnalyticsV2 pada 29–30 Oktober 2026, termasuk perubahan Login Portal mobile, Executive Briefing, dan deployment. Tanggal merupakan tanggal aktivitas pengembangan. Cakupan perubahan belum diverifikasi melalui snapshot source atau perbandingan Git khusus v1.0.2.',
    },
  },
  {
    version: '1.0.1',
    date: '2026-10-16',
    title: 'Fondasi akses, dashboard & navigasi suara',
    summary: 'Snapshot pertama yang mencatat image production dashboard v1.0.1, mencakup pengembangan akses pengguna dan dashboard sebelum finalisasi fase pertama.',
    sections: [
      {
        title: 'Fitur pada versi ini',
        items: [
          'Login Portal menyediakan jalur autentikasi suara dan password beserta pengalaman Friday.',
          'Pengelolaan pengguna, grup, hak akses, dan registrasi profil suara tersedia melalui modul management.',
          'My Account menyediakan perubahan password dan pengelolaan profil suara milik pengguna setelah verifikasi identitas.',
          'Panduan onboarding tersedia untuk Login Portal dan pengalaman setelah login, termasuk bantuan narasi.',
          'Dashboard Company Performance, Daily Tracking, dan IOL Usage dilengkapi chart serta pilihan fullscreen.',
          'Pilihan Cosmic Black, Aurora, Solaris, Obsidian, dan Quartz sudah tersedia dalam snapshot ini.',
        ],
      },
      {
        title: 'Peningkatan',
        items: [
          'Panduan perintah suara mencakup navigasi global, Company Performance, dan Daily Tracking.',
          'Perintah suara dapat memilih atau mereset healthcare menggunakan penyebutan cabang, unit bisnis, site, dan node.',
          'Pengaturan periode, YTD, dan tampilan fullscreen chart disempurnakan untuk analisis harian dan per-channel.',
          'Tata letak mobile, tabel finansial, dan kontrol perbandingan diperbarui sepanjang tahap pengembangan awal.',
        ],
      },
      {
        title: 'Perbaikan',
        items: [
          'Pencocokan nama healthcare pada perintah suara mempertimbangkan alias dan menghindari pilihan yang ambigu.',
          'Pemilihan healthcare melalui suara menggunakan state aplikasi yang sama dengan pemilihan manual pada dashboard.',
          'Resolusi perintah memprioritaskan konteks dashboard aktif agar satu kalimat tidak memicu aksi dashboard dan navigasi global sekaligus.',
        ],
      },
    ],
    evidence: {
      label: 'Arsip konfigurasi image dashboard v1.0.1',
      references: ['0cc508a', '55c37f9', 'd624ce7', 'c45ce81', 'b7fa02b'],
      description: 'Konfigurasi production dashboard v1.0.1 pertama kali tercatat di commit 0cc508a, 30 Oktober 2026. Daftar ini merangkum fitur dalam snapshot tersebut dan perubahan source yang mendahuluinya; bukan tanggal pasti pertama kali setiap fitur dipublikasikan.',
    },
  },
];

export const RELEASE_HISTORY_NOTE = 'Catatan v1.0.2 direkonstruksi dari riwayat pengembangan; snapshot source dashboard khusus versi tersebut belum tersedia untuk verifikasi.';

export const formatReleaseDate = (date: string, language: 'id' | 'en' = 'id') => new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'id-ID', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta',
}).format(new Date(`${date}T12:00:00+07:00`));

export const RELEASE_DATE_LABEL = formatReleaseDate(APP_RELEASE.date);
