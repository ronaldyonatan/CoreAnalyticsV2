import type { StudioModuleId } from './modules';
import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';

// This is a process map, not the order of cards in the workspace.
export const mainPath = ['connections', 'datasets', 'charts', 'designer'] as const satisfies readonly StudioModuleId[];
export const supportPath = ['pipelines', 'forensics', 'scheduler'] as const satisfies readonly StudioModuleId[];
export type FlowPoint = typeof mainPath[number] | typeof supportPath[number];
type Explanation = {
  steps: [string, string, string];
  example: string;
  input: string;
  process: string;
  output: string;
  verify: string;
};
type Guide = { overview: Explanation } & Record<FlowPoint, Explanation & { caption: string }>;

const incremental = import.meta.env.VITE_STUDIO_DATASET_REFRESH === 'YES_LOCAL_ONLY';

const id: Guide = {
  overview: {
    steps: [
      'Hubungkan sumber data, lalu pilih catatan yang ingin dianalisis sebagai dataset.',
      'Gunakan dataset langsung untuk membuat grafik. Jika perlu menggabungkan atau merapikan data, gunakan ETL terlebih dahulu.',
      'Susun grafik dalam dashboard. Pilih periode atau fasilitas untuk melihat angka yang relevan.',
    ],
    example: 'Untuk melihat pendapatan tiap klinik, hubungkan data transaksi dengan nama klinik, jumlahkan pendapatan per hari, lalu tampilkan grafiknya di dashboard.',
    input: 'Koneksi aktif dan definisi dataset menentukan sumber serta cara membaca data.',
    process: 'Chart dapat membaca dataset DIRECT, versi STORED yang aktif, atau output Parquet dari pipeline ETL.',
    output: 'Dashboard menggabungkan chart dan meneruskan pilihan filter ke kolom yang terhubung.',
    verify: 'Jika angka berbeda, cocokkan periode, versi data di History, dan agregasi chart. Periksa juga filter pada dashboard.',
  },
  connections: {
    caption: 'Hubungkan sumber',
    steps: [
      'Buka **Connection List** untuk mencari sumber. Jika belum ada, klik **+ Koneksi baru** dan pilih jenisnya.',
      'Isi nama koneksi, alamat sumber, dan akun baca yang diberikan pengelola.',
      'Klik **Save Connection**. Pilih koneksi itu di daftar, lalu klik **Test & Activate**.',
    ],
    example: 'Satu koneksi ke basis data klinik bisa dipakai untuk membaca tabel transaksi dan daftar fasilitas. Koneksi hanya menyiapkan akses ke sumber.',
    input: 'Jenis konektor, host, port, database, kredensial, dan pengaturan enkripsi.',
    process: 'Test & Activate menguji akses menggunakan kredensial tersimpan. Izin membaca objek tetap ditentukan oleh akun sumber.',
    output: 'Dataset merujuk ke koneksi aktif melalui connection_id.',
    verify: 'Jika tes berhasil tetapi query gagal, periksa database yang dipilih, hak SELECT pada tabel, dan dukungan query konektor.',
  },
  datasets: {
    caption: 'Pilih data',
    steps: [
      'Cari dataset lalu klik **Buka dataset**, atau pilih **+ Dataset baru** untuk mengambil data dari koneksi aktif.',
      'Untuk dataset baru, pilih tabel atau SQL Query jika tersedia. Beri nama, cek cara pembacaan data dan simpan.',
      'Periksa contoh baris di **Data**. Untuk salinan tersimpan, lihat pembaruan terakhir di **History → Detail**.',
    ],
    example: incremental
      ? 'DailyTrackingQuery bisa mengambil tiga hari terakhir. Saat penarikan tanggal 16, data tanggal 14–16 diperbarui dan data sebelum tanggal 14 tetap tersimpan.'
      : 'DailyTrackingQuery menggabungkan transaksi dengan nama fasilitas agar pengguna dapat memilih klinik berdasarkan nama.',
    input: 'Koneksi aktif, tabel atau SQL Query yang didukung, serta mode DIRECT atau STORED.',
    process: incremental
      ? 'Pada dataset SQL Server yang mendukungnya, Incremental membatasi tanggal di sumber dan menggabungkan periode tersebut dengan Parquet lama. Full mengganti seluruh hasil.'
      : 'DIRECT membaca sumber saat diminta. Pada STORED, worker menjalankan penarikan dan menulis hasil ke Parquet.',
    output: 'Chart dan pipeline menggunakan dataset sesuai mode aksesnya. Untuk STORED, pembaca menggunakan snapshot aktif.',
    verify: incremental
      ? 'Di History → Detail, cocokkan mode, periode WIB, baris sumber dan baris Parquet. Untuk tiga hari gunakan rentang dari awal H−2 sampai sebelum awal H+1. Pertahankan riwayat lengkap di query dasar.'
      : 'Cocokkan skema kolom, mode akses, status pembaruan dan versi Parquet sebelum memeriksa chart.',
  },
  pipelines: {
    caption: 'Gabungkan dan olah data',
    steps: [
      'Klik **+ Pipeline baru**. Pilih sumber pada **Input Dataset**.',
      'Hubungkan kotak pengolahan sesuai kebutuhan, misalnya menggabungkan dua tabel. Akhiri dengan **Output Dataset**.',
      'Periksa contoh hasil, klik **Simpan** lalu **Jalankan**. Cari hasil yang sudah selesai di Dataset.',
    ],
    example: 'Jika nama klinik ada di tabel terpisah, cocokkan kode fasilitas pada kedua tabel. Pastikan satu transaksi tidak terhitung dua kali.',
    input: 'Dataset sumber, urutan transformasi, dan definisi output pipeline.',
    process: 'Worker menjalankan transformasi Spark seperti join, filter, dan agregasi sesuai versi pipeline yang dijalankan.',
    output: 'Output Parquet tersedia sebagai sumber analisis. Lineage menunjukkan hubungan antara sumber, proses, dan hasil.',
    verify: 'Cocokkan Run ID dan versi pipeline. Untuk join pada HealthcareID, periksa keunikan kode pada tabel fasilitas dan jumlah baris setelah join.',
  },
  forensics: {
    caption: 'Periksa perubahan historis',
    steps: [
      'Cari dataset tersimpan dan pilih **Atur**. Tentukan kolom pengenal baris, tanggal, jeda dan PIC.',
      'Klik **Periksa dan aktifkan**. Saat data diperbarui, sistem membandingkannya dengan data yang sedang dipakai.',
      'Buka **Menunggu keputusan**. PIC memeriksa rincian sebelum menyetujui atau menolak koreksi historis.',
    ],
    example: 'Jika nilai transaksi bulan lalu dikoreksi, nilai sebelumnya tetap tampil selama peninjauan. Transaksi hari ini yang lolos pemeriksaan tetap dapat masuk.',
    input: 'Snapshot aktif, kandidat pembaruan, kunci unik, kolom tanggal, jeda historis dan PIC.',
    process: 'Sistem mencocokkan kunci dan mendeteksi penambahan, perubahan serta penghapusan. Batas historis mengikuti tanggal dan jeda yang dikonfigurasi.',
    output: 'Jika ada perubahan historis, versi aman mempertahankan riwayat sambil memuat data terbaru yang lolos. PIC memutuskan perubahan yang ditahan.',
    verify: 'Cek identitas baris, misalnya HealthcareID + TransactionNo + SequenceNo. Cocokkan status pemeriksaan dan rincian perubahan sebelum memberi keputusan.',
  },
  charts: {
    caption: 'Buat grafik',
    steps: [
      'Klik **+ Chart baru**, pilih sumber, lalu tentukan jenis grafik di **Chart Types**.',
      'Pilih kelompok yang dibandingkan dan nilai yang dihitung. Misalnya, jumlahkan nilai transaksi untuk setiap klinik.',
      'Periksa angka di **Data Table**, beri judul, lalu klik **Simpan chart** agar bisa dipakai di dashboard.',
    ],
    example: 'Untuk tren pendapatan harian, kelompokkan transaksi menurut tanggal dan jumlahkan nilai transaksinya. Pilih grafik garis agar perubahan mudah terlihat.',
    input: 'Dataset, dimensi, metrik, fungsi agregasi, filter dan tipe visualisasi.',
    process: 'Mesin kueri mengelompokkan data sesuai dimensi dan menghitung metrik. Chart merender hasil agregasi.',
    output: 'Definisi chart tersimpan beserta referensi dataset dan pengaturan visualnya.',
    verify: 'Untuk pendapatan harian, periksa SUM(Amount) per TransactionDate. Bandingkan total dengan dataset pada periode dan fasilitas yang sama.',
  },
  designer: {
    caption: 'Susun dashboard',
    steps: [
      'Pilih **+ Dashboard baru**, buat susunan di **Layout** dan tarik grafik dari **Chart Library**.',
      'Tambahkan pilihan tanggal atau klinik. Klik kanan grafik tujuan untuk mengatur filter yang memengaruhinya.',
      'Uji dengan **Lihat dashboard**, lalu **Simpan dashboard**. Periksa publikasi dan akses sebelum membagikan laporan.',
    ],
    example: 'Buka Daily Tracking dengan bulan berjalan sebagai nilai awal. Saat pengguna memilih satu klinik, grafik yang terhubung menampilkan angka klinik tersebut.',
    input: 'Referensi chart, halaman, tata letak, komponen filter dan nilai awal.',
    process: 'Nilai awal mengisi kontrol saat dashboard dibuka. Pemetaan antar komponen menentukan kolom target yang menerima pilihan pengguna.',
    output: 'Dashboard tersimpan dapat dibuka sesuai hak akses. Filter tampilan tidak mengubah data sumber.',
    verify: 'Cek dataset di Dashboard Properties → Information. Uji pemetaan TransactionDate dan HealthcareName pada tiap chart tujuan.',
  },
  scheduler: {
    caption: 'Atur waktu pembaruan',
    steps: [
      'Klik **+ Jadwal baru**. Pilih pekerjaan dan nama dataset tersimpan atau pipeline yang ingin dijalankan.',
      'Tentukan frekuensi dan jam dalam WIB. Klik **Simpan jadwal**, lalu pastikan statusnya Aktif.',
      'Buka **Riwayat eksekusi → Detail** untuk memeriksa hasil. Untuk satu kali pembaruan dataset, gunakan **History → Run now** di Dataset.',
    ],
    example: incremental
      ? 'Jadwal pukul 01.00 menentukan kapan proses dimulai. Pilihan tiga hari di pengaturan dataset menentukan berapa hari yang dibaca dari sumber.'
      : 'Dataset dapat dijadwalkan setiap pagi. Periksa waktu selesai di riwayat sebelum memakai hasilnya dalam laporan.',
    input: 'Target STORED atau pipeline ETL, frekuensi, waktu WIB dan status aktif.',
    process: 'Saat jadwal jatuh tempo, scheduler mengantrekan pekerjaan. Worker mengambil pekerjaan dan menjalankan konfigurasi target.',
    output: 'Riwayat mencatat pemicu, waktu, Run ID, status dan kode kesalahan bila ada.',
    verify: incremental
      ? 'Bandingkan pemicu Manual dan Scheduled di History. Jeda jadwal dataset tidak menghentikan pemeriksaan historis mingguan yang dijadwalkan terpisah.'
      : 'Cocokkan waktu eksekusi dengan Run ID. Periksa apakah jadwal dijeda, pekerjaan dilewati atau worker gagal.',
  },
};

