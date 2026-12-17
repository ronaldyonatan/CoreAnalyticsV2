"""Compare immutable snapshots; no candidate is published by this module.

Callers must verify complete manifests, authorize access and pin both snapshots.
A comparison failing validation must never be interpreted as a deletion.
"""
from datetime import date
import math
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory, NamedTemporaryFile
import duckdb


def _identifier(name):
    return '"' + name.replace('"', '""') + '"'


def _equal(left, right):
    # DuckDB considers NaN equal to NaN; mirror its IS DISTINCT FROM behavior.
    if left is None or right is None:
        return left is right
    try:
        if math.isnan(left) and math.isnan(right):
            return True
    except (TypeError, ValueError):
        pass
    return left == right


def compare_historical(old_dir, new_dir, keys, date_column, cutoff, *, limit=100, offset=0, audit_path=None, review_path=None, include_items=True):
    if not isinstance(keys, list) or not 1 <= len(keys) <= 8 or len(set(keys)) != len(keys):
        raise ValueError('VALIDATION_KEY_INVALID')
    if any(not isinstance(v, str) or not v or '\x00' in v for v in [*keys, date_column]):
        raise ValueError('VALIDATION_COLUMN_INVALID')
    if not isinstance(cutoff, str):
        raise ValueError('VALIDATION_CUTOFF_INVALID')
    try:
        if date.fromisoformat(cutoff).isoformat() != cutoff:
            raise ValueError()
    except ValueError:
        raise ValueError('VALIDATION_CUTOFF_INVALID') from None
    if type(limit) is not int or not 1 <= limit <= 500 or type(offset) is not int or not 0 <= offset <= 10000000:
        raise ValueError('VALIDATION_PAGE_INVALID')
    paths = []
    for folder in (old_dir, new_dir):
        path = Path(folder).resolve()
        files = sorted(path.glob('part-*.parquet'))
        if not files or not (path / '_SUCCESS').is_file() or any(f.is_symlink() or not f.is_file() for f in files):
            raise ValueError('VALIDATION_SNAPSHOT_INCOMPLETE')
        paths.append([str(f) for f in files])
    temporary = TemporaryDirectory(prefix='coreanalytics-historical-')
    conn = None
    temporary_output = None
    try:
        conn = duckdb.connect(':memory:')
        conn.execute('SET temp_directory = ?', [temporary.name])
        conn.execute("SET threads=1")
        conn.execute("SET preserve_insertion_order=false")
        conn.execute("SET memory_limit='768MB'")
        conn.execute("SET max_temp_directory_size='4GB'")
        conn.execute("SET enable_progress_bar=false")
        for view, files in zip(('previous_snapshot', 'candidate_snapshot'), paths):
            conn.from_parquet(files).create_view(view)
        old_schema = [(row[0], row[1]) for row in conn.execute('DESCRIBE previous_snapshot').fetchall()]
        new_schema = [(row[0], row[1]) for row in conn.execute('DESCRIBE candidate_snapshot').fetchall()]
        if old_schema != new_schema or len({name.casefold() for name, _ in old_schema}) != len(old_schema):
            raise ValueError('VALIDATION_SCHEMA_CHANGED')
        types = dict(old_schema)
        if any(key not in types for key in keys) or date_column not in types:
            raise ValueError('VALIDATION_COLUMN_INVALID')
        if not types[date_column].startswith(('DATE', 'TIMESTAMP')):
            raise ValueError('VALIDATION_DATE_TYPE_INVALID')
        for view in ('previous_snapshot', 'candidate_snapshot'):
            not_null = ' OR '.join(f'{_identifier(k)} IS NULL' for k in keys + [date_column])
            if conn.execute(f'SELECT 1 FROM {view} WHERE {not_null} LIMIT 1').fetchone():
                raise ValueError('VALIDATION_NULL_KEY_OR_DATE')
            fields = ','.join(_identifier(k) for k in keys)
            if conn.execute(f'SELECT 1 FROM {view} GROUP BY {fields} HAVING count(*) > 1 LIMIT 1').fetchone():
                raise ValueError('VALIDATION_DUPLICATE_KEY')
        columns = [name for name, _ in old_schema]
        condition = ' AND '.join(f'o.{_identifier(k)} = n.{_identifier(k)}' for k in keys)
        old_first = 'o.' + _identifier(keys[0]); new_first = 'n.' + _identifier(keys[0])
        changes = ' OR '.join(f'o.{_identifier(c)} IS DISTINCT FROM n.{_identifier(c)}' for c in columns if c not in keys) or 'FALSE'
        classification = f"CASE WHEN {old_first} IS NULL THEN 'added' WHEN {new_first} IS NULL THEN 'removed' ELSE 'changed' END"
        history = f'(CAST(o.{_identifier(date_column)} AS DATE) < ? OR CAST(n.{_identifier(date_column)} AS DATE) < ?)'
        where = f'({old_first} IS NULL OR {new_first} IS NULL OR ({changes})) AND {history}'
        joined = f'FROM previous_snapshot o FULL OUTER JOIN candidate_snapshot n ON {condition} WHERE {where}'
        counts = {'added': 0, 'removed': 0, 'changed': 0}
        if audit_path is not None:
            # Materialize the exact delta once. Only this private file is used
            # for counts and the safe review, and it is published last.
            audit = Path(audit_path)
            if not audit.is_absolute() or not audit.parent.is_dir():
                raise ValueError('VALIDATION_AUDIT_PATH_INVALID')
            with NamedTemporaryFile(prefix='.historical-', suffix='.parquet', dir=audit.parent, delete=False) as output:
                temporary_output = output.name
            conn.execute(f"COPY (SELECT {classification} AS kind, o AS previous, n AS candidate {joined}) TO ? (FORMAT PARQUET, COMPRESSION ZSTD)", [cutoff, cutoff, temporary_output])
            conn.from_parquet(temporary_output).create_view('historical_delta')
            groups = conn.execute('SELECT kind, count(*) FROM historical_delta GROUP BY kind')
        else:
            groups = conn.execute(f'SELECT {classification} AS kind, count(*) {joined} GROUP BY kind', [cutoff, cutoff])
        for kind, count in groups.fetchall():
            counts[kind] = count
        if review_path is not None and sum(counts.values()):
            # A historical change uses the old row (or stays absent for a new
            # historical row); current rows use the new snapshot. Consider
            # both dates so moving a row across the boundary cannot bypass review.
            destination = Path(review_path)
            if not destination.is_absolute() or not destination.parent.is_dir() or destination.exists() or destination.is_symlink():
                raise ValueError('VALIDATION_REVIEW_PATH_INVALID')
            if audit_path is not None:
                # Keys are unique and non-null on each side. Keep all candidate
                # rows except flagged ones, then restore flagged old rows. This
                # also handles additions, removals and moves across the cutoff.
                exclude = ' AND '.join(f'n.{_identifier(k)} = d.candidate.{_identifier(k)}' for k in keys)
                restore = ' AND '.join(f'o.{_identifier(k)} = d.previous.{_identifier(k)}' for k in keys)
                sql = (f'SELECT n.* FROM candidate_snapshot n ANTI JOIN historical_delta d ON {exclude} '
                       f'UNION ALL SELECT o.* FROM previous_snapshot o SEMI JOIN historical_delta d ON {restore}')
                params = []
            else:
                # SQL three-valued NULL logic must not hide fresh inserts/deletes.
                historical=f'coalesce({history}, FALSE)'
                selected=','.join(f'CASE WHEN {historical} THEN o.{_identifier(c)} ELSE n.{_identifier(c)} END AS {_identifier(c)}' for c in columns)
                selection=f'(({historical} AND {old_first} IS NOT NULL) OR (NOT {historical} AND {new_first} IS NOT NULL))'
                sql=f'SELECT {selected} FROM previous_snapshot o FULL OUTER JOIN candidate_snapshot n ON {condition} WHERE {selection}'
                params=[value for _ in columns for value in (cutoff,cutoff)]+[cutoff,cutoff,cutoff,cutoff]
            os.mkdir(destination,0o700)
            try:
                path=destination/'part-00000.parquet'
                conn.execute('COPY ('+sql+') TO ? (FORMAT PARQUET, COMPRESSION ZSTD)',[*params,str(path)])
                with path.open('rb') as durable: os.fsync(durable.fileno())
                (destination/'_SUCCESS').touch(mode=0o600,exist_ok=False)
                directory_fd=os.open(destination,os.O_RDONLY | getattr(os,'O_DIRECTORY',0))
                try: os.fsync(directory_fd)
                finally: os.close(directory_fd)
                parent_fd=os.open(destination.parent,os.O_RDONLY | getattr(os,'O_DIRECTORY',0))
                try: os.fsync(parent_fd)
                finally: os.close(parent_fd)
            except BaseException:
                shutil.rmtree(destination)
                raise
        if audit_path is not None:
            os.chmod(temporary_output, 0o600)
            with open(temporary_output,'rb') as durable:
                os.fsync(durable.fileno())
            os.replace(temporary_output, audit)
            temporary_output = None
            directory_fd=os.open(audit.parent,os.O_RDONLY | getattr(os,'O_DIRECTORY',0))
            try: os.fsync(directory_fd)
            finally: os.close(directory_fd)
        if not include_items or offset >= sum(counts.values()):
            return {'counts': counts, 'items': [], 'limit': limit, 'offset': offset}
        projection = ','.join([f'o.{_identifier(c)} AS {_identifier("old_" + str(i))}' for i, c in enumerate(columns)] + [f'n.{_identifier(c)} AS {_identifier("new_" + str(i))}' for i, c in enumerate(columns)])
        ordering = ','.join(f'coalesce(o.{_identifier(k)}, n.{_identifier(k)})' for k in keys)
        rows = conn.execute(f'SELECT {classification} AS kind,{projection} {joined} ORDER BY {ordering} LIMIT ? OFFSET ?', [cutoff, cutoff, limit, offset]).fetchall()
        items = []
        for row in rows:
            old = dict(zip(columns, row[1:1 + len(columns)])) if row[0] != 'added' else None
            new = dict(zip(columns, row[1 + len(columns):])) if row[0] != 'removed' else None
            changed = [c for c in columns if old is not None and new is not None and not _equal(old[c], new[c])]
            items.append({'kind': row[0], 'old': old, 'new': new, 'changed_columns': changed})
        return {'counts': counts, 'items': items, 'limit': limit, 'offset': offset}
    finally:
        if conn is not None:
            conn.close()
        if temporary_output is not None:
            Path(temporary_output).unlink(missing_ok=True)
        temporary.cleanup()
