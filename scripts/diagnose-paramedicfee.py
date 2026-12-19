"""Read-only probe inside the deployed reader. Never claim, publish or approve."""
import json
import logging
import os
import sys
import tempfile
from pathlib import Path

import duckdb
from historical_diff import _identifier
from historical_validation_main import oss_configuration, configured_storage
from parquet_reader import build_output_index, validate_request
from server import artifact_root


def duplicate_counts(db, keys):
    fields = ', '.join(_identifier(k) for k in keys)
    return db.execute(f'''
        SELECT count(*), coalesce(sum(n-1),0)
        FROM (SELECT count(*) AS n FROM baseline GROUP BY {fields} HAVING count(*)>1)
    ''').fetchone()


def check_candidates(db, columns, keys):
    # Prefer source line identifiers. Never generate a row number or use payment
    # status, amounts, dates or names to force uniqueness on a single snapshot.
    base = ['HealthcareID', 'TransactionNo', 'ParamedicID', 'TariffComponentID']
    if set(keys) != set(base):
        print('Identitas sudah berubah. Uji kandidat khusus empat kolom awal dilewati.')
        return
    optional = [k for k in ('SequenceNo', 'ItemID', 'FeeType', 'RegistrationNo') if k in columns]
    checks = [f'count(*) FILTER (WHERE {_identifier(k)} IS NULL OR trim(CAST({_identifier(k)} AS VARCHAR)) = \'\')'
              for k in base + optional]
    missing = db.execute('SELECT ' + ', '.join(checks) + ' FROM baseline').fetchone()
    invalid = {k: n for k, n in zip(base + optional, missing) if n}
    if invalid:
        print('Kolom dengan NULL atau teks kosong', json.dumps(invalid))
    if any(k in invalid for k in base):
        print('Periksa identitas dasar di sumber sebelum menambah kolom.')
        return
    # Keep the number of full groupings bounded. If even the widest eligible
    # combination collides, all of its subsets must collide too.
    available = [k for k in optional if k not in invalid]
    if not available:
        print('Kolom pembeda tambahan tidak tersedia atau kosong.')
        return
    print('Uji kandidat pada seluruh snapshot. Kolom dasar', json.dumps(base))
    def unique(extra):
        groups, surplus = duplicate_counts(db, base + extra)
        print('+', ' + '.join(extra), '| Grup ganda', groups, '| Baris berlebih', surplus)
        return groups == 0

    first = available[:1]
    if unique(first):
        selected = first
    elif len(available) == 1 or not unique(available):
        print('Tidak ada kombinasi unik dari kolom yang diuji. Periksa ID detail fee dan JOIN di sumber.')
        return
    else:
        # Remove redundant additions while preferring SequenceNo over other fields.
        selected = available
        for col in reversed(available):
            smaller = [k for k in selected if k != col]
            if smaller and smaller != first and unique(smaller):
                selected = smaller
    print('Kandidat unik pada snapshot ini', json.dumps(base + selected))
    print('Pastikan kolom pembeda tetap sama saat fee dikoreksi. Pengaturan belum diubah.')


def inspect_keys(directory, keys, day):
    files = sorted(str(f) for f in directory.glob('part-*.parquet'))
    with tempfile.TemporaryDirectory() as scratch, duckdb.connect(':memory:') as db:
        db.execute('SET temp_directory = ?', [scratch])
        db.execute("SET threads=1")
        db.execute("SET memory_limit='384MB'")
        db.execute("SET max_temp_directory_size='1GB'")
        db.execute("SET enable_progress_bar=false")
        db.from_parquet(files).create_view('baseline')
        columns = dict(row[:2] for row in db.execute('DESCRIBE baseline').fetchall())
        if any(col not in columns for col in [*keys, day]):
            print('VALIDATION_COLUMN_INVALID')
            return
        if not columns[day].startswith(('DATE', 'TIMESTAMP')):
            print('VALIDATION_DATE_TYPE_INVALID')
            return
        missing = ', '.join(f'count(*) - count({_identifier(k)})' for k in [*keys, day])
        null_counts = db.execute(f'SELECT {missing} FROM baseline').fetchone()
        print('Jumlah NULL per kolom', json.dumps(dict(zip([*keys, day], null_counts))))
        if any(null_counts):
            print('VALIDATION_NULL_KEY_OR_DATE')
            return
        groups, extra = duplicate_counts(db, keys)
        print('Grup identitas ganda', groups, '| Baris berlebih', extra)
        if groups:
            print('VALIDATION_DUPLICATE_KEY')
            check_candidates(db, columns, keys)
        else:
            print('Identitas unik dan tanggal valid pada snapshot ini.')


def diagnose(rows):
    if len(rows) != 1:
        print('Jumlah dataset cocok', len(rows), '— pemeriksaan dihentikan.')
        return
    data = rows[0]
    print('ParamedicFee', data['state'], data['checked_at'], 'WIB')
    if data['state'] != 'setup_error':
        print('Status sudah berubah. Snapshot tidak dibaca.')
        return
    print('Identitas', json.dumps(data['keys']), '| Tanggal', json.dumps(data['date_column']))
    print('Prasyarat', json.dumps(data['checks']))
    if not all(data['checks'].values()):
        print('Periksa prasyarat yang bernilai false atau null. Snapshot tidak dibaca.')
        return
    storage = configured_storage()
    _, root, _ = oss_configuration(os.environ, storage)
    run, node, _ = validate_request({'run_id': data['run_id'], 'node_id': data['node_id'], 'page': 1})
    print('Memeriksa manifest dan Parquet OSS ...')
    with artifact_root(root, storage, run, node) as work:
        schema, _, count = build_output_index(str(work), run, node)
        if count != data['row_count'] or schema != data['schema']:
            print('VALIDATION_VERSION_MISMATCH')
            return
        print('Manifest sesuai. Jumlah baris', count)
        manifest = json.loads((Path(work) / run / 'manifest.json').read_text())
        output = next(item for item in manifest['outputs'] if item['id'] == node)
        inspect_keys(Path(work) / run / output['path'], data['keys'], data['date_column'])


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    try:
        diagnose([json.loads(row) for row in sys.stdin if row.strip()])
    except Exception as exc:
        # Exception messages can contain private paths, credentials or row values.
        safe = {'PARQUET_ARTIFACT_INVALID', 'PARQUET_OUTPUT_NOT_FOUND', 'PARQUET_REQUEST_INVALID',
                'OSS Parquet part read failed', 'OSS manifest read failed', 'Invalid OSS manifest',
                'VALIDATION_ROOT_INVALID', 'VALIDATION_AUDIT_ROOT_INVALID'}
        print('Diagnosis terhenti', type(exc).__name__, str(exc) if str(exc) in safe else '')
        sys.exit(1)