const en: Guide = {
  overview: {
    steps: [
      'Connect a source and choose the records you want to analyze as a dataset.',
      'Build a chart with that dataset. If you need to combine or clean data first, use an ETL pipeline.',
      'Arrange charts on a dashboard. Choose a period or a facility to focus on the numbers you need.',
    ],
    example: 'To track revenue by clinic, match transactions to clinic names, total the amounts by day, and show the resulting chart on a dashboard.',
    input: 'An active connection and a dataset definition identify the source and access mode.',
    process: 'Charts can read a DIRECT dataset, the active STORED snapshot, or the Parquet output of an ETL pipeline.',
    output: 'A dashboard combines charts and passes filter selections to the mapped fields.',
    verify: 'If figures differ, check the period, the version in History, the chart aggregation and the dashboard filters.',
  },
  connections: {
    caption: 'Connect a source',
    steps: [
      'Search **Connection List** first. For a new source, choose **+ New connection** and select its type.',
      'Enter a name, the source address and the read account provided by the administrator.',
      'Select **Save Connection**, find the connection in the list and choose **Test & Activate**.',
    ],
    example: 'One connection to the clinic database can provide access to both transactions and the list of facilities. You choose which records to read in Datasets.',
    input: 'Connector type, host, port, database, credentials and encryption settings.',
    process: 'Test & Activate checks access with the saved credentials. The source account determines which objects can be read.',
    output: 'Datasets reference the active connection by connection_id.',
    verify: 'If a query fails after a successful connection test, verify the selected database, table SELECT permissions and connector query support.',
  },
  datasets: {
    caption: 'Choose your data',
    steps: [
      'Search and choose **Buka dataset**, or use **+ Dataset baru** to get data from an active connection.',
      'For a new dataset, choose a table or SQL Query where available. Name it, check the access mode and save.',
      'Inspect sample rows under **Data**. For stored copies, see the latest refresh in **History → Detail**.',
    ],
    example: incremental
      ? 'DailyTrackingQuery can fetch the last three days. A run on the 16th updates the 14th through the 16th and keeps older records.'
      : 'DailyTrackingQuery pairs transactions with facility names so readers can select a clinic by name.',
    input: 'An active connection, a supported table or SQL query, and DIRECT or STORED mode.',
    process: incremental
      ? 'For eligible SQL Server queries, Incremental applies date bounds at the source and merges the period with the prior Parquet data. Full replaces the entire result.'
      : 'DIRECT reads the source on demand. In STORED mode, a worker extracts the data and writes Parquet.',
    output: 'Charts and pipelines read the selected dataset. STORED consumers use the active snapshot.',
    verify: incremental
      ? 'In History → Detail, check mode, WIB period, source rows and Parquet rows. A three-day window covers the scheduled date and the two preceding days. Keep the full history in the base query.'
      : 'Check the column schema, access mode, refresh status and Parquet version before investigating chart totals.',
  },
  pipelines: {
    caption: 'Combine and transform',
    steps: [
      'Choose **+ Pipeline baru** and pick a source in **Input Dataset**.',
      'Connect steps such as a join between two tables and end the flow with **Output Dataset**.',
      'Preview the result, then choose **Simpan** and **Jalankan**. Look up completed output in Datasets.',
    ],
    example: 'When clinic names live in a separate table, match facility codes across the two tables. Check that each transaction is counted only once.',
    input: 'Source datasets, transformation steps and output definitions.',
    process: 'A worker runs Spark transformations such as joins, filters and aggregations using the selected pipeline version.',
    output: 'The Parquet output is available for analysis. Lineage links sources, transformations and results.',
    verify: 'Check the Run ID and pipeline version. For a HealthcareID join, verify that facility codes are unique and compare row counts before and after the join.',
  },
  forensics: {
    caption: 'Review historical changes',
    steps: [
      'Find a stored dataset and choose **Configure**. Set the row identifiers, date, grace period and reviewer.',
      'Choose **Periksa dan aktifkan**. During updates the system compares incoming rows with the current data.',
      'Open **Awaiting review**. The reviewer checks the differences before accepting or rejecting changes to past records.',
    ],
    example: 'If last month’s transaction is corrected, the original value remains visible during review. New transactions from today can still appear once checked.',
    input: 'Active snapshot, refresh candidate, unique keys, date column, grace period and reviewer.',
    process: 'Key matching identifies additions, updates and removals. The date and configured grace period determine which changes are historical.',
    output: 'During review, the safe snapshot preserves prior history and includes eligible recent records. The reviewer decides on the held changes.',
    verify: 'Check the row identity, for example HealthcareID + TransactionNo + SequenceNo. Review the status and the actual differences before deciding.',
  },
  charts: {
    caption: 'Build a chart',
    steps: [
      'Choose **+ Chart baru**, select a source and open **Chart Types** to choose a chart.',
      'Choose what to compare and measure. For instance, sum transaction amounts for each clinic.',
      'Check the figures in **Data Table**, give the chart a name and choose **Simpan chart** to reuse it on dashboards.',
    ],
    example: 'To see daily revenue trends, group transactions by date and add their amounts. A line chart makes the changes easy to spot.',
    input: 'Dataset, dimensions, measures, aggregation functions, filters and chart type.',
    process: 'The query engine groups records by dimension and calculates each measure. The chart renders the aggregated result.',
    output: 'The saved chart definition references its dataset and visual settings.',
    verify: 'For daily revenue, check SUM(Amount) grouped by TransactionDate. Compare totals against the same facility and date range in the dataset.',
  },
  designer: {
    caption: 'Arrange your dashboard',
    steps: [
      'Choose **+ Dashboard baru**, arrange slots in **Layout** and drag charts from **Chart Library**.',
      'Add date or clinic controls. Right-click a destination chart to choose which filters affect it.',
      'Test in **Lihat dashboard** and select **Simpan dashboard**. Check publication and access before sharing.',
    ],
    example: 'Open Daily Tracking with the current month selected. When readers choose a clinic, connected charts show that clinic’s figures.',
    input: 'Chart references, pages, layout, filter controls and default values.',
    process: 'Defaults initialize controls when the dashboard opens. Component mappings determine which target fields receive each selection.',
    output: 'Readers open the saved dashboard according to their permissions. View filters leave source records unchanged.',
    verify: 'Check the datasets under Dashboard Properties → Information. Test TransactionDate and HealthcareName mappings for each target chart.',
  },
  scheduler: {
    caption: 'Automate refreshes',
    steps: [
      'Select **+ Jadwal baru**. Choose the job type and the stored dataset or pipeline to run.',
      'Set the frequency and time in WIB. Choose **Simpan jadwal** and check that its status is Aktif.',
      'Inspect results in **Riwayat eksekusi → Detail**. For a one-time dataset refresh, open **History → Run now** in Datasets.',
    ],
    example: incremental
      ? 'A 01.00 WIB schedule determines when the job starts. The three-day setting on the dataset determines how many days the source returns.'
      : 'A dataset can refresh every morning. Check the completion time in History before using the results in a report.',
    input: 'STORED dataset or ETL pipeline, frequency, WIB time and enabled status.',
    process: 'When a schedule is due, the scheduler queues a job. A worker picks it up and runs the target configuration.',
    output: 'History records the trigger, time, Run ID, status and any error code.',
    verify: incremental
      ? 'Compare Manual and Scheduled triggers in History. Pausing a dataset schedule leaves separately scheduled weekly historical checks in place.'
      : 'Match the run time to the Run ID. Check for a paused schedule, a skipped slot or a worker failure.',
  },
};

export const flowGuide: Record<SpotlightLanguage, Guide> = { id, en };
