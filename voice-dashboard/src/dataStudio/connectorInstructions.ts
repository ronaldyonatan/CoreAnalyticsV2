import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';
import { sourceLabels } from './ConnectionUniverse';
import { connectorLabels, connectorPort, empty, enterprisePreviews, nativeTrial, pendingConnectors, universalPreviews } from './connectionFormData';

export const connectorGroups = [
  { status: 'configure', types: ['sqlserver', 'postgresql', 'typesense'] },
  { status: 'pending', types: [...pendingConnectors] },
  ...(nativeTrial ? [{ status: 'preview', types: [...enterprisePreviews, ...Object.keys(universalPreviews)] }] : []),
];
export const connectorName = (type: string) => connectorLabels[type] ?? sourceLabels[type];
export const connectorCount = connectorGroups.reduce((total, group) => total + group.types.length, 0);
export function statusLabel(status: string, language: SpotlightLanguage) {
  const id = language === 'id';
  if (status === 'preview') return id ? 'Pratinjau saja' : 'Preview only';
  if (status === 'pending') return id ? 'Dalam validasi' : 'Pending validation';
  return id ? 'Bisa dikonfigurasi' : 'Configurable';
}

type GuideField = { name: string; help: string; example?: string };
type GuideStage = { key: 'details' | 'account' | 'finish'; title: string; fields: GuideField[] };
const field = (name: string, help: string, example?: string): GuideField => ({name, help, example});

