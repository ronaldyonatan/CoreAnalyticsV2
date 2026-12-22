"""Local-only checks on published Parquet. Never persist a row or a key value."""
import json
import logging
import os
import re
from itertools import combinations
import time
from tempfile import TemporaryDirectory

import duckdb
import psycopg

from historical_artifact_lock import artifact_lock
from historical_diff import _identifier
from historical_validation_main import configuration
from parquet_reader import build_output_index, validate_request


# Only consider identifier-like columns for automatic additions. A price or
# timestamp can be unique today but change when a transaction is corrected.
def identifier_rank(name):
    words = re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', name).lower()
    parts = re.findall(r'[a-z0-9]+', words)
    if not parts or set(parts) & {'price','amount','qty','total','balance','name','email','phone','updated','created','timestamp','salary','status'}:
        return None
    if not (set(parts) & {'id','uuid','key','code','kode','no','number','nomor','seq','sequence','urut','line','baris'}
            or re.search(r'(id|no|code|key|number)$', name)):
        return None
    if set(parts) & {'order','transaction','transaksi','invoice','record','sales','detail','uuid','trx'}:
        return 0
    if set(parts) & {'sequence','seq','line','urut','baris','item','branch','cabang','facility','healthcare','site','store'}:
        return 1
    return 2


def recommend(db, types, keys, date_column, metrics, count, refresh_keys):
    if count < 2:
        return [], 'insufficient'
    if not keys and metrics['groups']:
        return [], 'identical'
    if keys and not metrics['groups'] and not metrics['null_keys'] and (not refresh_keys or keys == refresh_keys):
        return keys, 'verified'

    # Bound the search, especially for very wide tables. Use the sample to
    # discard impossible keys only. A positive match always requires all rows.
    ranked = []
    for name, kind in types.items():
        rank = identifier_rank(name)
        if name != date_column and rank is not None and kind.startswith(
                ('VARCHAR','UUID','TINYINT','SMALLINT','INTEGER','BIGINT','HUGEINT','UINTEGER','UBIGINT','DECIMAL')):
            ranked.append((rank,name))
    seed = list(dict.fromkeys([k for k in refresh_keys + keys if k in types]))
    names = list(dict.fromkeys(seed + [name for _,name in sorted(ranked,key=lambda x:x[0])]))[:12]
    if not names:
        return [], 'not_found'
    fields = ','.join(map(_identifier, names))
    sample = db.execute(f'SELECT {fields} FROM snapshot LIMIT 4096').fetchall()
    pool = [i for i in range(len(names)) if all(row[i] is not None for row in sample)]
    checked = set()
    probes = 0
    def candidates():
        if refresh_keys and all(k in names for k in refresh_keys):
            yield tuple(names.index(k) for k in refresh_keys)
        base = tuple(i for i in pool if names[i] in keys)
        # Try extending a selected business identifier before replacing it.
        for prefix in ([base, ()] if base else [()]):
            remaining = [i for i in pool if i not in prefix]
            for size in range(0 if prefix else 1, min(len(remaining),8-len(prefix))+1):
                for extra in combinations(remaining,size):
                    yield prefix + extra

    for candidate in candidates():
        signature = frozenset(candidate)
        if signature in checked or not signature.issubset(pool):
            continue
        checked.add(signature)
        cols = [names[i] for i in candidate]
        if set(cols)==set(keys) and (metrics['groups'] or metrics['null_keys']):
            continue
        seen = set()
        for row in sample:
            value = tuple(row[i] for i in candidate)
            if value in seen:
                break
            seen.add(value)
        else:
            quoted = list(map(_identifier,cols))
            missing = ' OR '.join(k+' IS NULL' for k in quoted)
            invalid = db.execute(f"""SELECT 1 FROM snapshot GROUP BY {','.join(quoted)}
                                      HAVING count(*)>1 OR {missing} LIMIT 1""").fetchone()
            if not invalid:
                return cols, 'verified'
            probes += 1
            if probes >= 8:
                break
    return [], 'not_found'


