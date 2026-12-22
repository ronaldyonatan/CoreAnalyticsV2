"""Private local Parquet reader. Cache positions only, never duplicate records."""
from concurrent.futures import ThreadPoolExecutor
import hmac
import logging
import os
from pathlib import Path
import re
from struct import Struct
from tempfile import TemporaryDirectory, TemporaryFile
from threading import Lock
import time
from uuid import UUID

import duckdb
from flask import Flask, jsonify, request
import pyarrow.parquet as pq

from historical_artifact_lock import artifact_lock
from historical_diff import _identifier, _equal
from parquet_reader import build_output_index, display_value, validate_request

ROWS = 5
FIELDS = 40
GROUP = Struct('<QQ')
POSITION = Struct('<Q')


class Positions:
    """Two anonymous files allow jumping straight to a group and its rows."""
    def __init__(self):
        self.groups = TemporaryFile()
        self.rows = TemporaryFile()
        self.count = 0

    def close(self):
        self.groups.close()
        self.rows.close()

    def add(self, cursor):
        prior = None
        while batch := cursor.fetchmany(16384):
            for size, first, position in batch:
                if first != prior:
                    self.groups.write(GROUP.pack(self.rows.tell(), size))
                    self.count += 1
                    prior = first
                self.rows.write(POSITION.pack(position))
        self.groups.flush()
        self.rows.flush()

    def page(self, group, page):
        if group < 1 or group > self.count or page < 1:
            raise ValueError('INVALID_GROUP')
        start, size = GROUP.unpack(os.pread(self.groups.fileno(), GROUP.size, (group-1)*GROUP.size))
        skip = (page-1)*ROWS
        if skip >= size:
            raise ValueError('INVALID_PAGE')
        # Keep the first record as a reference on later pages too.
        positions = [POSITION.unpack(os.pread(self.rows.fileno(), POSITION.size, start))[0]] if skip else []
        block = os.pread(self.rows.fileno(), min(ROWS,size-skip)*POSITION.size, start+skip*POSITION.size)
        positions.extend(pos for pos, in POSITION.iter_unpack(block))
        return size, positions


def build_positions(groups, names, keys):
    if len({n.casefold() for n in names})!=len(names) or any(k not in names for k in keys):
        raise ValueError('INVALID_SCHEMA')
    files = sorted({str(g[0]) for g in groups})
    columns = keys or names
    aliases = [f'k{i}' for i in range(len(columns))]
    projection = ','.join(f'{_identifier(k)} AS {a}' for k,a in zip(columns,aliases))
    condition = ' AND '.join(a+' IS NOT NULL' for a in aliases) if keys else 'TRUE'
    with TemporaryDirectory(prefix='ca-duplicates-') as temp, duckdb.connect(':memory:') as db:
        db.execute('SET temp_directory=?',[temp])
        db.execute("""SET threads=1; SET preserve_insertion_order=true; SET memory_limit='512MB';
                      SET max_temp_directory_size='3GB'; SET enable_progress_bar=false;
                      SET TimeZone='Asia/Jakarta'""")
        # Number rows before filtering NULL keys, in preview order across sorted parts.
        db.from_parquet(files).create_view('snapshot')
        cursor = db.execute(f"""
            WITH numbered AS (SELECT row_number() OVER () AS pos, {projection} FROM snapshot),
            ranked AS (SELECT pos, min(pos) OVER w AS first_pos, count(*) OVER w AS copies
                       FROM numbered WHERE {condition} WINDOW w AS (PARTITION BY {','.join(aliases)}))
            SELECT copies, first_pos, pos FROM ranked WHERE copies>1 ORDER BY copies DESC, first_pos, pos
        """)
        result = Positions()
        try:
            result.add(cursor)
            return result
        except Exception:
            result.close()
            raise


def read_rows(groups, positions, columns):
    # Project only visible fields and stream the relevant row groups in batches.
    result = []
    for path, group, start, stop in groups:
        if len(result)==len(positions):
            break
        if positions[len(result)] > stop:
            continue
        with pq.ParquetFile(path,coerce_int96_timestamp_unit='us') as parquet:
            for batch in parquet.iter_batches(row_groups=[group],columns=columns,batch_size=4096,use_threads=False):
                end = start+batch.num_rows
                while len(result)<len(positions) and positions[len(result)]<=end:
                    index = positions[len(result)]-start-1
                    if index < 0:
                        raise ValueError('INVALID_POSITION')
                    row = batch.slice(index,1).to_pylist()[0]
                    result.append([row[name] for name in columns])
                if len(result)==len(positions) or positions[len(result)]>stop:
                    break
                start=end
    if len(result)!=len(positions):
        raise ValueError('INVALID_POSITION')
    return result


