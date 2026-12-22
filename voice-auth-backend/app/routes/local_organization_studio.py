"""Synchronous, bounded Data Studio for local SaaS sessions only."""
import csv as csv_text
import io
import json
import os
import re
import secrets
from contextlib import closing
from ipaddress import IPv4Address
from pathlib import Path
from uuid import UUID, uuid4

import pyarrow as pa
import pyarrow.csv as csv
import pyarrow.parquet as pq
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg.errors import InsufficientPrivilege, UniqueViolation
from psycopg.types.json import Jsonb

from app.routes.local_organizations import Problem, field

MAX_ROWS = 100000
MAX_BYTES = 16 * 1024 * 1024
ROOT = Path('/var/lib/coreanalytics/tenant-parquet')


def identifier(body, key):
    try:
        return str(UUID(field(body, key)))
    except ValueError:
        raise Problem() from None


def checked(table):
    names = [x.strip().casefold() for x in table.column_names]
    if not 0 < table.num_rows <= MAX_ROWS or table.nbytes > MAX_BYTES or not 0 < len(names) <= 100:
        raise Problem('SIZE')
    if len(set(names)) != len(names) or any(not x or len(x) > 100 or '\0' in x for x in names):
        raise Problem('COLUMNS')
    if any(name != name.strip() for name in table.column_names):
        raise Problem('COLUMNS')
    return table


def read_csv(body):
    content = body.get('csv')
    if not isinstance(content, str) or not content.strip() or '\0' in content:
        raise Problem('CSV')
    text = content.removeprefix('\ufeff')
    data = text.encode()
    if len(data) > 4 * 1024 * 1024:
        raise Problem('SIZE')
    try:
        # Bound the header before Arrow allocates column builders.
        header = next(csv_text.reader(io.StringIO(text), strict=True), [])
        if not 0 < len(header) <= 100:
            raise Problem('COLUMNS')
        return checked(csv.read_csv(pa.BufferReader(data),
            read_options=csv.ReadOptions(use_threads=False, block_size=len(data)+1),
            parse_options=csv.ParseOptions(newlines_in_values=True)))
    except (pa.ArrowException, csv_text.Error):
        raise Problem('CSV') from None


def sql_sources(org):
    # Opt in separately for each organization. No inherited native connections.
    # JSON: {"<org UUID>":[{"kind":"sqlserver","ip":"...","database":"..."}]}
    entries = json.loads(os.getenv('CORE_LOCAL_ORG_SQL') or '{}').get(str(org), [])
    return [dict(kind=e['kind'], ip=str(IPv4Address(e['ip'])), database=e['database'])
            for e in entries if e['kind'] in ('postgresql', 'sqlserver')
            and re.fullmatch(r'[a-zA-Z0-9_ -]{1,63}', e['database'])]


def query(org, config, credential, source=None):
    from app.routes.c1_studio_native_connections_api import _source_policy, _target, _test, _vault_key
    if config not in sql_sources(org):
        raise Problem('FORBIDDEN', 403)
    postgresql = config['kind'] == 'postgresql'
    try:
        raw = bytes.fromhex(credential)
        credentials = json.loads(AESGCM(_vault_key()).decrypt(raw[:12], raw[12:], aad(org, config)))
        target = dict(connector_type=config['kind'], server_host=config['ip'],
                      database_name=config['database'], server_port=5432 if postgresql else 1433,
                      encrypt_transport=True, trust_server_certificate=False,
                      connection_timeout_seconds=10, **credentials)
        with _source_policy():
            if source is None:
                if not _test(target):
                    raise Problem('SOURCE')
                return
            if postgresql:
                from app.connectors.postgresql_adapter import _connect as connect
            else:
                from app.connectors.sqlserver import open_readonly_connection as connect
            schema, table = source['schema'], source['table']
            if not all(re.fullmatch(r'[a-zA-Z_][a-zA-Z_0-9]{0,62}', x) for x in (schema, table)):
                raise Problem('TABLE')
            statement = (f'SELECT * FROM "{schema}"."{table}" LIMIT {MAX_ROWS+1}' if postgresql
                         else f'SELECT TOP ({MAX_ROWS+1}) * FROM [{schema}].[{table}]')
            with closing(connect(_target(target))) as db, closing(db.cursor()) as cursor:
                if not postgresql:
                    db.timeout = 10
                cursor.execute(statement)
                names = [c[0] for c in cursor.description]
                if not 0 < len(names) <= 100:
                    raise Problem('SIZE')
                data = [[] for _ in names]
                used = 0
                for row in cursor:
                    if len(data[0]) >= MAX_ROWS:
                        raise Problem('SIZE')
                    for col, val in zip(data, row):
                        used += len(str(val).encode())
                        if used > MAX_BYTES:
                            raise Problem('SIZE')
                        col.append(str(val) if isinstance(val, UUID) else val)
                return checked(pa.Table.from_arrays([pa.array(col) for col in data], names=names))
    except Problem:
        raise
    except Exception:
        raise Problem('SOURCE') from None


