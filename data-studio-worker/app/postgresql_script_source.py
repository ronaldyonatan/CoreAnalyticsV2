"""Opt-in DEV PostgreSQL script staging on one policy-validated connection."""
import datetime
import decimal
import ipaddress
import json
import os
import uuid
from contextlib import closing

from app.batch_graph import BatchError
from app.operation_common import fields, text
from app.sql_script_staging import stage_sql_script

_TYPES = {16: bool, 20: int, 21: int, 23: int, 700: float, 701: float,
          1700: decimal.Decimal, 25: str, 1042: str, 1043: str,
          114: str, 3802: str, 17: bytes, 1082: datetime.date, 1083: datetime.time,
          1114: datetime.datetime, 1184: datetime.datetime, 2950: uuid.UUID}


class _JsonText(str):
    """Distinguish a JSON literal (including JSON null) from SQL NULL."""


class _CursorAdapter:
    def __init__(self, cursor, connection):
        self.cursor = cursor
        self.connection = connection
        self.types = {}
        self.json_indexes = set()
    def _base_type(self, oid):
        if oid in self.types: return self.types[oid]
        current, seen = oid, set()
        with closing(self.connection.cursor()) as catalog:
            while current not in _TYPES and current not in seen and len(seen) < 8:
                seen.add(current)
                catalog.execute('SELECT typtype, typbasetype FROM pg_catalog.pg_type WHERE oid=%s', (current,))
                row = catalog.fetchone()
                if not row or row[0] != 'd' or not row[1]: break
                current = row[1]
        self.types[oid] = current
        return current
    @property
    def description(self):
        if self.cursor.description is None: return None
        result = []
        self.json_indexes = set()
        for index, column in enumerate(self.cursor.description):
            oid = column.type_code if column.type_code in _TYPES else self._base_type(column.type_code)
            kind = _TYPES.get(oid)
            if kind is None: raise ValueError('QUERY_RESULT_TYPE_UNSUPPORTED')
            if oid in (114, 3802): self.json_indexes.add(index)
            result.append((column.name, kind, None, None, column.precision, column.scale, None))
        return result
    def execute(self, script): self.cursor.execute(script)
    def fetchmany(self, size):
        rows = self.cursor.fetchmany(size)
        if not self.json_indexes: return rows
        return [tuple((str(value) if isinstance(value, _JsonText) else json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')))
                      if index in self.json_indexes and value is not None else value
                      for index, value in enumerate(row)) for row in rows]
    def nextset(self): return self.cursor.nextset()


def stage_source(item, folder, *, connect=None):
    fields(item, 'id kind address hostname port database username password encrypt timeout connection_id script')
    if os.getenv('STUDIO_SQL_SCRIPT_DATASET_DEV_ENABLED', '').strip().lower() != 'true' or os.getenv('STUDIO_POSTGRESQL_SCRIPT_DATASET_DEV_ENABLED', '').strip().lower() != 'true':
        raise BatchError('QUERY_SOURCE_DISABLED')
    try:
        requested = str(uuid.UUID(str(item['connection_id'])))
        allowed = requested if os.getenv('STUDIO_SQL_SCRIPT_ALL_CONNECTIONS_ENABLED', '').strip().lower() == 'true' else str(uuid.UUID(os.environ.get('STUDIO_POSTGRESQL_SCRIPT_DEV_CONNECTION_ID', '')))
        ip = ipaddress.ip_address(item['address'])
    except (ValueError, TypeError, AttributeError):
        raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID') from None
    if requested != allowed or item['kind'] != 'postgresql_script': raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID')
    if (ip.version == 6 and ip.ipv4_mapped) or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved or ip in ipaddress.ip_network('100.64.0.0/10') or ip in ipaddress.ip_network('198.18.0.0/15') or ip == ipaddress.ip_address('168.63.129.16'):
        raise BatchError('INVALID_POSTGRESQL_SOURCE')
    if ip.is_private and os.getenv('STUDIO_SQL_ALLOW_PRIVATE', 'false').lower() != 'true': raise BatchError('INVALID_POSTGRESQL_SOURCE')
    try:
        networks = [ipaddress.ip_network(n.strip(), strict=True) for n in os.getenv('STUDIO_SQL_ALLOWED_NETWORKS', '').split(',') if n.strip()]
        ports = os.getenv('STUDIO_POSTGRESQL_ALLOWED_PORTS', '5432').strip()
        allowed_ports = set() if ports == '*' else {int(p.strip()) for p in ports.split(',')}
        timeout = int(os.getenv('STUDIO_SQL_SCRIPT_QUERY_TIMEOUT', '300'))
        max_rows = int(os.getenv('STUDIO_SQL_SCRIPT_MAX_ROWS', '10000000'))
    except ValueError:
        raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID') from None
    if networks and not any(ip in n for n in networks if n.version == ip.version): raise BatchError('INVALID_POSTGRESQL_SOURCE')
    if (type(item['port']) is not int or not 1 <= item['port'] <= 65535 or (ports != '*' and item['port'] not in allowed_ports)
            or type(item['timeout']) is not int or not 1 <= item['timeout'] <= 60 or type(item['encrypt']) is not bool
            or not 1 <= timeout <= 3600 or not 1 <= max_rows <= 100000000): raise BatchError('QUERY_SOURCE_CONFIGURATION_INVALID')
    for key in ('hostname', 'database', 'username', 'password'):
        text(item[key], 1024 if key == 'password' else 255, True)
    script = text(item['script'], 32000, True)
    if '\x00' in script: raise BatchError('INVALID_POSTGRESQL_SOURCE')
    default_connect = connect is None
    if default_connect:
        import psycopg
        connect = psycopg.connect
    kwargs = dict(host=item['hostname'], hostaddr=str(ip), port=item['port'], dbname=item['database'],
                  user=item['username'], password=item['password'], connect_timeout=item['timeout'],
                  sslmode='verify-full' if item['encrypt'] else 'disable',
                  options=f'-c default_transaction_read_only=on -c statement_timeout={timeout * 1000}')
    if item['encrypt']: kwargs['sslrootcert'] = 'system'
    with closing(connect(**kwargs)) as connection:
        if default_connect:
            from psycopg.types.json import set_json_loads
            set_json_loads(lambda value: _JsonText(bytes(value).decode('utf-8') if isinstance(value, (bytes, bytearray, memoryview)) else value), connection)
        with closing(connection.cursor()) as cursor:
            return stage_sql_script(_CursorAdapter(cursor, connection), script, folder, max_rows=max_rows)
