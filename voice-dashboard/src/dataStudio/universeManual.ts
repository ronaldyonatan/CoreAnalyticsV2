import {
  Archive, BarChart3, Box, CalendarClock, CalendarDays, ChartNoAxesCombined, CheckCheck,
  Clock, Columns3, Database, FileSearch, Filter, GitBranch, History, KeyRound, LayoutDashboard,
  ListChecks, ListFilter, LockKeyhole, MonitorPlay, Network, PanelTop, PauseCircle,
  PlayCircle, PlusCircle, ScanSearch, Search, Settings2, ShieldCheck, Sigma,
  Table2, UserCheck, Users, Waypoints, Workflow, type LucideIcon,
} from 'lucide-react';
import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';
import type { FlowPoint } from './universeFlow';

type Topic = {
  title: string;
  purpose: string;
  steps: [string, string, string];
  result: string;
};
type ComponentGuide = { icon: LucideIcon; enabled?: boolean } & Record<SpotlightLanguage, Topic>;
type ModuleGuide = {
  summary: Record<SpotlightLanguage, string>;
  components: ComponentGuide[];
};

// Keep on-screen control names in the instructions, including controls that use one language in both locales.
export const manuals: Record<FlowPoint, ModuleGuide> = {
  connections: {
    summary: {
      id: 'Koneksi memberi Data Studio akses ke tempat data disimpan. Satu koneksi dapat dipakai oleh beberapa dataset. Jika sumber sudah terdaftar dan aktif, Anda bisa langsung memilihnya saat membuat dataset.',
      en: 'A connection gives Data Studio access to a data source. Several datasets can share one connection. If the source is already active, choose it when you create a dataset.',
    },
    components: [
      {
        icon: Search,
        id: {
          title: 'Peta dan daftar koneksi',
          purpose: 'Cari tahu apakah sumber yang Anda perlukan sudah tersedia sebelum mendaftarkannya lagi.',
          steps: ['Di **Connection Universe**, pilih kelompok sumber. Gunakan **Pause orbit** agar titik berhenti bergerak.', 'Di **Connection List**, cari nama koneksi atau basis data.', 'Pilih satu hasil. Cocokkan nama basis data dan statusnya di panel detail.'],
          result: 'Jika statusnya ACTIVE, catat nama koneksi untuk dipilih di Dataset. Jika belum aktif, hubungi pemiliknya.',
        },
        en: {
          title: 'Connection map and list',
          purpose: 'Check whether the source you need is already available before registering it again.',
          steps: ['In **Connection Universe**, choose a source group. Use **Pause orbit** to hold the points still.', 'In **Connection List**, search for the connection or database name.', 'Select a result and check the database name and status in the details panel.'],
          result: 'For an ACTIVE source, note the connection name to use in Datasets. Otherwise, contact the owner.',
        },
      },
      {
        icon: PlusCircle,
        id: {
          title: 'Koneksi baru',
          purpose: 'Daftarkan alamat sumber dan akun yang akan dipakai Data Studio untuk membacanya. Minta detail ini dari pengelola sumber data.',
          steps: ['Klik **+ Koneksi baru** dan pilih jenis sumber yang tersedia, misalnya SQL Server.', 'Isi **Connection Name** dengan nama yang mudah dicari. Salin alamat, nomor port, dan nama basis data dari pengelola.', 'Isi akun baca yang disediakan, ikuti pengaturan keamanan dari pengelola, lalu klik **Save Connection**.'],
          result: 'Nama koneksi muncul di daftar. Lanjutkan dengan menguji dan mengaktifkannya agar bisa dipilih saat membuat dataset.',
        },
        en: {
          title: 'New connection',
          purpose: 'Register the source address and the account Data Studio will use to read it. Ask the source administrator for these details.',
          steps: ['Select **+ New connection** and choose an available source type, such as SQL Server.', 'Give it a recognizable **Connection Name**. Enter the server, port and database supplied by the administrator.', 'Enter the read account, follow the supplied security settings and select **Save Connection**.'],
          result: 'The connection appears in the list. Test and activate it before using it for a dataset.',
        },
      },
      {
        icon: CheckCheck,
        id: {
          title: 'Uji dan aktivasi',
          purpose: 'Pastikan Data Studio dapat masuk ke sumber dengan akun yang tersimpan.',
          steps: ['Buka **Connection List** dan pilih koneksi berstatus INACTIVE.', 'Sebagai pemilik atau admin, pilih **Test & Activate**. Jika diminta melengkapi akun, buka **Edit / Rekey** terlebih dahulu.', 'Tunggu hasil pengujian. Jika gagal, cocokkan nama basis data dan akun dengan pengelola.'],
          result: 'Status berubah menjadi ACTIVE setelah berhasil. Jika tabel tertentu belum terbaca, minta pengelola memeriksa izin baca tabel itu.',
        },
        en: {
          title: 'Test and activate',
          purpose: 'Check that Data Studio can sign in to the source with the saved account.',
          steps: ['Open **Connection List** and select an INACTIVE connection.', 'As its owner or an administrator, choose **Test & Activate**. If account details are required, enter them under **Edit / Rekey** first.', 'Wait for the result. If the test fails, confirm the database and account with the source administrator.'],
          result: 'The status changes to ACTIVE. If a specific table is unavailable, ask the administrator to check read access to that table.',
        },
      },
      {
        icon: Users,
        id: {
          title: 'Pemilik dan akses',
          purpose: 'Lihat siapa yang mengelola sumber dan bagikan akses kepada rekan yang membutuhkannya.',
          steps: ['Pilih koneksi dan buka **Ownership & Sharing** di bagian Ownership & Access.', 'Jika Anda berwenang, pilih **User** atau **Group**, tentukan peran, lalu ketik minimal dua karakter nama penerima.', 'Cocokkan penerima dan klik ikon bagikan di samping namanya.'],
          result: 'Nama penerima muncul di daftar akses. Periksa juga akses ke dataset yang akan mereka gunakan.',
        },
        en: {
          title: 'Ownership and access',
          purpose: 'Find the source owner and share access with colleagues who need it.',
          steps: ['Choose a connection and open **Ownership & Sharing** under Ownership & Access.', 'If you manage access, choose **User** or **Group**, set a role and type at least two characters of the recipient’s name.', 'Verify the recipient and click the share icon next to their name.'],
          result: 'The recipient appears in the access list. Check access to the intended dataset as well.',
        },
      },
      {
        icon: Archive,
        id: {
          title: 'Arsip dan pemulihan',
          purpose: 'Pisahkan sumber yang sudah tidak digunakan dari daftar kerja. Hanya pemilik yang dapat mengarsipkan koneksi.',
          steps: ['Periksa lebih dulu apakah dataset atau alur pengolahan masih memakai koneksi tersebut.', 'Jika sudah tidak dipakai, pilih **Arsipkan** dan baca konfirmasi sebelum melanjutkan.', 'Untuk memakainya lagi, buka **Arsip**, pilih koneksinya, lalu klik **Pulihkan**.'],
          result: 'Koneksi yang dipulihkan kembali ke daftar. Gunakan Test & Activate sebelum memakainya lagi.',
        },
        en: {
          title: 'Archive and restore',
          purpose: 'Move unused sources out of the working list. Only the owner can archive a connection.',
          steps: ['Check for datasets and pipelines that still depend on this connection.', 'If it is unused, select **Arsipkan** and read the confirmation before proceeding.', 'To bring it back, open **Arsip**, select the connection and choose **Pulihkan**.'],
          result: 'The restored connection returns to the list. Use Test & Activate before using it again.',
        },
      },
    ],
  },
  datasets: {
    summary: {
      id: 'Dataset adalah kumpulan data yang siap dipakai untuk laporan, misalnya daftar transaksi klinik. Di sini Anda bisa memilih sumber, melihat isi tabel, dan mengatur bagaimana data diperbarui.',
      en: 'A dataset is a collection of records for reporting, such as clinic transactions. Choose a source, inspect the rows and decide how to keep the data up to date.',
    },
    components: [
      {
        icon: Search,
        id: {
          title: 'Katalog dan Overview',
          purpose: 'Temukan data yang tepat dan periksa apakah datanya siap dipakai sebelum membuat grafik.',
          steps: ['Cari nama dataset di katalog dan pilih hasil yang sesuai.', 'Klik **Buka dataset**. Di **Overview**, periksa sumber, pemilik, dan keterangan dataset.', 'Untuk salinan tersimpan, lihat status penyimpanan dan jumlah baris yang tersedia.'],
          result: 'Anda bisa memastikan sumbernya benar. Jika jumlah baris berbeda dari perkiraan, lanjutkan ke Data dan History.',
        },
        en: {
          title: 'Catalog and Overview',
          purpose: 'Find the right data and check that it is ready before building a chart.',
          steps: ['Search the catalog for the dataset name and select a result.', 'Choose **Buka dataset**. In **Overview**, check its source, owner and description.', 'For a stored copy, check the storage status and available row count.'],
          result: 'You can confirm the source. If the row count looks unusual, inspect Data and History next.',
        },
      },
      {
        icon: Database,
        id: {
          title: 'Tabel dan mode akses',
          purpose: 'Gunakan tabel yang sudah tersedia jika kolom yang Anda butuhkan ada dalam satu sumber.',
          steps: ['Klik **+ Dataset baru**, pilih koneksi aktif dan tentukan tabel pada **Tabel / View**.', 'Beri nama di **Identity**. Pada **Access mode**, pilih DIRECT untuk membaca langsung atau STORED untuk menyimpan salinan, jika tersedia.', 'Klik **Save dataset**. Untuk STORED, tunggu penarikan pertama selesai sebelum memakai datanya.'],
          result: 'Dataset muncul di katalog. Salinan STORED perlu diperbarui agar perubahan berikutnya dari sumber ikut terlihat.',
        },
        en: {
          title: 'Tables and access mode',
          purpose: 'Use an existing table when one source already contains the fields you need.',
          steps: ['Choose **+ Dataset baru**, pick an active connection and select a table under **Tabel / View**.', 'Name it under **Identity**. In **Access mode**, choose DIRECT to read on demand or STORED to keep a copy where available.', 'Select **Save dataset**. For STORED, wait for the first refresh to finish before using the data.'],
          result: 'The dataset appears in the catalog. Refresh a STORED copy to see later changes from the source.',
        },
      },
      {
        icon: FileSearch,
        id: {
          title: 'SQL Query',
          purpose: 'Gunakan perintah baca yang disiapkan tim data jika laporan memerlukan beberapa tabel sekaligus, misalnya transaksi beserta nama klinik.',
          steps: ['Di **+ Dataset baru**, pilih koneksi yang mendukung **SQL Query**. Tempel perintah yang sudah diperiksa tim data.', 'Klik **Uji query & preview**. Periksa contoh baris dan nama kolom, terutama nomor transaksi yang mungkin berulang.', 'Isi nama dataset. Jika tersedia, klik **Simpan & antrekan dataset**, lalu pantau **History**.'],
          result: 'Pratinjau hanya menampilkan contoh. Setelah penarikan berhasil, periksa jumlah baris salinan dan buka tab SQL Query untuk melihat perintah tersimpan.',
        },
        en: {
          title: 'SQL Query',
          purpose: 'Use a read query supplied by the data team to combine sources, such as transactions and clinic names.',
          steps: ['In **+ Dataset baru**, choose a connection that supports **SQL Query**. Paste the reviewed query.', 'Select **Uji query & preview**. Check sample rows and column names, especially transactions that might appear twice.', 'Name the dataset. If available, choose **Simpan & antrekan dataset** and follow **History**.'],
          result: 'Preview shows a sample. After a successful refresh, check the stored row count and open the SQL Query tab to see the saved query.',
        },
      },
      {
        icon: Table2,
        id: {
          title: 'Data dan filter kolom',
          purpose: 'Periksa isi transaksi tertentu sebelum menyimpulkan penyebab selisih angka pada laporan.',
          steps: ['Buka dataset dan pilih tab **Data**.', 'Klik ikon filter pada judul kolom, misalnya nama klinik. Pilih **Include** dan tandai nilai yang ingin dilihat.', 'Klik **Terapkan**. Untuk meninjau semua klinik lagi, buka filter tersebut dan pilih **Hapus**.'],
          result: 'Tabel menampilkan baris sesuai pilihan Anda. Filter pratinjau ini tidak mengubah catatan sumber.',
        },
        en: {
          title: 'Data and column filters',
          purpose: 'Inspect the transactions behind an unexpected report total.',
          steps: ['Open the dataset and select the **Data** tab.', 'Click the filter icon in a column heading, such as clinic name. Choose **Include** and select the values to inspect.', 'Select **Terapkan**. To see all clinics again, reopen the filter and choose **Hapus**.'],
          result: 'The table shows matching rows. Preview filters leave the source records unchanged.',
        },
      },
      {
        icon: History,
        id: {
          title: 'History dan Run now',
          purpose: 'Lihat kapan data terakhir diperbarui atau minta satu kali pembaruan di luar jadwal.',
          steps: ['Buka dataset STORED → **History**. Cek apakah sudah ada proses yang sedang berjalan atau mengantre.', 'Jika perlu data baru dan tidak ada proses aktif, pilih **Run now** satu kali. Gunakan **+ Jadwal** untuk pembaruan rutin.', 'Pilih **Detail** pada baris terbaru untuk melihat waktu, status, dan rincian hasil yang tersedia.'],
          result: 'Waktu selesai dan status berhasil menunjukkan penarikan sudah selesai. Jika gagal, baca keterangan di Detail sebelum mencoba lagi.',
        },
        en: {
          title: 'History and Run now',
          purpose: 'Find the last update or request a one-time refresh outside the regular schedule.',
          steps: ['Open a STORED dataset → **History**. Check for an active or queued refresh.', 'If fresh data is needed and no job is active, choose **Run now** once. Use **+ Jadwal** for regular updates.', 'Open **Detail** on the latest row to see its time, status and available results.'],
          result: 'A success status and finish time confirm completion. If the refresh fails, read the details before retrying.',
        },
      },
      {
        icon: CalendarDays,
        enabled: import.meta.env.VITE_STUDIO_DATASET_REFRESH === 'YES_LOCAL_ONLY',
        id: {
          title: 'Penarikan bertahap',
          purpose: 'Batasi data yang dibaca setiap kali salinan diperbarui. Pada dataset SQL Server yang mendukungnya, riwayat di luar periode tetap tersimpan.',
          steps: ['Di **History → Atur penarikan**, pilih **Incremental**. Pertahankan seluruh riwayat pada perintah sumber.', 'Pilih kolom tanggal transaksi dan isi **Jumlah hari terakhir** dengan 3. Perhitungan mencakup hari penarikan dalam WIB.', 'Periksa kolom yang membedakan setiap baris. Jika Forensics aktif, ikuti pengaturannya. Klik **Simpan penarikan**.'],
          result: 'Jika dijalankan tanggal 16, tanggal 14–16 diperbarui. Cek rentang dan jumlah baris di History → Detail. Mode Full mengganti seluruh isi salinan dengan hasil perintah sumber.',
        },
        en: {
          title: 'Incremental refresh',
          purpose: 'Limit how much data each refresh reads. Supported SQL Server datasets keep earlier records outside the selected dates.',
          steps: ['Open **History → Atur penarikan** and select **Incremental**. Keep the full history in the source query.', 'Choose the transaction date and set **Jumlah hari terakhir** to 3. The count includes the refresh date in WIB.', 'Check which fields uniquely identify a row. If Forensics already sets them, keep those fields. Choose **Simpan penarikan**.'],
          result: 'A run on the 16th refreshes the 14th–16th. Check the dates and row counts in History → Detail. Full replaces the entire copy with the query result.',
        },
      },
      {
        icon: LockKeyhole,
        id: {
          title: 'Data Access / PDP',
          purpose: 'Jika tersedia, pengaturan ini membatasi baris yang dapat dilihat penerima, misalnya transaksi klinik yang mereka kelola.',
          steps: ['Buka **Data Access / PDP** dan baca **Panduan & kelola**. Periksa akses penerima ke sumber dan dataset.', 'Pilih kolom teks, misalnya nama klinik. Klik **+ Policy**, pilih nilai klinik dan tentukan pengguna atau grup.', 'Periksa semua penerima, lalu pilih **Simpan policy** dan **Aktifkan filter** jika Anda berwenang.'],
          result: 'Pastikan status Filter aktif. Minta penerima memeriksa apakah data yang terlihat sudah sesuai dengan tanggung jawabnya.',
        },
        en: {
          title: 'Data Access / PDP',
          purpose: 'Where available, limit which rows a recipient can see, such as transactions for their clinic.',
          steps: ['Open **Data Access / PDP** and read **Panduan & kelola**. Verify access to both the source and the dataset.', 'Choose a text column, such as clinic name. Select **+ Policy**, a clinic value, and a user or group.', 'Review recipients, then choose **Simpan policy** and **Aktifkan filter** if authorized.'],
          result: 'Check for Filter aktif. Verify with the recipient that the visible rows match their responsibilities.',
        },
      },
      {
        icon: GitBranch,
        id: {
          title: 'Lineage',
          purpose: 'Telusuri asal data dan lihat proses mana yang bisa terdampak jika kolomnya berubah.',
          steps: ['Buka tab **Lineage** pada dataset yang ingin diperiksa.', 'Baca **Upstream** untuk menemukan koneksi atau proses yang menghasilkan data ini.', 'Buka nama alur di **Consumer Pipelines** untuk melihat siapa yang memakai dataset sebagai masukan.'],
          result: 'Peta menunjukkan hubungan yang tersimpan dan bisa Anda akses. Cek History untuk memastikan proses terakhir berhasil.',
        },
        en: {
          title: 'Lineage',
          purpose: 'Trace data back to its source and see which processes a column change could affect.',
          steps: ['Open **Lineage** on the dataset.', 'Read **Upstream** to find its connection or producing pipeline.', 'Expand an entry under **Consumer Pipelines** to see how the dataset is used as input.'],
          result: 'The map shows saved links you can access. Use History to confirm that the last run succeeded.',
        },
      },
    ],
  },
  pipelines: {
    summary: {
      id: 'Pipeline adalah urutan kerja yang bisa dijalankan berulang kali untuk merapikan, menggabungkan, atau meringkas data. Gunakan jika data sumber masih perlu diolah sebelum dibuat grafik.',
      en: 'A pipeline is a reusable sequence of steps for cleaning, combining or summarizing data. Use one when a dataset needs preparation before charting.',
    },
    components: [
      {
        icon: Workflow,
        id: {
          title: 'Kanvas dan Input Dataset',
          purpose: 'Di kanvas, setiap kotak mewakili satu langkah. Garis menunjukkan ke mana hasil langkah itu diteruskan.',
          steps: ['Klik **+ Pipeline baru**. Untuk alur lama, pilih **Buka Pipeline → DataFlow / Canvas → Edit**.', 'Tarik **Input Dataset** ke kanvas jika belum ada. Klik dua kali kotaknya dan pilih dataset sumber.', 'Tarik garis dari titik keluar di kanan kotak ke titik masuk di kiri langkah berikutnya.'],
          result: 'Ikuti garis dari kiri ke kanan untuk memeriksa urutan proses. Pastikan setiap jalur yang ingin disimpan berakhir di Output Dataset.',
        },
        en: {
          title: 'Canvas and Input Dataset',
          purpose: 'Each box on the canvas is a step. A line shows which step receives its result.',
          steps: ['Select **+ Pipeline baru**. For an existing flow, use **Buka Pipeline → DataFlow / Canvas → Edit**.', 'Drag **Input Dataset** onto the canvas if it is missing. Double-click it and pick the source.', 'Drag a line from the outlet on the right to the inlet on the left of the next step.'],
          result: 'Follow the lines from left to right to check the sequence. End each path you want to save with Output Dataset.',
        },
      },
      {
        icon: Columns3,
        id: {
          title: 'Select Columns dan Filter Rows',
          purpose: 'Pilih kolom untuk menentukan informasi yang dibawa, lalu saring baris untuk menentukan transaksi yang ikut dihitung.',
          steps: ['Tarik **Select Columns** setelah sumber, hubungkan dan klik dua kali.', 'Tandai kolom yang diperlukan, termasuk kode untuk menggabungkan data jika ada.', 'Hubungkan **Filter Rows**, lalu pilih kolom, syarat dan nilainya. Misalnya, pilih satu klinik untuk laporan khusus klinik tersebut.'],
          result: 'Periksa contoh hasil. Pastikan kolom tanggal masih ada dan hanya transaksi yang memenuhi syarat yang tampil.',
        },
        en: {
          title: 'Select Columns and Filter Rows',
          purpose: 'Choose which details to carry forward and which transactions to include in your report.',
          steps: ['Drag **Select Columns** after the source, connect it and double-click it.', 'Select the fields to keep, including codes needed to match other tables.', 'Connect **Filter Rows**. Choose a column, condition and value, such as a clinic for a single-clinic report.'],
          result: 'Preview the rows. Check that the date column remains and that each transaction meets your condition.',
        },
      },
      {
        icon: Network,
        id: {
          title: 'Join Data',
          purpose: 'Tambahkan informasi dari tabel lain dengan mencocokkan kode yang sama, misalnya nama klinik pada setiap transaksi.',
          steps: ['Hubungkan transaksi ke sisi **Left** dan daftar klinik ke **Right** pada **Join Data**.', 'Klik dua kali kotaknya dan pilih kode klinik pada kedua sisi, misalnya HealthcareID.', 'Pilih **Left Outer** agar transaksi yang belum punya pasangan tetap terlihat. Jalankan pratinjau.'],
          result: 'Periksa nama klinik yang kosong. Bila jumlah transaksi bertambah, periksa apakah satu kode muncul berulang di daftar klinik.',
        },
        en: {
          title: 'Join Data',
          purpose: 'Add information from another table by matching a shared code, such as the clinic behind each transaction.',
          steps: ['Connect transactions to **Left** and the clinic list to **Right** on **Join Data**.', 'Double-click the box and choose the clinic code on each side, such as HealthcareID.', 'Use **Left Outer** to keep unmatched transactions. Preview the result.'],
          result: 'Look for missing names. If the number of transactions grows, check for repeated codes in the clinic list.',
        },
      },
      {
        icon: Sigma,
        id: {
          title: 'Group By',
          purpose: 'Ringkas banyak transaksi menjadi satu angka untuk setiap kelompok, misalnya pendapatan per klinik per hari.',
          steps: ['Hubungkan **Group By** setelah langkah yang menghasilkan transaksi, lalu klik dua kali.', 'Di **Kolom grup**, pilih nama klinik dan tanggal transaksi.', 'Pilih nilai transaksi sebagai kolom yang dijumlahkan dan gunakan **Sum**. Periksa contoh hasil.'],
          result: 'Setiap pasangan klinik dan tanggal memiliki satu baris. Bandingkan salah satu total dengan transaksi asal pada hari yang sama.',
        },
        en: {
          title: 'Group By',
          purpose: 'Turn multiple records into one figure per group, such as daily revenue for each clinic.',
          steps: ['Connect **Group By** after the transaction step and double-click it.', 'Under **Kolom grup**, choose clinic name and transaction date.', 'Select the transaction amount and use **Sum**. Preview the result.'],
          result: 'Each clinic and date pair has one row. Compare one total with that day’s original transactions.',
        },
      },
      {
        icon: PlayCircle,
        id: {
          title: 'Output dan eksekusi',
          purpose: 'Tentukan hasil akhir, periksa contoh data, lalu jalankan alur tersimpan untuk memproses data lengkap.',
          steps: ['Hubungkan langkah terakhir ke **Output Dataset** dan beri nama hasil yang mudah dikenali.', 'Klik **Jalankan preview** jika tersedia. Periksa kolom dan contoh angka, beri nama pipeline, lalu klik **Simpan**.', 'Di tampilan alur tersimpan, klik **Jalankan** jika tersedia. Pantau status hingga selesai.'],
          result: 'Setelah berhasil, cari nama hasil di katalog Dataset. Jika masih berupa pratinjau, periksa apakah semua langkah mendukung eksekusi.',
        },
        en: {
          title: 'Output and execution',
          purpose: 'Name the result, check a sample and run the saved flow on the full data.',
          steps: ['Connect the last step to **Output Dataset** and give the result a recognizable name.', 'Use **Jalankan preview** where available. Check sample fields and figures, name the pipeline and choose **Simpan**.', 'In the saved flow view, select **Jalankan** where available. Follow the status until completion.'],
          result: 'After success, look for the output in Datasets. If only a preview is available, check that all steps support execution.',
        },
      },
    ],
  },
  forensics: {
    summary: {
      id: 'Data Forensics membantu menjaga angka laporan lama ketika data sumber berubah. Sistem menandai perbedaan dan meminta penanggung jawab (PIC) memutuskan apakah koreksi boleh digunakan.',
      en: 'Data Forensics protects previously reported figures when source records change. It flags differences and asks a designated reviewer (PIC) to decide whether to accept corrections.',
    },
    components: [
      {
        icon: ListChecks,
        id: {
          title: 'Ringkasan pemeriksaan',
          purpose: 'Temukan dataset yang memerlukan perhatian. Angka pada setiap kartu juga berfungsi untuk menyaring daftar di bawahnya.',
          steps: ['Pilih **Dataset STORED** untuk melihat salinan tersimpan atau **Diperiksa hari ini** untuk hasil hari ini.', 'Pilih **Kegagalan** untuk proses bermasalah, atau **Menunggu keputusan** untuk koreksi yang perlu ditinjau.', 'Ketik nama dataset di **Cari aset**. Pilih **Lihat detail**, **Atur**, atau **Tinjau** sesuai statusnya.'],
          result: 'Detail memperlihatkan status dataset yang dipilih. Jika sedang diperiksa, indikator berjalan dan status diperbarui otomatis.',
        },
        en: {
          title: 'Check overview',
          purpose: 'Find datasets that need attention. Each count also filters the list below.',
          steps: ['Select **Stored datasets** for saved copies or **Checked today** for today’s checks.', 'Choose **Failures** for processing problems or **Awaiting review** for changes that need a decision.', 'Enter the dataset name in **Search assets**. Choose **View details**, **Configure** or **Review** according to its status.'],
          result: 'The detail view shows this dataset’s status. During a check, the indicator and status update automatically.',
        },
      },
      {
        icon: KeyRound,
        id: {
          title: 'Identitas baris',
          purpose: 'Kolom yang dicentang membantu sistem menemukan transaksi yang sama pada dua pembaruan. Kolom lain tetap ikut diperiksa.',
          steps: ['Pada dataset yang belum aktif, klik **Atur**, lalu **Atur validasi** jika diminta.', 'Di **Identitas baris**, pilih 1–8 kolom yang bersama-sama membedakan setiap baris dan nilainya tetap.', 'Contoh yang perlu diuji adalah kode klinik, nomor transaksi dan nomor urut. Biarkan nilai tagihan yang bisa dikoreksi tidak dicentang.'],
          result: 'Jika tagihan berubah, sistem dapat mengenalinya sebagai koreksi atas baris yang sama. Pemeriksaan awal akan menguji keunikan kombinasi yang dipilih.',
        },
        en: {
          title: 'Row identity',
          purpose: 'Checked fields match the same transaction across two updates. Other fields are still checked for changes.',
          steps: ['For an unconfigured dataset, choose **Configure**, then **Atur validasi** if prompted.', 'Under **Identitas baris**, select 1–8 fields that together identify a row uniquely and remain stable.', 'Try clinic code, transaction number and line number. Leave amounts that may be corrected unchecked.'],
          result: 'A changed amount can then be recognized as a correction to the same row. The initial check tests the chosen combination for uniqueness.',
        },
      },
      {
        icon: UserCheck,
        id: {
          title: 'Tanggal, jeda dan PIC',
          purpose: 'Tentukan sejak kapan transaksi dianggap historis dan siapa yang memeriksa koreksi pada periode tersebut.',
          steps: ['Di **Kolom tanggal**, pilih tanggal transaksi yang dipakai pada laporan.', 'Isi **Jeda hari sebelum menjadi historis**. Dengan jeda 0 hari, perubahan sampai kemarin masuk peninjauan. Transaksi hari ini dapat masuk setelah pemeriksaan.', 'Pilih **Saya** sebagai pemilik atau cari PIC yang sudah punya akses. Klik **Periksa dan aktifkan**.'],
          result: 'Tunggu pengecekan awal seluruh baris. Jika identitas bermasalah, buka Perbaiki pengaturan dan tinjau kombinasi kolom.',
        },
        en: {
          title: 'Date, grace period and PIC',
          purpose: 'Decide when a record becomes historical and who should review corrections to it.',
          steps: ['Under **Kolom tanggal**, select the date used for reporting.', 'Set **Jeda hari sebelum menjadi historis**. With zero days, changes through yesterday require review. Today’s transactions can enter after checks.', 'Choose **Saya** as owner or search for a reviewer with access. Select **Periksa dan aktifkan**.'],
          result: 'Wait for the initial check of all rows. If the identity fails, open Perbaiki pengaturan and review the selected fields.',
        },
      },
      {
        icon: ScanSearch,
        id: {
          title: 'Rincian dan keputusan',
          purpose: 'Bandingkan catatan lama dengan usulan terbaru. Keputusan PIC berlaku untuk seluruh perubahan yang sedang ditahan pada dataset itu.',
          steps: ['Buka **Menunggu keputusan → Tinjau → Periksa rincian**. Lihat baris baru, berubah, dan hilang.', 'Bandingkan nilainya dengan sumber. Gunakan tanda sudah direview untuk mencatat baris yang sudah diperiksa.', 'Tutup rincian. Jika Anda PIC, periksa ulang jumlah perubahan terbaru, lalu pilih **Setujui perubahan** atau **Tolak perubahan** dan konfirmasi.'],
          result: 'Tanda review hanya mencatat kemajuan. Persetujuan menerima koreksi, sedangkan penolakan mempertahankan riwayat sebelumnya. Cek keputusan di Riwayat pemeriksaan.',
        },
        en: {
          title: 'Review and decision',
          purpose: 'Compare existing records with the proposed update. The reviewer decides on all held changes for this dataset together.',
          steps: ['Choose **Awaiting review → Review → Periksa rincian**. Inspect added, changed and missing rows.', 'Compare values with the source. Mark reviewed rows to track your progress.', 'Close the details. As reviewer, recheck the latest counts, then choose **Setujui perubahan** to accept or **Tolak perubahan** to reject and confirm.'],
          result: 'Review marks only record progress. Approval accepts corrections and rejection keeps the previous history. Verify the decision under Riwayat pemeriksaan.',
        },
      },
      {
        icon: History,
        id: {
          title: 'Riwayat pemeriksaan',
          purpose: 'Telusuri kapan sebuah koreksi diperiksa dan keputusan yang diambil pada waktu itu.',
          steps: ['Pilih **Lihat detail** pada dataset lalu cari **Riwayat pemeriksaan**.', 'Cocokkan waktu WIB dan hasil pemeriksaan. Klik **Lihat rincian** pada kejadian yang memiliki rincian.', 'Gunakan **Muat riwayat lebih lama** jika tanggal yang dicari belum terlihat.'],
          result: 'Anda dapat mencocokkan perubahan yang tercatat dengan laporan pada tanggal tersebut. Untuk waktu penarikan dari sumber, buka History di Dataset.',
        },
        en: {
          title: 'Check history',
          purpose: 'Trace when a correction was checked and which decision was made.',
          steps: ['Select **View details** on a dataset and find **Riwayat pemeriksaan**.', 'Match the WIB time and outcome. Select **Lihat rincian** on events that have a breakdown.', 'Use **Muat riwayat lebih lama** if you need an earlier date.'],
          result: 'You can match recorded changes with that day’s report. For source refresh times, see History in Datasets.',
        },
      },
      {
        icon: ShieldCheck,
        enabled: import.meta.env.VITE_STUDIO_FORENSIC_WINDOWS === 'YES_LOCAL_ONLY',
        id: {
          title: 'Pemeriksaan mingguan',
          purpose: 'Periksa kembali bulan-bulan lama yang berada di luar penarikan harian. Pengaturan ini tersedia pada dataset yang mendukungnya.',
          steps: ['Di detail dataset, cari **Jadwal Forensics** setelah pemeriksaan awal berhasil.', 'Periksa status dan waktu berikutnya. Jika berwenang, pilih **Aktifkan jadwal** untuk pemeriksaan setiap Minggu pukul 02.00 WIB.', 'Ikuti indikator periode yang dibaca. Tombol **Jalankan** memulai satu pemeriksaan tambahan.'],
          result: 'Sistem memeriksa 12 bulan penuh secara bertahap, lalu bulan berjalan. Jeda jadwal di sini hanya menghentikan pemeriksaan mingguan. Jadwal penarikan harian diatur di Dataset.',
        },
        en: {
          title: 'Weekly checks',
          purpose: 'Recheck older months outside the daily refresh window on supported datasets.',
          steps: ['Find **Jadwal Forensics** in dataset details after the initial check succeeds.', 'Check the status and next run. If authorized, choose **Aktifkan jadwal** to check every Sunday at 02.00 WIB.', 'Follow the progress by period. **Jalankan** starts an additional check.'],
          result: 'The check covers 12 full months one by one, then the current month. Pausing here affects weekly checks only. Manage daily refreshes in Datasets.',
        },
      },
    ],
  },
  charts: {
    summary: {
      id: 'Pustaka Chart menyimpan grafik dan pilihan filter yang bisa digunakan di beberapa dashboard. Mulai dari pertanyaan laporan, lalu tentukan kelompok yang dibandingkan dan angka yang ingin dihitung.',
      en: 'Chart Library stores charts and filter controls for reuse on dashboards. Start with a reporting question, then choose what to compare and what to measure.',
    },
    components: [
      {
        icon: Database,
        id: {
          title: 'Katalog dan sumber data',
          purpose: 'Cari grafik yang bisa digunakan kembali atau buka ruang kerja Analyzer untuk membuat grafik baru.',
          steps: ['Cari judul grafik. Pilih **Buka Analyzer** untuk melihat pengaturannya atau **+ Chart baru** untuk memulai grafik terpisah.', 'Di **Dataset**, pilih sumber atau hasil pengolahan yang akan digunakan.', 'Cari kolom tanggal, kategori, dan nilai pada daftar kolom. Isi **Name** dengan judul yang menjawab pertanyaan laporan.'],
          result: 'Kolom yang tersedia mengikuti sumber pilihan Anda. Pastikan satuan dan arti nilainya sesuai dengan judul grafik.',
        },
        en: {
          title: 'Catalog and data source',
          purpose: 'Look for a reusable chart or open Analyzer to build one.',
          steps: ['Search by chart title. Choose **Buka Analyzer** to inspect the settings or **+ Chart baru** for a separate chart.', 'In **Dataset**, choose the source or pipeline output.', 'Find date, category and value fields in the column list. Give the chart a descriptive **Name**.'],
          result: 'Available fields reflect your source. Check that the figures and units match the chart title.',
        },
      },
      {
        icon: BarChart3,
        id: {
          title: 'Kategori, nilai dan hitungan',
          purpose: 'Tentukan apa yang dibandingkan dan cara menghitung angkanya pada grafik biasa.',
          steps: ['Untuk membandingkan klinik, tarik nama klinik ke **Category / X**.', 'Tarik nilai transaksi ke **Value / Y**.', 'Pilih **Aggregation → SUM** untuk total pendapatan. Gunakan COUNT jika yang dibutuhkan adalah jumlah baris.'],
          result: 'Setiap klinik memiliki satu angka. Satu transaksi dapat terdiri dari beberapa baris, jadi pastikan hitungan sesuai pertanyaan laporan.',
        },
        en: {
          title: 'Category, value and calculation',
          purpose: 'Choose what a standard chart compares and how the figures are calculated.',
          steps: ['To compare clinics, drag the clinic name to **Category / X**.', 'Drag the transaction amount to **Value / Y**.', 'Choose **Aggregation → SUM** for revenue. Use COUNT when you need the number of rows.'],
          result: 'Each clinic has one figure. A transaction may have several rows, so check that the calculation answers the reporting question.',
        },
      },
      {
        icon: ChartNoAxesCombined,
        id: {
          title: 'Chart Types dan metrik',
          purpose: 'Pilih bentuk grafik sesuai informasi yang ingin disampaikan. Metrik adalah angka yang dihitung, misalnya jumlah kunjungan.',
          steps: ['Buka **Chart Types**. Gunakan Column untuk membandingkan klinik, Line untuk tren waktu, atau Donut untuk komposisi.', 'Untuk beberapa donut, klik **Gabungkan metrik**. Di **Atur metrik**, tentukan judul dan cara menghitung tiap angka.', 'Untuk **Daily Combo**, pilih tanggal lalu **Atur batang & garis**. Periksa satuan tiap angka pada pratinjau.'],
          result: 'Cocokkan judul, warna dan keterangan grafik. Pastikan pembaca dapat membedakan jumlah kunjungan dari nilai pendapatan.',
        },
        en: {
          title: 'Chart Types and measures',
          purpose: 'Choose a shape that suits the question. A measure is a figure you calculate, such as total visits.',
          steps: ['Open **Chart Types**. Use Column to compare clinics, Line for a trend, or Donut for shares.', 'For multiple donuts, choose **Gabungkan metrik**. Set each title and calculation in **Atur metrik**.', 'For **Daily Combo**, select a date and open **Atur batang & garis**. Check the units in the preview.'],
          result: 'Check titles, colors and labels. Readers should be able to tell visit counts apart from revenue.',
        },
      },
      {
        icon: ListFilter,
        id: {
          title: 'Filter & Sort',
          purpose: 'Batasi isi satu grafik dan atur urutannya, misalnya untuk membandingkan pendapatan klinik pada satu periode.',
          steps: ['Pilih **Filter & Sort → + Tambah filter**. Tentukan kolom, syarat, dan nilai yang ingin ditampilkan.', 'Untuk periode, pilih kolom tanggal, isi rentang dan klik **Terapkan rentang tanggal**.', 'Jika tersedia, buka **Sorting** dan pilih urutan yang diperlukan. Periksa pratinjau setelah menutup pengaturan.'],
          result: 'Saat grafik disimpan, batasan ini ikut tersimpan. Untuk memberi pembaca pilihan yang bisa diganti, gunakan kartu filter di dashboard.',
        },
        en: {
          title: 'Filter & Sort',
          purpose: 'Limit a single chart to relevant records and choose their order, such as clinic revenue for one period.',
          steps: ['Choose **Filter & Sort → + Tambah filter**. Set the column, condition and value.', 'For a period, choose the date field, enter the range and click **Terapkan rentang tanggal**.', 'Where available, use **Sorting** to set the order. Close the settings and check the preview.'],
          result: 'The chart keeps these limits when saved. For a choice readers can change, use a dashboard filter card.',
        },
      },
      {
        icon: Filter,
        id: {
          title: 'Kartu filter',
          purpose: 'Buat pilihan yang bisa digunakan pembaca untuk mengubah periode atau klinik pada dashboard.',
          steps: ['Buat chart baru, pilih dataset lalu buka **Chart Types**.', 'Pilih **Filter · Dropdown** untuk daftar klinik atau **Filter · Tanggal** untuk periode. Di **Filter Field**, pilih kolom yang sesuai.', 'Beri nama yang jelas dan klik **Simpan chart**. Tambahkan kartu ini ke dashboard bersama grafik tujuan.'],
          result: 'Kartu tersedia di Chart Library. Hubungkan ke kolom grafik tujuan melalui Filter yang memengaruhi chart di Perancang Dashboard.',
        },
        en: {
          title: 'Filter cards',
          purpose: 'Give dashboard readers a choice of reporting period or clinic.',
          steps: ['Create a chart, select the dataset and open **Chart Types**.', 'Choose **Filter · Dropdown** for a clinic list or **Filter · Tanggal** for dates. Choose the matching **Filter Field**.', 'Name the control and choose **Simpan chart**. Add it to the dashboard alongside the intended charts.'],
          result: 'The card is available in Chart Library. Connect it to the destination chart through Filter yang memengaruhi chart in Dashboard Designer.',
        },
      },
      {
        icon: Box,
        id: {
          title: 'Properties dan tampilan 3D',
          purpose: 'Atur judul, keterangan, serta tampilan saat grafik diperbesar. Pilihan mengikuti jenis grafik.',
          steps: ['Buka **Properties**. Sesuaikan judul dan keterangan yang tersedia.', 'Jika tersedia, aktifkan 3D di **Layar Penuh 3D** atau **Tampilan fullscreen 3D** agar grafik tampil tiga dimensi saat diperbesar.', 'Pada donut gabungan, gunakan **Bentuk 3D → Batang per kategori** untuk membandingkan bagian. Uji dengan **Fullscreen**.'],
          result: 'Pratinjau menunjukkan tampilan yang dipilih. Jika tidak ada pengaturan 3D, jenis grafik tersebut tetap menggunakan 2D.',
        },
        en: {
          title: 'Properties and 3D view',
          purpose: 'Set the title, labels and fullscreen appearance. Options depend on chart type.',
          steps: ['Open **Properties** and adjust the available title and label settings.', 'On supported charts, enable 3D under **Layar Penuh 3D** or **Tampilan fullscreen 3D** to open in three dimensions.', 'On a combined donut, use **Bentuk 3D → Batang per kategori** to compare shares as bars. Try **Fullscreen**.'],
          result: 'Check the preview. Chart types without 3D settings stay in 2D.',
        },
      },
      {
        icon: Table2,
        id: {
          title: 'Data Table dan penyimpanan',
          purpose: 'Periksa angka hasil perhitungan yang membentuk grafik sebelum menggunakannya di dashboard.',
          steps: ['Tunggu pratinjau selesai dan buka **Data Table**.', 'Pilih satu klinik dan cocokkan angkanya dengan data pada periode serta filter yang sama.', 'Tutup tabel. Jika hasil sudah sesuai, klik **Simpan chart**.'],
          result: 'Tabel menampilkan hasil perhitungan grafik. Grafik tersimpan bisa dicari di Chart Library saat menyusun dashboard.',
        },
        en: {
          title: 'Data Table and saving',
          purpose: 'Check the calculated figures behind a chart before placing it on a dashboard.',
          steps: ['Wait for the preview and open **Data Table**.', 'Pick one clinic and compare its figure with the data for the same period and filters.', 'Close the table. When the figures agree, choose **Simpan chart**.'],
          result: 'Data Table shows the chart calculations. You can find the saved chart in Chart Library when designing a dashboard.',
        },
      },
    ],
  },
  designer: {
    summary: {
      id: 'Perancang Dashboard menyatukan grafik, teks, gambar, dan pilihan filter dalam satu laporan interaktif. Susun informasi terpenting di awal agar pembaca mudah menemukan angka yang mereka cari.',
      en: 'Dashboard Designer brings charts, text, images and filters into an interactive report. Place important figures first so readers can find them quickly.',
    },
    components: [
      {
        icon: LayoutDashboard,
        id: {
          title: 'Halaman dan Layout',
          purpose: 'Bagi laporan panjang menjadi beberapa halaman. Layout menyiapkan tempat untuk setiap grafik.',
          steps: ['Pilih **+ Dashboard baru** atau pilih laporan lalu **Buka dashboard → Edit dashboard** jika dalam mode lihat.', 'Beri nama dashboard dan halaman pertama. Klik **+ Halaman** untuk menambah halaman jika diperlukan.', 'Di **Layout**, pilih susunan dan tinggi ruang. Tarik susunan ke kanvas atau gunakan tombol tambah yang tersedia.'],
          result: 'Ruang kosong siap diisi. Contohnya, siapkan satu area lebar untuk tren harian dan satu area kecil untuk komposisi pasien.',
        },
        en: {
          title: 'Pages and Layout',
          purpose: 'Split a long report into pages. A layout reserves space for each chart.',
          steps: ['Choose **+ Dashboard baru** or select a report and use **Buka dashboard → Edit dashboard** if in view mode.', 'Name the dashboard and first page. Choose **+ Halaman** for another page if needed.', 'Under **Layout**, choose the arrangement and height. Drag the layout onto the canvas or use the available add button.'],
          result: 'Slots are ready for content. Try a wide area for a daily trend and a smaller one for patient mix.',
        },
      },
      {
        icon: PanelTop,
        id: {
          title: 'Konten dan Chart Library',
          purpose: 'Tempatkan grafik yang sudah disimpan dan berikan konteks agar pembaca tahu periode, satuan dan tujuan tiap angka.',
          steps: ['Di **Chart Library**, cari judul grafik. Tarik ke ruang kosong yang diinginkan.', 'Buka **Konten** untuk menambahkan judul, gambar, atau garis pemisah.', 'Klik dua kali komponen atau klik kanan → **Pengaturan komponen**. Sesuaikan judul dan tampilan jika tersedia, lalu pilih **Selesai**.'],
          result: 'Periksa susunan dengan Lihat dashboard. Pastikan setiap judul terbaca dan tidak ada komponen yang tumpang tindih.',
        },
        en: {
          title: 'Content and Chart Library',
          purpose: 'Arrange saved charts and explain the period, units and meaning of each figure.',
          steps: ['In **Chart Library**, search by title. Drag a chart into an empty slot.', 'Use **Konten** to add a heading, image or divider.', 'Double-click an item or right-click → **Pengaturan komponen**. Adjust the available title and appearance settings and choose **Selesai**.'],
          result: 'Use Lihat dashboard to check that labels are readable and components do not overlap.',
        },
      },
      {
        icon: Waypoints,
        id: {
          title: 'Hubungan filter',
          purpose: 'Tentukan grafik mana yang berubah saat pembaca memilih klinik atau periode.',
          steps: ['Tambahkan kartu filter dan grafik dari **Chart Library**. Klik kanan pada grafik yang harus mengikuti pilihan.', 'Buka **Filter yang memengaruhi chart**. Di baris filter klinik, pilih kolom nama klinik pada grafik. Untuk periode, pilih kolom tanggal.', 'Periksa tulisan **Terhubung**, lalu klik **Selesai**. Ulangi pada grafik tujuan lain dan uji pilihannya.'],
          result: 'Grafik yang terhubung mengikuti pilihan. Pilih Tidak terhubung jika satu grafik harus tetap memperlihatkan seluruh klinik.',
        },
        en: {
          title: 'Filter connections',
          purpose: 'Choose which charts change when a reader selects a clinic or period.',
          steps: ['Add a filter card and charts from **Chart Library**. Right-click the chart that should respond.', 'Open **Filter yang memengaruhi chart**. Match the clinic control to the chart’s clinic name field. For a date control, choose a date field.', 'Check for **Terhubung** and choose **Selesai**. Repeat for other charts and try a selection.'],
          result: 'Linked charts follow the selection. Use Tidak terhubung to keep one chart showing all clinics.',
        },
      },
      {
        icon: Settings2,
        id: {
          title: 'Dashboard Properties',
          purpose: 'Lihat sumber yang dipakai bersama dan atur tampilan seluruh dashboard dari satu tempat.',
          steps: ['Di mode edit, klik **Dashboard Properties** dan buka **Information**.', 'Periksa pemilik, jumlah halaman dan grafik. Gunakan **Cari dataset** untuk menemukan sumber yang ingin dicek.', 'Buka **General** untuk memilih gaya dan warna latar. Pilih **Ikuti theme** agar warna mengikuti tema aplikasi, lalu simpan dashboard.'],
          result: 'Pengaturan berlaku untuk dashboard. Warna kartu tertentu bisa disesuaikan melalui Pengaturan komponen.',
        },
        en: {
          title: 'Dashboard Properties',
          purpose: 'Review shared data sources and set the appearance of the whole dashboard.',
          steps: ['In edit mode, open **Dashboard Properties → Information**.', 'Check the owner, pages and charts. Use **Cari dataset** to find a source.', 'Open **General** for style and background. Select **Ikuti theme** to follow the app theme, then save the dashboard.'],
          result: 'These settings apply to the dashboard. Adjust individual card colors in Pengaturan komponen.',
        },
      },
      {
        icon: CalendarDays,
        id: {
          title: 'Nilai awal',
          purpose: 'Isi otomatis pilihan pembaca saat dashboard dibuka, misalnya langsung memilih bulan berjalan. Pembaca tetap bisa menggantinya.',
          steps: ['Tambahkan dulu kartu filter yang diperlukan. Buka **Dashboard Properties → Nilai awal → + Tambah nilai awal**.', 'Pilih **Dataset** dan **Field komponen** yang dipakai kartu. Pilih nilai klinik atau periode seperti Bulan berjalan atau Tahun tertentu.', 'Klik **Selesai**, tutup pengaturan dan klik **Simpan dashboard**. Buka kembali dashboard untuk menguji hasilnya.'],
          result: 'Komponen dengan dataset dan kolom yang cocok terisi otomatis. Hanya grafik yang terhubung yang mengikuti pilihan tersebut.',
        },
        en: {
          title: 'Default values',
          purpose: 'Preselect a value, such as the current month, when the dashboard opens. Readers can change it.',
          steps: ['Add the required filter card. Open **Dashboard Properties → Nilai awal → + Tambah nilai awal**.', 'Select the card’s **Dataset** and **Field komponen**. Pick a clinic or a period such as Bulan berjalan for the current month.', 'Choose **Selesai**, close settings and select **Simpan dashboard**. Reopen the dashboard to test it.'],
          result: 'Controls with a matching dataset and field start with that value. Only linked charts follow it.',
        },
      },
      {
        icon: MonitorPlay,
        id: {
          title: 'Lihat dan simpan',
          purpose: 'Uji laporan dari sisi pembaca sebelum membagikannya.',
          steps: ['Klik **Lihat dashboard**. Ganti klinik atau tanggal dan lihat grafik mana yang ikut berubah.', 'Gunakan **Reset filter** jika tampil untuk menghapus pilihan saat ini. Perbesar grafik untuk mengecek detailnya.', 'Kembali ke **Edit dashboard** jika perlu perbaikan. Klik **Simpan dashboard** dan tunggu konfirmasi.'],
          result: 'Rancangan tersimpan dapat dibuka lagi. Untuk memperlihatkan versi ini kepada pembaca, periksa publikasi dan akses.',
        },
        en: {
          title: 'View and save',
          purpose: 'Try the report as a reader before sharing it.',
          steps: ['Choose **Lihat dashboard**. Change a clinic or date and check which charts respond.', 'Use **Reset filter** when shown to clear current choices. Enlarge a chart to check its details.', 'Return to **Edit dashboard** for any corrections. Choose **Simpan dashboard** and wait for confirmation.'],
          result: 'The saved draft can be reopened. Check publication and access before sharing this version with readers.',
        },
      },
      {
        icon: Users,
        id: {
          title: 'Publikasi dan akses',
          purpose: 'Tentukan versi yang dapat dilihat pembaca serta siapa yang boleh membuka atau mengedit dashboard.',
          steps: ['Setelah menyimpan, pilih dashboard di katalog. Jika berwenang, pilih **Terbitkan dashboard** atau **Terbitkan versi terbaru**.', 'Klik avatar pemilik di katalog atau **Information → Pemilik & akses**. Cari pengguna atau grup yang dituju.', 'Pilih **Viewer** untuk pembaca atau **Editor** untuk penyunting. Periksa nama dan peran, lalu klik ikon bagikan.'],
          result: 'Pastikan penerima tercantum dan bisa membuka versi yang dimaksud. Penyunting juga memerlukan akses ke sumber yang digunakan.',
        },
        en: {
          title: 'Publication and access',
          purpose: 'Choose the version readers can see and who may view or edit the dashboard.',
          steps: ['After saving, select the dashboard in the catalog. If authorized, choose **Terbitkan dashboard** or **Terbitkan versi terbaru**.', 'Open the owner avatar in the catalog or **Information → Pemilik & akses**. Search for a user or group.', 'Choose **Viewer** for a reader or **Editor** for an author. Verify the name and role and click the share icon.'],
          result: 'Check that the recipient is listed and can open the intended version. Editors also need access to the sources used.',
        },
      },
    ],
  },
  scheduler: {
    summary: {
      id: 'Penjadwalan menjalankan pembaruan data atau pengolahan secara otomatis pada waktu yang Anda pilih. Di sini Anda juga bisa melihat pekerjaan yang sedang berjalan dan menelusuri hasil sebelumnya.',
      en: 'Scheduler refreshes data or runs a pipeline automatically at the times you choose. You can also monitor current work and look up past results.',
    },
    components: [
      {
        icon: PlusCircle,
        id: {
          title: 'Jadwal baru dan target',
          purpose: 'Tentukan pekerjaan yang akan dijalankan. Target adalah nama dataset atau alur yang akan diperbarui.',
          steps: ['Klik **+ Jadwal baru**. Beri nama yang menyebut pekerjaan dan waktunya, misalnya Transaksi setiap pagi.', 'Pilih **Refresh STORED Dataset** untuk memperbarui salinan atau **Jalankan ETL Pipeline** untuk mengolah data.', 'Pilih **Target**. Untuk pipeline, periksa versi yang akan dijalankan. Jika sudah ada jadwal, tinjau pengaturan yang dimuat.'],
          result: 'Nama target sesuai dengan pekerjaan yang diinginkan. Untuk dataset DIRECT, data dibaca langsung saat digunakan.',
        },
        en: {
          title: 'New schedule and target',
          purpose: 'Choose the work to automate. The target is the name of the dataset or pipeline to run.',
          steps: ['Choose **+ Jadwal baru** and give it a descriptive name, such as Morning transactions.', 'Choose **Refresh STORED Dataset** to update a copy or **Jalankan ETL Pipeline** to process data.', 'Choose **Target**. Check the pipeline version if applicable. If a schedule exists, review its loaded settings.'],
          result: 'The target matches the intended work. DIRECT datasets read the source on demand.',
        },
      },
      {
        icon: CalendarClock,
        id: {
          title: 'Frekuensi dan jam',
          purpose: 'Atur kapan proses mulai dijalankan. Semua jam pada jadwal mengikuti Waktu Indonesia Barat.',
          steps: ['Pilih **Frekuensi**. Gunakan Harian untuk setiap hari, Mingguan untuk hari tertentu, Bulanan untuk tanggal tertentu, atau Interval untuk jeda dalam menit.', 'Untuk setiap pagi, pilih **Harian** dan isi **Jam (WIB)**. Biarkan pengulangan kosong jika cukup sekali sehari.', 'Klik **Simpan jadwal**. Cari jadwal di daftar dan pilih **Aktifkan** jika statusnya masih Dijeda.'],
          result: 'Periksa kolom Berikutnya. Jadwal menentukan waktu mulai. Banyaknya hari yang ditarik mengikuti pengaturan dataset.',
        },
        en: {
          title: 'Frequency and time',
          purpose: 'Choose when work starts. All schedule times use Western Indonesian Time (WIB).',
          steps: ['Set **Frekuensi**. Choose Harian for daily, Mingguan for selected weekdays, Bulanan for a day of the month, or Interval for minutes.', 'For every morning, choose **Harian** and set **Jam (WIB)**. Leave repeats off for one run per day.', 'Select **Simpan jadwal**. Find the schedule and select **Aktifkan** if its status is Dijeda.'],
          result: 'Check the next time under Berikutnya. The schedule determines when to start. The dataset settings determine how many days to read.',
        },
      },
      {
        icon: PauseCircle,
        id: {
          title: 'Jeda dan ubah jadwal',
          purpose: 'Hentikan pemicu berikutnya sementara, misalnya ketika sumber data sedang dalam pemeliharaan.',
          steps: ['Di **Jadwal**, cocokkan nama dan target sebelum memilih **Jeda**.', 'Untuk mengganti waktu, pilih **Edit**, ubah jam atau frekuensi, lalu **Simpan jadwal**.', 'Jika sudah siap, pilih **Aktifkan** dan cek waktu berikutnya.'],
          result: 'Status kembali Aktif. Periksa Riwayat eksekusi untuk pekerjaan yang sudah dimulai sebelum jadwal dijeda.',
        },
        en: {
          title: 'Pause and edit',
          purpose: 'Temporarily pause future runs, for example during maintenance of the data source.',
          steps: ['In **Jadwal**, verify the name and target and choose **Jeda**.', 'To change the time, choose **Edit**, adjust the time or frequency, then choose **Simpan jadwal**.', 'When ready, choose **Aktifkan** and check the next run time.'],
          result: 'The status returns to Aktif. Check Riwayat eksekusi for work that started before the pause.',
        },
      },
      {
        icon: Clock,
        id: {
          title: 'Riwayat eksekusi',
          purpose: 'Cari tahu apakah laporan sudah diperbarui atau mengapa angka terbaru belum muncul.',
          steps: ['Klik **Riwayat** pada satu jadwal atau buka **Riwayat eksekusi** untuk menelusuri pekerjaan.', 'Cari nama pekerjaan. Gunakan filter pemicu dan status untuk membedakan proses manual, terjadwal, dan yang gagal.', 'Klik **Detail**. Periksa waktu mulai, waktu selesai dan hasil. Jika gagal, catat nomor proses (Run ID) dan pesan yang muncul.'],
          result: 'Gunakan waktu selesai terakhir yang berhasil sebagai acuan. Jika pekerjaan masih berjalan, tunggu hasilnya sebelum meminta pembaruan lain.',
        },
        en: {
          title: 'Run history',
          purpose: 'Find out whether the report was refreshed or why the latest figures are missing.',
          steps: ['Choose **Riwayat** on a schedule or open **Riwayat eksekusi** to browse jobs.', 'Search by job name. Use trigger and status filters to identify manual runs, scheduled runs or failures.', 'Open **Detail**. Check start time, finish time and outcome. For a failure, note the Run ID and message.'],
          result: 'Use the last successful finish time as a reference. If a job is still active, wait for its result before requesting another refresh.',
        },
      },
    ],
  },
};
