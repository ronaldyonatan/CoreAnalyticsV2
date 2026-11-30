"""Compile the supported saved SELECT subset to a bounded table read."""
from contextlib import closing
import re

MAX_BOUNDED_ROWS = 10000
_BARE_IDENTIFIER = r'[A-Za-z_][A-Za-z0-9_]*'
_PG_IDENTIFIER = rf'(?:{_BARE_IDENTIFIER}|"{_BARE_IDENTIFIER}")'
_MS_IDENTIFIER = rf'(?:{_BARE_IDENTIFIER}|\[{_BARE_IDENTIFIER}\])'
_POSTGRES = re.compile(
    rf'SELECT\s+\*\s+FROM\s+(?:(?P<schema>{_PG_IDENTIFIER})\s*\.\s*)?'
    rf'(?P<table>{_PG_IDENTIFIER})\s+LIMIT\s+(?P<limit>[0-9]{{1,5}})\s*;?',
    re.IGNORECASE | re.ASCII,
)
_SQLSERVER = re.compile(
    rf'SELECT\s+TOP\s*(?:\(\s*(?P<parenthesized>[0-9]{{1,5}})\s*\)|(?P<limit>[0-9]{{1,5}}))'
    rf'\s+\*\s+FROM\s+(?:(?P<catalog>{_MS_IDENTIFIER})\s*\.\s*)?'
    rf'(?P<schema>{_MS_IDENTIFIER})\s*\.\s*(?P<table>{_MS_IDENTIFIER})\s*;?',
    re.IGNORECASE | re.ASCII,
)


def _identifier(value, dialect):
    if value is None:
        return None
    if value[0] in '"[':
        value = value[1:-1]
    elif dialect == 'postgresql':
        value = value.lower()
    if len(value) > (63 if dialect == 'postgresql' else 128):
        raise ValueError('BOUNDED_QUERY_IDENTIFIER_INVALID')
    return value


def parse_bounded_query(query, dialect):
    """Accept only SELECT * from one named table with an explicit TOP or LIMIT."""
    pattern = {'postgresql':_POSTGRES, 'sqlserver':_SQLSERVER}.get(dialect)
    if pattern is None or not isinstance(query,str) or len(query)>32000:
        raise ValueError('BOUNDED_QUERY_UNSUPPORTED')
    match = pattern.fullmatch(query.strip())
    if match is None:
        raise ValueError('BOUNDED_QUERY_UNSUPPORTED')
    fields = match.groupdict()
    limit = int(fields['limit'] or fields.get('parenthesized'))
    if not 1 <= limit <= MAX_BOUNDED_ROWS:
        raise ValueError('BOUNDED_QUERY_LIMIT_INVALID')
    return {'dialect':dialect,'catalog':_identifier(fields.get('catalog'),dialect),
            'schema':_identifier(fields['schema'],dialect),'table':_identifier(fields['table'],dialect),'row_limit':limit}


def resolve_bounded_relation(target, plan, dialect):
    """Resolve the catalog and base table through the approved source connector."""
    if (not isinstance(plan,dict) or set(plan)!={'dialect','catalog','schema','table','row_limit'}
            or plan['dialect']!=dialect or type(plan['row_limit']) is not int
            or not 1 <= plan['row_limit'] <= MAX_BOUNDED_ROWS):
        raise ValueError('BOUNDED_QUERY_PLAN_INVALID')
    for field in ('catalog','schema','table'):
        name = plan[field]
        if name is None and field!='table':
            continue
        if (not isinstance(name,str) or not re.fullmatch(_BARE_IDENTIFIER,name)
                or len(name) > (63 if dialect=='postgresql' else 128)):
            raise ValueError('BOUNDED_QUERY_PLAN_INVALID')

    if dialect == 'postgresql':
        from app.connectors.postgresql_adapter import _connect, _OBJECTS
        if plan['catalog'] is not None:
            raise ValueError('BOUNDED_QUERY_CATALOG_MISMATCH')
        with closing(_connect(target)) as conn, conn.cursor() as cursor:
            # to_regclass implements the configured login's search path for
            # unqualified names. The parameter contains identifiers only.
            relation = '"'+plan['table']+'"'
            if plan['schema'] is not None:
                relation = '"'+plan['schema']+'".'+relation
            cursor.execute(f"""SELECT n.nspname,c.relname {_OBJECTS}
                AND c.relkind IN ('r','p') AND c.oid=pg_catalog.to_regclass(%s)""",(relation,))
            row = cursor.fetchone()
    elif dialect == 'sqlserver':
        from app.connectors.sqlserver import open_readonly_connection, _USER_OBJECTS
        if plan['schema'] is None:
            raise ValueError('BOUNDED_QUERY_PLAN_INVALID')
        with closing(open_readonly_connection(target)) as conn:
            conn.timeout = min(target.timeout,30)
            with closing(conn.cursor()) as cursor:
                # Resolve database identity on the server so case-sensitive
                # names are never silently mapped to another catalog.
                if plan['catalog'] is not None:
                    cursor.execute('SELECT DB_ID(?), DB_ID()',plan['catalog'])
                    catalog = cursor.fetchone()
                    if not catalog or catalog[0] is None or catalog[0]!=catalog[1]:
                        raise ValueError('BOUNDED_QUERY_CATALOG_MISMATCH')
                cursor.execute(f"""SELECT s.name,o.name {_USER_OBJECTS}
                    AND o.type='U' AND s.name=? AND o.name=?""",plan['schema'],plan['table'])
                row = cursor.fetchone()
    else:
        raise ValueError('BOUNDED_QUERY_PLAN_INVALID')
    if not row:
        raise ValueError('BOUNDED_QUERY_BASE_TABLE_REQUIRED')
    return {'source_schema':row[0],'source_name':row[1]}
