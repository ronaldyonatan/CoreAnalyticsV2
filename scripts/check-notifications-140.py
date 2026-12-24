"""Aggregate production delivery status. No chat IDs, tokens, names or messages."""
from app.services import data_notifications as alerts


def main():
    if not alerts.enabled():
        raise SystemExit('Notifikasi tidak aktif')
    with alerts.connect() as db:
        db.execute('SET TRANSACTION READ ONLY')
        bots, = db.execute('SELECT count(*) FROM ca_studio.alert_bot').fetchone()
        print('Bot sistem:', 'tersimpan' if bots else 'belum dikonfigurasi')
        row = db.execute("""
          WITH recipients AS (
            SELECT r.* FROM ca_studio.alert_recipient r
            JOIN ca_studio.alert_bot b ON b.version=r.bot_version
            JOIN ca_identity.user_account u ON u.user_id=r.actor
            WHERE r.verified AND u.is_active AND NOT u.is_locked
          ), scheduled AS (
            SELECT * FROM recipients WHERE daily AND (health OR forensics)
          )
          SELECT (SELECT count(*) FROM recipients),
            (SELECT count(*) FROM recipients WHERE health),
            (SELECT count(*) FROM recipients WHERE forensics),
            (SELECT count(*) FROM recipients WHERE test_ok),
            (SELECT count(*) FROM recipients WHERE last_error IS NOT NULL),
            (SELECT max(last_sent) AT TIME ZONE 'Asia/Jakarta' FROM recipients),
            (SELECT max(recovery_sent) AT TIME ZONE 'Asia/Jakarta' FROM recipients),
            count(*), min(daily_next) AT TIME ZONE 'Asia/Jakarta',
            max(daily_attempt) FILTER (WHERE daily_ok) AT TIME ZONE 'Asia/Jakarta',
            count(*) FILTER (WHERE daily_ok IS FALSE),
            count(*) FILTER (WHERE daily_next < now() - interval '5 minutes')
          FROM scheduled
        """).fetchone()
        labels = ('Penerima terverifikasi','Data Health','Data Forensics','Tes terakhir berhasil',
                  'Penerima dengan galat pengiriman','Temuan terkirim terakhir (WIB)',
                  'Pemulihan terkirim terakhir (WIB)','Penerima harian 07.00 WIB',
                  'Jadwal terdekat (WIB)','Laporan harian berhasil terakhir (WIB)',
                  'Laporan harian gagal','Jadwal terlambat >5 menit')
        for label, value in zip(labels, row):
            print(label, value if value is not None else '—', sep=': ')


if __name__ == '__main__':
    main()