def aad(org, config):
    return org.bytes + json.dumps(config, sort_keys=True).encode()


def connection(org, body):
    kind = field(body, 'connector')
    if kind == 'csv':
        return {'kind': kind}, None
    from app.routes.c1_studio_native_connections_api import _vault_key
    config = dict(kind=kind, ip=field(body, 'ip'), database=field(body, 'database'))
    if config not in sql_sources(org):
        raise Problem('FORBIDDEN', 403)
    field(body, 'password', 256)
    secret = json.dumps(dict(login_username=field(body, 'username'), password=body['password'])).encode()
    nonce = secrets.token_bytes(12)
    credential = (nonce + AESGCM(_vault_key()).encrypt(nonce, secret, aad(org, config))).hex()
    query(org, config, credential)
    return config, credential


def transform(table, spec):
    group, method = spec['group'], spec['method']
    if group not in table.column_names:
        raise Problem('COLUMNS')
    grouped = table.group_by(group, use_threads=False)
    if method == 'count':
        result = grouped.aggregate([([], 'count_all')])
    elif method == 'sum':
        metric = spec['metric']
        if metric == group or metric not in table.column_names:
            raise Problem('COLUMNS')
        dtype = table.schema.field(metric).type
        if pa.types.is_integer(dtype):
            # Avoid wrapping an int64 sum.
            table = table.set_column(table.column_names.index(metric), metric, table[metric].cast(pa.decimal128(24, 0)))
        elif not (pa.types.is_floating(dtype) or pa.types.is_decimal(dtype)):
            raise Problem('METRIC')
        result = table.group_by(group, use_threads=False).aggregate([(metric, 'sum')])
    else:
        raise Problem()
    return checked(result)


def read_parquet(folder, snapshot, preview=False):
    path = folder / (UUID(snapshot).hex + '.parquet')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        file = pq.ParquetFile(stream)
        if preview:
            batch = next(file.iter_batches(batch_size=20, use_threads=False))
            return [[None if v is None else str(v)[:300] for v in row]
                    for row in zip(*(c.to_pylist() for c in batch.columns))]
        return file.read(use_threads=False)


