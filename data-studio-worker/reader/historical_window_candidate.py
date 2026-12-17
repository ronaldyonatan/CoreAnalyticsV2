"""Build a complete immutable candidate from one verified date window.

This helper does not access a source, schedule work, authorize a dataset, or
publish anything. Callers must pin the approved baseline and verify that the
window query completed in full before passing ``source_complete=True``.
"""
from datetime import date
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb


def _column(name):
    if not isinstance(name, str) or not name or len(name) > 128 or '\x00' in name:
        raise ValueError('WINDOW_COLUMN_INVALID')
    return '"' + name.replace('"', '""') + '"'


def _day(value):
    try:
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError()
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError('WINDOW_RANGE_INVALID') from None


def _snapshot(folder):
    path = Path(folder)
    if path.is_symlink() or not path.is_dir() or not (path / '_SUCCESS').is_file() or (path / '_SUCCESS').is_symlink():
        raise ValueError('WINDOW_SNAPSHOT_INCOMPLETE')
    files = sorted(path.glob('part-*.parquet'))
    if not files or any(file.is_symlink() or not file.is_file() for file in files):
        raise ValueError('WINDOW_SNAPSHOT_INCOMPLETE')
    return [str(file.resolve()) for file in files]


def build_window_candidate(baseline, window, destination, *, keys, date_column, start, end_exclusive, source_complete, allow_empty=False, allow_removals=False, review_before=None, review_baseline=None):
    """Replace [start, end_exclusive) in baseline with a complete window.

    Empty windows and missing prior rows fail closed unless explicitly approved
    by a trusted caller. Duplicate keys and keys that moved across the window
    boundary fail closed; a caller must obtain a wider complete window.
    """
    if source_complete is not True or type(allow_empty) is not bool or type(allow_removals) is not bool:
        raise ValueError('WINDOW_SOURCE_NOT_VERIFIED')
    if (not isinstance(keys, list) or not 1 <= len(keys) <= 8
            or any(not isinstance(key, str) for key in keys) or len(set(keys)) != len(keys)):
        raise ValueError('WINDOW_KEY_INVALID')
    quoted_keys = [_column(key) for key in keys]
    day_col = _column(date_column)
    lower, upper = _day(start), _day(end_exclusive)
    if lower >= upper:
        raise ValueError('WINDOW_RANGE_INVALID')
    base_files, window_files = _snapshot(baseline), _snapshot(window)
    dest = Path(destination)
    if not dest.is_absolute() or not dest.parent.is_dir() or dest.exists() or dest.is_symlink():
        raise ValueError('WINDOW_DESTINATION_INVALID')
    with TemporaryDirectory(prefix='.window-', dir=dest.parent) as stage, TemporaryDirectory(prefix='ca-window-duckdb-') as scratch:
        con = duckdb.connect(':memory:')
        try:
            con.execute('SET temp_directory = ?', [scratch])
            con.execute("SET threads=1; SET memory_limit='768MB'; SET max_temp_directory_size='4GB'; SET preserve_insertion_order=false")
            con.execute("SET TimeZone='Asia/Jakarta'")
            con.from_parquet(base_files).create_view('baseline')
            con.from_parquet(window_files).create_view('window_data')
            schemas = [[(row[0], row[1]) for row in con.execute('DESCRIBE '+view).fetchall()] for view in ('baseline','window_data')]
            if schemas[0] != schemas[1] or len({n.casefold() for n,_ in schemas[0]}) != len(schemas[0]):
                raise ValueError('WINDOW_SCHEMA_MISMATCH')
            types = dict(schemas[0])
            if any(key not in types for key in keys) or date_column not in types:
                raise ValueError('WINDOW_COLUMN_INVALID')
            if not types[date_column].startswith(('DATE','TIMESTAMP')):
                raise ValueError('WINDOW_DATE_TYPE_INVALID')
            for view in ('baseline','window_data'):
                nulls = ' OR '.join(f'{name} IS NULL' for name in [*quoted_keys,day_col])
                if con.execute(f'SELECT 1 FROM {view} WHERE {nulls} LIMIT 1').fetchone():
                    raise ValueError('WINDOW_NULL_KEY_OR_DATE')
                if con.execute(f'SELECT 1 FROM {view} GROUP BY {",".join(quoted_keys)} HAVING count(*)>1 LIMIT 1').fetchone():
                    raise ValueError('WINDOW_DUPLICATE_KEY')
            if con.execute(f'SELECT 1 FROM window_data WHERE CAST({day_col} AS DATE) < ? OR CAST({day_col} AS DATE) >= ? LIMIT 1',[lower,upper]).fetchone():
                raise ValueError('WINDOW_OUT_OF_RANGE')
            window_rows = con.execute('SELECT count(*) FROM window_data').fetchone()[0]
            if not window_rows and not allow_empty:
                raise ValueError('WINDOW_EMPTY_REQUIRES_REVIEW')
            condition=' AND '.join(f'b.{k}=w.{k}' for k in quoted_keys)
            outside=f'(CAST(b.{day_col} AS DATE) < ? OR CAST(b.{day_col} AS DATE) >= ?)'
            if con.execute(f'SELECT 1 FROM baseline b JOIN window_data w ON {condition} WHERE {outside} LIMIT 1',[lower,upper]).fetchone():
                raise ValueError('WINDOW_KEY_MOVED_ACROSS_BOUNDARY')
            inside=f'(CAST(b.{day_col} AS DATE) >= ? AND CAST(b.{day_col} AS DATE) < ?)'
            prior_rows=con.execute(f'SELECT count(*) FROM baseline b WHERE {inside}',[lower,upper]).fetchone()[0]
            missing, last_missing = con.execute(
                f'SELECT count(*), max(CAST(b.{day_col} AS DATE)) FROM baseline b ANTI JOIN window_data w ON {condition} WHERE {inside}',
                [lower,upper],
            ).fetchone()
            # A missing historical key is a proposed removal for the PIC. Never
            # admit removals in the live/grace period where the gate skips review.
            if missing and not allow_removals and (not review_before or last_missing >= _day(review_before)):
                raise ValueError('WINDOW_REMOVALS_REQUIRE_REVIEW')
            sql=f'SELECT * FROM baseline WHERE CAST({day_col} AS DATE) < ? OR CAST({day_col} AS DATE) >= ? UNION ALL SELECT * FROM window_data'
            path=Path(stage)/'part-00000.parquet'
            con.execute('COPY ('+sql+') TO ? (FORMAT PARQUET, COMPRESSION ZSTD)',[lower,upper,str(path)])
            # Exhaust the result before switching to the relation API in DuckDB.
            total=con.execute('SELECT count(*) FROM read_parquet(?)',[str(path)]).fetchall()[0][0]
            review_missing = missing
            if review_baseline is not None:
                # The prior proposal can already contain removals outside this
                # window. Reconcile all missing keys against the safe snapshot.
                con.from_parquet(_snapshot(review_baseline)).create_view('active_data')
                con.from_parquet(str(path)).create_view('merged')
                review_missing, newest = con.execute(
                    f'SELECT count(*), max(CAST(b.{day_col} AS DATE)) FROM active_data b ANTI JOIN merged w ON {condition}'
                ).fetchone()
                if review_missing and (not review_before or newest >= _day(review_before)):
                    raise ValueError('WINDOW_REMOVALS_REQUIRE_REVIEW')
        finally:
            con.close()
        os.mkdir(dest,0o700)
        try:
            os.link(path,dest/'part-00000.parquet')
            with path.open('rb') as file:
                os.fsync(file.fileno())
            (dest/'_SUCCESS').touch(mode=0o600,exist_ok=False)
            directory = os.open(dest, os.O_RDONLY | getattr(os,'O_DIRECTORY',0))
            try: os.fsync(directory)
            finally: os.close(directory)
        except BaseException:
            shutil.rmtree(dest)
            raise
    return {'rows':total,'window_rows':window_rows,'prior_rows':prior_rows,'missing':missing,'review_missing':review_missing,
            'start':start,'end_exclusive':end_exclusive}