// Samples never come from the connection list or a user's saved credentials.
export function connectorInstructions(type: string, language: SpotlightLanguage) {
  const t = (id: string, en: string) => language === 'id' ? id : en;
  const label = connectorName(type);
  const status = connectorGroups.find(group => group.types.includes(type))!.status;
  const preview = status === 'preview';
  const planned = universalPreviews[type];
  const bq = type === 'bigquery';
  const search = type === 'typesense';
  const snow = type === 'snowflake';
  const form = { ...empty, server_port: connectorPort(type), connection_name: '', login_username: 'report_reader' };
  const details: GuideField[] = [];
  const account: GuideField[] = [];
  const stages: GuideStage[] = [{ key: 'details', title: t('Detail sumber', 'Source details'), fields: details }];
  let purpose = '';
  let hostHelp = '';
  let databaseHelp = '';
  let usage = '';
  const source = (name: string, host: string, database: string, hostHint: string, dbHint: string) => {
    form.connection_name = name;
    form.server_host = host;
    form.database_name = database;
    hostHelp = hostHint;
    databaseHelp = dbHint;
  };

  switch (type) {
    case 'sqlserver':
      purpose = t('Gunakan untuk laporan dari Microsoft SQL Server, misalnya transaksi klinik di Daily Tracking.', 'Use Microsoft SQL Server for reports such as clinic transactions in Daily Tracking.');
      source('Daily Tracking', 'sql.example.org', 'BI',
        t('Isi nama server atau alamat IP dari tim IT. Pisahkan nomor port ke kolom berikutnya.', 'Enter the server name or IP supplied by IT. Enter the port separately.'),
        t('Masukkan nama basis data yang berisi tabel transaksi. Nama tabel dipilih nanti di Dataset.', 'Enter the database containing the transactions. Choose the table later in Datasets.'));
      usage = t('Di Dataset, pilih koneksi aktif dan tabel yang ingin dibaca. SQL Query hanya muncul pada koneksi yang mendukungnya.', 'In Datasets, select the active connection and table. SQL Query is available on supported connections.');
      break;
    case 'postgresql':
      purpose = t('Gunakan untuk membaca data aplikasi yang disimpan di PostgreSQL, misalnya catatan kunjungan.', 'Read application data stored in PostgreSQL, such as visit records.');
      source('Visit reports', 'pg.example.org', 'clinic_reports',
        t('Gunakan alamat layanan PostgreSQL yang diberikan pengelola, tanpa awalan alamat web.', 'Use the PostgreSQL service address from your administrator, without a web prefix.'),
        t('Isi nama basis data. Jika tim IT juga memberikan nama skema seperti public, pilih tabel dalam skema itu nanti di Dataset.', 'Enter the database name. If IT also supplies a schema such as public, select its table later in Datasets.'));
      usage = t('Buka Dataset dan periksa apakah tabel pada skema yang dimaksud terlihat untuk akun ini.', 'Open Datasets and check that this account can see the tables in the intended schema.');
      break;
    case 'typesense':
      purpose = t('Gunakan untuk membaca koleksi pencarian, misalnya direktori layanan. Akses ditentukan oleh kunci API.', 'Read a search collection, such as a directory of services. The API key determines access.');
      source('Service directory', 'search.example.org', '',
        t('Salin nama host Typesense saja. Nama koleksi dipilih terpisah setelah aktivasi.', 'Copy only the Typesense hostname. Choose the collection separately after activation.'), '');
      usage = t('Buka Dataset dan pilih koleksi yang diizinkan. Jika daftar kosong, periksa izin kunci bersama pengelola.', 'Choose an allowed collection in Datasets. If the list is empty, check key permissions with the administrator.');
      break;
    case 'bigquery':
      purpose = t('Gunakan untuk melihat daftar tabel dan contoh data di Google BigQuery dengan akun layanan.', 'Browse tables and sample records in Google BigQuery using a service account.');
      source('Cloud reports', 'demo-clinic-01', 'daily_reports',
        t('Salin ID proyek Google Cloud yang memuat data. Periksa ID jika nama tampilan proyek berbeda.', 'Copy the Google Cloud project ID for the data. Check the ID if the display name differs.'),
        t('Isi ID dataset di dalam proyek tersebut. Pilih tabel setelah koneksi berhasil.', 'Enter the dataset ID inside that project. Choose the table after connecting.'));
      form.login_username = 'reader@demo-clinic-01.iam.gserviceaccount.com';
      usage = t('Akses terbatas pada daftar dan pratinjau tabel sesuai izin akun layanan. Eksekusi SQL BigQuery dan ETL belum tersedia.', 'Table lists and previews depend on service account access. BigQuery SQL jobs and ETL are unavailable here.');
      break;
    case 'azure_sql':
      purpose = t('Pilih untuk basis data Microsoft Azure SQL yang dikelola di cloud.', 'Choose this for managed Microsoft Azure SQL databases.');
      source('Azure reports', 'demo.database.windows.net', 'reporting',
        t('Gunakan nama server Azure SQL lengkap yang berakhiran .database.windows.net.', 'Use the complete Azure SQL server name ending in .database.windows.net.'),
        t('Salin nama database yang berada di server tersebut. Periksa agar tidak tertukar dengan nama langganan Azure.', 'Copy the database name on that server. Check that it is distinct from the Azure subscription name.'));
      break;
    case 'mysql':
      purpose = t('Gunakan untuk meninjau tabel aplikasi MySQL, misalnya data pemesanan.', 'Inspect MySQL application tables such as booking records.');
      source('Booking reports', 'mysql.example.org', 'bookings',
        t('Isi alamat server MySQL yang disediakan untuk laporan.', 'Enter the MySQL server address provided for reporting.'),
        t('Pilih nama database MySQL yang menyimpan pemesanan. Pastikan akun dapat melihat tabelnya.', 'Enter the MySQL database holding the bookings. Check that the account can see its tables.'));
      break;
    case 'mariadb':
      purpose = t('Pilih jika pengelola menyebut MariaDB sebagai sumber, misalnya untuk laporan stok.', 'Select this when your administrator identifies MariaDB as the source, for example for inventory reports.');
      source('Inventory', 'maria.example.org', 'inventory',
        t('Salin alamat layanan MariaDB. Pastikan jenis koneksinya MariaDB meskipun nomor port sama dengan MySQL.', 'Use the MariaDB service address. Check the connector type even if the port matches MySQL.'),
        t('Isi nama basis data persediaan yang dapat dibaca oleh akun laporan.', 'Enter the inventory database accessible to the reporting account.'));
      break;
    case 'redshift':
      purpose = t('Gunakan untuk memeriksa akses ke gudang data Amazon Redshift.', 'Check access to an Amazon Redshift data warehouse.');
      source('Warehouse', 'warehouse.example.org', 'analytics',
        t('Minta alamat koneksi Redshift dari pengelola AWS. Pisahkan nama host dan port.', 'Ask your AWS administrator for the Redshift endpoint. Separate the host and port.'),
        t('Gunakan nama database di dalam Redshift. Nama klaster digunakan untuk mengenali server.', 'Use the database name within Redshift. The cluster name identifies the server.'));
      usage = t('Saat ini hanya uji koneksi dan penyimpanan konfigurasi. Daftar tabel, pratinjau data, dan ETL belum tersedia.', 'Only testing and configuration saving are available. Table browsing, data previews and ETL are unavailable.');
      break;
    case 'oracle':
      purpose = t('Contoh koneksi ke layanan Oracle Database untuk laporan operasional.', 'Example connection to an Oracle Database service for operational reports.');
      source('Operations', 'oracle.example.org', 'REPORTS',
        t('Nama server Oracle yang diberikan oleh pengelola basis data.', 'Oracle server name from your database administrator.'),
        t('Nama layanan Oracle yang dituju. Minta nama layanan yang tepat kepada pengelola.', 'The Oracle service to connect to. Ask the administrator for the exact service name.'));
      break;
    case 'mongodb':
      purpose = t('Contoh koneksi ke kumpulan dokumen MongoDB, misalnya riwayat aktivitas aplikasi.', 'Example MongoDB connection for document collections such as activity records.');
      source('App activity', 'mongo.example.org', 'activity',
        t('Nama host layanan MongoDB yang menyimpan dokumen.', 'Hostname of the MongoDB service holding the documents.'),
        t('Nama database tempat koleksi dokumen berada. Lokasi akun dapat berbeda.', 'Database containing the document collection. The account may be defined elsewhere.'));
      break;
    case 'snowflake':
      purpose = t('Contoh akses ke Snowflake. Akun, tempat pemrosesan dan lokasi data mempunyai isian terpisah.', 'Snowflake example. The account, compute warehouse and data location have separate fields.');
      source('Finance', 'org-account', 'FINANCE',
        t('Pengenal akun Snowflake dari pengelola, biasanya mencakup organisasi dan akun.', 'The Snowflake account identifier supplied by the administrator.'),
        t('Nama database yang menyimpan data laporan. Tentukan skema di bagian berikutnya.', 'Name of the reporting database. The schema appears in the next section.'));
      break;
  }


  if (planned) {
    const plans: Record<string, { name: string; purpose: string; fields: [string, string][] }> = {
      rest: {
        name: 'Visit API', purpose: t('Membaca data yang dibagikan aplikasi melalui alamat web.', 'Read data that an application shares via a web address.'),
        fields: [
          ['https://api.example.org/v1', t('Alamat dasar layanan dari dokumentasi penyedia. Jangan sertakan kunci akses.', 'The base address from the provider’s documentation. Leave out access keys.')],
          ['API key', t('Cara layanan mengenali pengguna. Tulis jenis aksesnya saja.', 'The method the service uses to identify callers. Specify only the method.')],
          ['GET', t('Metode untuk meminta data. GET lazim digunakan untuk membaca.', 'The method for requesting data. GET is commonly used for reads.')],
        ],
      },
      odata: {
        name: 'Orders', purpose: t('Menelusuri kumpulan data yang dibagikan aplikasi bisnis melalui OData.', 'Browse collections shared by business applications using OData.'),
        fields: [
          ['https://erp.example.org/odata/', t('Alamat utama layanan sebelum nama kumpulan data.', 'The service root before the collection name.')],
          ['4.0', t('Versi OData yang didukung layanan. Tanyakan kepada pengelola aplikasi.', 'The OData version supported by the service. Ask the application owner.')],
          ['OAuth 2.0', t('Jenis autentikasi yang tercantum di panduan penyedia.', 'The sign-in method listed by the provider.')],
        ],
      },
      google_sheets: {
        name: 'Monthly plan', purpose: t('Menentukan lembar kerja Google Sheets yang berisi data laporan.', 'Identify the Google Sheets tab containing report data.'),
        fields: [
          ['demoSheetId123', t('Bagian di antara /d/ dan /edit pada tautan spreadsheet.', 'The part between /d/ and /edit in the spreadsheet link.')],
          ['Targets', t('Nama tab di bagian bawah lembar kerja, termasuk spasinya.', 'The tab name at the bottom of the sheet, including spaces.')],
          ['demo-clinic-01', t('ID proyek Google Cloud yang disiapkan pengelola untuk akses Sheets.', 'The Google Cloud project ID prepared for Sheets access.')],
        ],
      },
      azure_blob: {
        name: 'Azure export', purpose: t('Menentukan lokasi file laporan dalam penyimpanan Azure Blob.', 'Identify the report files in Azure Blob storage.'),
        fields: [
          ['demoreports', t('Nama akun penyimpanan dari portal Azure.', 'Storage account name from the Azure portal.')],
          ['reports', t('Nama wadah file di dalam akun tersebut.', 'Name of the container holding the files in that account.')],
          ['visits/daily/', t('Awalan nama file untuk membatasi pilihan ke laporan kunjungan harian.', 'The start of each file path to limit selection to daily visit reports.')],
        ],
      },
      amazon_s3: {
        name: 'S3 export', purpose: t('Menentukan kelompok file laporan di penyimpanan Amazon S3.', 'Identify a set of report files in Amazon S3 storage.'),
        fields: [
          ['ap-southeast-3', t('Kode wilayah tempat penyimpanan dibuat. Salin dari detail bucket.', 'Region code of the storage location. Copy it from the bucket details.')],
          ['demo-reports', t('Nama tempat file disimpan di S3, tanpa awalan s3://.', 'The storage bucket name without the s3:// prefix.')],
          ['exports/daily/', t('Bagian awal jalur file di dalam bucket. Sertakan garis miring jika memilih folder.', 'Start of the object path inside the bucket. Include the trailing slash for a folder.')],
        ],
      },
      sftp: {
        name: 'Daily files', purpose: t('Menentukan folder pengiriman file harian di server SFTP.', 'Locate the daily file delivery folder on an SFTP server.'),
        fields: [
          ['files.example.org', t('Nama server pengiriman file dari pengelola.', 'The file transfer hostname from your administrator.')],
          ['22', t('Nomor port SFTP. Cocokkan dengan nomor yang diberikan pengelola.', 'SFTP port. Confirm the number with the administrator.')],
          ['/reports/daily', t('Lokasi folder di server tempat file tersedia.', 'Folder on the remote server where the files are delivered.')],
          ['file_reader', t('Nama akun yang diberi akses baca ke folder tersebut.', 'Name of the account with read access to that folder.')],
        ],
      },
    };
    const plan = plans[type];
    purpose = plan.purpose;
    form.connection_name = plan.name;
    planned.fields.forEach((name, index) => {
      const [example, help] = plan.fields[index];
      details.push(field(name, help, example));
    });
  } else {
    details.push(field(bq ? 'Google Cloud Project ID' : snow ? 'Account Identifier' : 'Server Host', hostHelp, form.server_host));
    if (!bq) details.push(field('Port', t('Nomor jalur masuk ke server. Biarkan angka bawaan kecuali pengelola memberi nomor lain.', 'Server port number. Keep the default unless your administrator supplies a different number.'), String(form.server_port)));
    if (!search) details.push(field(bq ? 'BigQuery Dataset ID' : type === 'oracle' ? 'Service Name' : 'Database', databaseHelp, form.database_name));

    if (bq) {
      account.push(field('Service Account Email', t('Salin alamat akun layanan sesuai client_email di berkas JSON.', 'Copy the service account email matching client_email in the JSON file.'), form.login_username));
      account.push(field('Service Account JSON', t('Pilih berkas kunci JSON dari pengelola, maksimum 10 KB. Pastikan akunnya sama dengan email di atas.', 'Select the administrator-provided JSON key file, up to 10 KB. Check that it matches the email above.')));
    } else if (search) {
      account.push(field('API key', t('Masukkan kunci baca dari pengelola Typesense yang mengizinkan akses ke koleksi tujuan.', 'Enter the read key provided for the intended Typesense collections.')));
    } else {
      account.push(field('Database Username', t('Gunakan nama akun baca yang diberikan pengelola basis data.', 'Use the read-only account supplied by your database administrator.'), form.login_username));
      if (!preview) account.push(field('Password', t('Isi kata sandi akun basis data tersebut hanya di formulir Koneksi.', 'Enter the password for that database account only in the Connections form.')));
    }
    if (!bq && !preview) form.password = '••••••••';
    if (type === 'mongodb') account.push(field('Authentication Database', t('Basis data tempat akun didaftarkan.', 'Database where the account is registered.'), 'admin'));
    if (snow) account.push(
      field('Warehouse', t('Sumber daya yang digunakan untuk menjalankan kueri.', 'Compute resources used to run queries.'), 'COMPUTE_WH'),
      field('Schema', t('Kelompok tabel di dalam database.', 'Group of tables inside the database.'), 'PUBLIC'),
      field('Role', t('Peran yang menentukan izin baca akun.', 'Role that defines what the account can read.'), 'ANALYTICS_READER'),
    );
    account.push(field('Timeout (seconds)', t('Batas waktu menunggu koneksi dalam detik. Pilih antara 1 dan 60.', 'How long to wait for a connection in seconds. Choose between 1 and 60.'), String(form.connection_timeout_seconds)));
    account.push(field('Transport security', type === 'sqlserver'
      ? t('Aktifkan Encrypt Transport. Biarkan Trust Server Certificate kosong untuk penggunaan normal. Jika sertifikat ditolak, hubungi tim IT.', 'Enable Encrypt Transport. Leave Trust Server Certificate unchecked for normal use. Ask IT about certificate errors.')
      : bq || search ? t('Gunakan HTTPS agar data dikirim melalui sambungan terenkripsi.', 'Use HTTPS to encrypt data in transit.')
      : t('Gunakan Encrypt Transport. Minta pengelola memastikan sertifikat server dapat diverifikasi.', 'Use Encrypt Transport. Ask the administrator to confirm that the server certificate can be verified.')));
    stages.push({ key: 'account', title: t('Akun & keamanan', 'Account & security'), fields: account });
    if (!preview) {
      const finish = [
        field('Test Connection', t('Uji alamat dan akun. Jika gagal, cocokkan kembali alamat, port bila ada, serta izin akun dengan pengelola.', 'Test the address and account. If it fails, verify the address, port if applicable and permissions with the administrator.')),
        field('Save Connection', t('Simpan konfigurasi. Cari nama koneksi yang baru disimpan di Connection List.', 'Save your configuration. Find the new connection by name in Connection List.')),
      ];
      if (nativeTrial && type !== 'redshift') finish.push(field('Test & Activate', t('Pilih koneksi yang tersimpan. Di panel detail, klik Test & Activate. Periksa apakah status berubah menjadi ACTIVE.', 'Select the saved connection. In the details panel, click Test & Activate and check for ACTIVE status.')));
      stages.push({ key: 'finish', title: t('Uji & simpan', 'Test & save'), fields: finish });
    }
  }

  details.unshift(field('Connection Name', t('Beri nama yang mudah dicari saat memilih sumber data.', 'Give this connection an easy-to-find name.'), form.connection_name));
  if (preview) usage = t('Formulir ini hanya memperlihatkan rencana pengaturan. Uji koneksi dan simpan belum tersedia.', 'This form shows planned settings. Testing and saving are unavailable.');
  if (!usage) usage = t('Daftar dan pratinjau tabel masih dalam validasi. Penyimpanan dataset dan ETL belum tersedia.', 'Table browsing and previews are pending validation. Stored datasets and ETL are unavailable.');
  const sample = Object.fromEntries(details.map(item => [item.name, item.example ?? '']));
  return { label, status, purpose, usage, stages, form, sample };
}