def compare_page(index, groups, names, keys, group, page, field_page):
    size, positions = index.page(group,page)
    other = [name for name in names if name not in keys]
    start = (field_page-1)*FIELDS
    if field_page<1 or start>=max(1,len(other)):
        raise ValueError('INVALID_COLUMNS')
    columns = keys+other[start:start+FIELDS]
    rows = read_rows(groups, positions, columns)
    cells = [[display_value(value) for value in row] for row in rows]
    differences = [any(not _equal(row[i],rows[0][i]) for row in rows[1:]) for i in range(len(columns))]
    if any(differences[:len(keys)]) or (not keys and any(differences)):
        raise ValueError('GROUP_MISMATCH')
    return dict(group=group, groups=index.count, size=size, page=page, pages=(size+ROWS-1)//ROWS,
                field_page=field_page,field_pages=max(1,(len(other)+FIELDS-1)//FIELDS),
                columns=columns, positions=positions, different=differences,
                rows=[[value for value,_ in row] for row in cells],
                truncated=any(cut for row in cells for _,cut in row))


class Cache:
    def __init__(self):
        self.lock = Lock()
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.entries = {}

    def get(self, identity, build):
        with self.lock:
            now = time.monotonic()
            for key,(future,last) in list(self.entries.items()):
                if future.done() and now-last>600:
                    # Dropping the last reference releases both temporary files.
                    del self.entries[key]
            if identity not in self.entries:
                if any(not f.done() for f,_ in self.entries.values()):
                    return None
                if len(self.entries)>=2:
                    del self.entries[min(self.entries,key=lambda k:self.entries[k][1])]
                self.entries[identity] = (self.pool.submit(build),now)
            future,_ = self.entries[identity]
            self.entries[identity] = (future,now)
            if not future.done():
                return None
            try:
                return future.result()
            except Exception:
                del self.entries[identity]
                raise


def create_app(root, audits, token):
    if not re.fullmatch(r'[A-Za-z0-9]{32,256}',token):
        raise RuntimeError('READER_DISABLED')
    app = Flask(__name__)
    app.config['MAX_CONTENT_LENGTH'] = 65536

    @app.after_request
    def no_store(response):
        response.headers['Cache-Control']='no-store'
        return response

    register_duplicates(app, root, audits, token)
    return app


def register_duplicates(app, root, audits, token, storage=None):
    cache = Cache()

    @app.post('/internal/duplicates')
    def duplicates():
        if not hmac.compare_digest(request.headers.get('X-Studio-Reader-Token','').encode(),token.encode()):
            return jsonify(success=False),403
        try:
            data = request.get_json(silent=True)
            run,node,_ = validate_request(dict(run_id=data['run_id'],node_id=data['node_id'],page=1))
            version = str(UUID(data['version']))
            keys = data['keys']
            if not isinstance(keys,list) or len(keys)>8 or len(set(keys))!=len(keys):
                raise ValueError('INVALID_KEYS')
            if any(type(data[k]) is not int or not 1<=data[k]<=2**53 for k in ('group','page','field_page','groups')):
                raise ValueError('INVALID_PAGE')
            from server import artifact_root
            with artifact_lock(audits,version), artifact_root(root,storage,run,node) as work:
                schema,groups,count = build_output_index(str(work),run,node)
                names = [f['name'] for f in schema['fields']]
                if count!=data['row_count'] or not all(k in names for k in keys):
                    raise ValueError('VERSION_CHANGED')
                def build():
                    with artifact_lock(audits,version):
                        return build_positions(groups,names,keys)
                identity = (run,node,version,tuple(keys))
                # OSS parts exist only for this request. Do not defer reads past cleanup.
                if storage is not None:
                    index = build_positions(groups,names,keys)
                    try:
                        if index.count!=data['groups']:
                            raise ValueError('VERSION_CHANGED')
                        result = compare_page(index,groups,names,keys,data['group'],data['page'],data['field_page'])
                        return jsonify(success=True,data=result)
                    finally:
                        index.close()
                index = cache.get(identity,build)
                if index is None:
                    return jsonify(success=True,pending=True),202
                if index.count!=data['groups']:
                    raise ValueError('VERSION_CHANGED')
                result = compare_page(index,groups,names,keys,data['group'],data['page'],data['field_page'])
                return jsonify(success=True,data=result)
        except (TypeError,KeyError,ValueError):
            return jsonify(success=False),409
        except Exception as exc:
            logging.error('Duplicate detail unavailable (%s)',type(exc).__name__)
            return jsonify(success=False),503


def local_app():
    if os.getenv('STUDIO_DATASET_HEALTH')!='YES_LOCAL_ONLY' or os.getenv('STUDIO_PARQUET_STORAGE')!='local':
        raise RuntimeError('LOCAL_ONLY')
    return create_app('/var/lib/coreanalytics/parquet','/var/lib/coreanalytics/audit',
                      Path('/run/secrets/parquet_reader_secret').read_text().strip())
