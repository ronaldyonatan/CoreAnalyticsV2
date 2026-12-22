// Keep the SQL and driver diagnostics out of the UI. Both editors use these public codes.
const messages = new Map<string, string>([
  ['QUERY_SQL_PERMISSION_DENIED', 'SQL Server menolak akses (229). Minta admin database memeriksa izin SELECT akun koneksi pada setiap tabel atau view, termasuk yang digunakan dalam JOIN.'],
  ['QUERY_SQL_OBJECT_NOT_FOUND', 'Tabel atau view tidak ditemukan. Periksa nama, schema, database, dan izin akses.'],
  ['QUERY_SQL_COLUMN_NOT_FOUND', 'Kolom tidak ditemukan. Periksa nama dan alias kolom.'],
  ['QUERY_SQL_COLUMN_AMBIGUOUS', 'Nama kolom ada di beberapa tabel. Tambahkan alias tabel pada setiap kolom yang sama.'],
  ['QUERY_SQL_SYNTAX_ERROR', 'Sintaks SQL belum valid. Periksa kembali query. Pemisah GO belum didukung.'],
  ['QUERY_EXECUTION_IDENTITY_UNSAFE', 'Hak akses akun SQL terlalu luas. Gunakan akun khusus baca-saja.'],
  ['QUERY_PREVIEW_COLUMNS_INVALID', 'Gunakan 1–128 kolom dengan nama unik. Beri alias untuk ekspresi dan kolom bernama sama.'],
  ['QUERY_PREVIEW_TOO_LARGE', 'Hasil preview terlalu besar. Pilih lebih sedikit kolom.'],
  ['QUERY_PREVIEW_TIMEOUT', 'Batas waktu preview terlewati. Periksa koneksi dan persempit cakupan query.'],
  ['QUERY_PREVIEW_UNAVAILABLE', 'Preview gagal. Jalankan Test Connection, lalu coba SELECT sederhana untuk memeriksa akses ke tabel.'],
  ['QUERY_CONNECTION_NOT_ENABLED', 'Admin belum mengaktifkan penyimpanan dataset SQL untuk koneksi ini.'],
  ['SQL_LOGIN_FAILED', 'SQL Server menolak login. Periksa kredensial di Connections.'],
  ['SQL_DATABASE_UNAVAILABLE', 'Database tidak tersedia atau akun koneksi tidak memiliki akses.'],
  ['SQL_HOST_UNREACHABLE', 'Server tidak terjangkau. Periksa jaringan dan lakukan Test Connection.'],
  ['SQL_CONNECTION_TIMEOUT', 'Koneksi ke SQL Server melewati batas waktu. Periksa jaringan dan lakukan Test Connection.'],
  ['SQL_TLS_CERTIFICATE_UNTRUSTED', 'Sertifikat SQL Server tidak dipercaya. Hubungi admin untuk memeriksa sertifikat.'],
  ['SQL_TLS_NEGOTIATION_FAILED', 'Koneksi TLS ke SQL Server gagal. Minta admin memeriksa konfigurasi TLS.'],
  ['QUERY_LOCAL_CROSS_DATABASE_UNSUPPORTED', 'Gunakan tabel dari satu database. Linked server belum didukung.'],
  ['QUERY_LOCAL_BASE_TABLE_REQUIRED', 'Periksa izin SELECT pada semua tabel di database ini. View dan synonym belum didukung untuk penyimpanan.'],
]);
export function sqlQueryError(code: string) {
  return messages.get(code) ?? (code.startsWith('QUERY_LOCAL_')
    ? 'Gunakan SELECT dan JOIN langsung pada tabel di database koneksi ini.' : undefined);
}