def studio(db, key, org, body):
    if not org or os.getenv('CORE_LOCAL_TENANT_PARQUET') != str(ROOT):
        raise Problem('FORBIDDEN', 403)
    slug = field(body, 'slug', 40)
    op = field(body, 'op')

    def catalog(operation, **args):
        try:
            return db.execute('SELECT ca_saas.local_studio(%s,%s,%s,%s)',
                              (key, slug, operation, Jsonb(args))).fetchone()[0]
        except InsufficientPrivilege:
            raise Problem('FORBIDDEN', 403) from None
        except UniqueViolation:
            raise Problem('NAME', 409) from None

    def get(kind, uid):
        asset = catalog('get', kind=kind, id=uid)
        if not asset:
            raise Problem('NOT_FOUND', 404)
        return asset

    from app.routes.local_studio_tools import tools, tool_request
    extra = tools(db, key, slug, 'list')
    state = catalog('list') if set(extra['routes']).intersection({'Datasets','Connections','ETL & Pipelines'}) else dict(assets=[],allowed=[])
    folder = ROOT / org.hex
    if folder.is_symlink():
        raise Problem('STORAGE', 503)
    if op in ('save','toggle','remove','execute','review','spark','chart'):
        return tool_request(db,key,slug,op,body,state,extra,folder)
    if op == 'list':
        state.update(extra)
    if op == 'list':
        if 'connection' in state['allowed']:
            state['sources'] = sql_sources(org)
        return state
    kind = field(body, 'kind')
    if kind not in state['allowed']:
        raise Problem('FORBIDDEN', 403)
    if op in ('preview','analyze') and kind in ('dataset','pipeline'):
        history = catalog('history', kind=kind, id=identifier(body, 'id'))
        version = identifier(body, 'snapshot') if 'snapshot' in body else None
        item = next((s for s in history or [] if not version or s['id'] == version), None)
        if not item:
            raise Problem('NOT_FOUND', 404)
        if op == 'analyze' and 'saved' in body:
            from app.routes.local_organization_analysis import saved_analysis
            return saved_analysis(db, key, slug, identifier(body, 'id'), item, body['saved'])
        if op == 'analyze':
            from app.routes.local_organization_analysis import analyze_snapshot
            return analyze_snapshot(folder, item, body)
        return dict(history=history, snapshot=item, rows=read_parquet(folder, item['id'], True))
    if op == 'create':
        args = dict(kind=kind, name=field(body, 'name'), revision=0)
        if kind == 'connection':
            config, credential = connection(org, body)
            return catalog('publish', **args, config=config, credential=credential)
        args['parent'] = identifier(body, 'parent')
        if kind == 'pipeline':
            config = dict(group=field(body, 'group', 100), method=field(body, 'method'))
            if config['method'] == 'sum':
                config['metric'] = field(body, 'metric', 100)
        else:
            config = {}
        args['config'] = config
    elif op == 'run' and kind in ('dataset', 'pipeline'):
        asset = get(kind, identifier(body, 'id'))
        config = asset['config']
        if config.get('engine') == 'spark':
            raise Problem('INVALID')
        revision = body.get('revision')
        if type(revision) is not int or not 1 <= revision < 2**31:
            raise Problem()
        args = dict(kind=kind, id=asset['id'], parent=asset['parent'], revision=revision)
    else:
        raise Problem()
    if kind == 'dataset':
        parent = get('connection', args['parent'])
        if parent['config']['kind'] == 'csv':
            table = read_csv(body)
        else:
            if op == 'create':
                config.update(schema=field(body, 'schema'), table=field(body, 'table'))
            table = query(org, parent['config'], parent['credential'], config)
        if op == 'run':
            latest = next(a['latest'] for a in state['assets'] if a['id'] == asset['id'])
            if [(f.name,str(f.type)) for f in table.schema] != [(f['name'],f['type']) for f in latest['fields']]:
                raise Problem('COLUMNS')
    else:
        get('dataset', args['parent'])
        latest = next(a['latest'] for a in state['assets'] if a['id'] == args['parent'])
        args['source'] = latest['id']
        table = transform(read_parquet(folder, latest['id']), config)
    version = uuid4()
    fields = [dict(name=f.name, type=str(f.type)) for f in table.schema]
    folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / (version.hex + '.parquet')
    temporary = folder / (version.hex + '.tmp')
    # Only the DB transaction makes a version visible. A failed/stale run cannot
    # replace an existing file. Preserve final files if commit status is uncertain.
    try:
        with temporary.open('xb') as stream:
            pq.write_table(table, stream, compression='snappy')
            stream.flush()
            os.fsync(stream.fileno())
        result = catalog('publish', **args, snapshot=str(version), rows=table.num_rows,
                         bytes=temporary.stat().st_size, fields=fields)
        if not result:
            raise Problem('STALE', 409)
        os.link(temporary, path)
        return result
    finally:
        temporary.unlink(missing_ok=True)