def measure(files, keys, date_column, *, row_count=None, refresh_keys=None):
    with TemporaryDirectory(prefix='ca-health-') as temp, duckdb.connect(':memory:') as db:
        db.execute('SET temp_directory = ?', [temp])
        db.execute("""SET threads=1; SET preserve_insertion_order=false;
                    SET memory_limit='512MB'; SET max_temp_directory_size='3GB';
                    SET enable_progress_bar=false; SET TimeZone='Asia/Jakarta'""")
        db.from_parquet(files).create_view('snapshot')
        types = {row[0]:row[1] for row in db.execute('DESCRIBE snapshot').fetchall()}
        if any(k not in types for k in keys) or (date_column and not types.get(date_column, '').startswith(('DATE','TIMESTAMP'))):
            raise ValueError('COLUMN_CHANGED')
        # NULL is invalid in a business key. An exact row match includes matching NULLs.
        missing = ' OR '.join(_identifier(k)+' IS NULL' for k in keys) or 'FALSE'
        dt = _identifier(date_column) if date_column else None
        dates = f'count(*) FILTER (WHERE {dt} IS NULL), max({dt}::DATE)' if dt else '0, NULL'
        nulls, empty_dates, latest = db.execute(
            f'SELECT count(*) FILTER (WHERE {missing}), {dates} FROM snapshot').fetchone()
        fields = ','.join(_identifier(k) for k in (keys or list(types)))
        groups, extra = db.execute(f"""
            SELECT count(*),coalesce(sum(n-1),0) FROM (
              SELECT count(*) AS n FROM snapshot WHERE NOT ({missing})
              GROUP BY {fields} HAVING count(*)>1
            ) grouped""").fetchone()
        metrics = dict(groups=groups, extra=int(extra), null_keys=nulls, null_dates=empty_dates,
                       latest=latest.isoformat() if latest else None)
        if row_count is not None:
            try:
                suggested, reason = recommend(db, types, keys, date_column, metrics, row_count, refresh_keys or [])
            except (duckdb.Error, TypeError, ValueError) as error:
                logging.warning('Key search unavailable (%s)',type(error).__name__)
                suggested, reason = [], 'unavailable'
            metrics.update(suggested=suggested, reason=reason)
        return metrics


def inspect_snapshot(root, audits, job, storage=None):
    run, node, _ = validate_request(dict(run_id=job['run_id'], node_id=job['output_node_id'], page=1))
    from server import artifact_root
    with artifact_lock(audits.root, job['output_version_id']), artifact_root(root,storage,run,node) as work:
        schema, groups, count = build_output_index(str(work), run, node)
        expected = job['schema_json']
        if isinstance(expected, str):
            expected = json.loads(expected)
        if count != job['row_count'] or schema != expected:
            raise ValueError('VERSION_MISMATCH')
        if not count:
            return dict(groups=0, extra=0, null_keys=0, null_dates=0, latest=None, suggested=[], reason='insufficient')
        files = sorted({str(group[0]) for group in groups})
        return measure(files, job['keys'], job['date_column'], row_count=count, refresh_keys=job.get('refresh_keys'))


def main():
    storage = None
    if os.getenv('STUDIO_DATASET_HEALTH') == 'oss':
        from historical_validation_main import oss_configuration
        from oss_parquet_storage import configured_storage
        from core_pg_pool import connect
        storage = configured_storage()
        options, root, audits = oss_configuration(os.environ, storage)
    elif os.getenv('STUDIO_DATASET_HEALTH') == 'YES_LOCAL_ONLY':
        options, root, audits = configuration(os.environ)
        connect = psycopg.connect
    else:
        raise RuntimeError('HEALTH_DISABLED')
    options['application_name'] = 'dataset_health'
    while True:
        try:
            with connect(**options) as conn:
                job = conn.execute('SELECT ca_studio.dataset_health_claim()').fetchone()[0]
            if not job:
                time.sleep(15)
                continue
            try:
                result = json.dumps(inspect_snapshot(root, audits, job, storage))
            except Exception as error:
                logging.error('Scan unavailable (%s)', type(error).__name__)
                result = None
            with connect(**options) as conn:
                conn.execute('SELECT ca_studio.dataset_health_finish(%s::uuid,%s::jsonb)', (job['token'], result))
        except Exception as error:
            logging.error('Monitor unavailable (%s)', type(error).__name__)
            time.sleep(30)


if __name__ == '__main__':
    main()
