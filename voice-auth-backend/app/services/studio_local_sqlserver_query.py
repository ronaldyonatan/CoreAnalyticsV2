"""Conservative single-database SELECT subset for the local JDBC trial.

Only base tables are admitted by the source check. Queries using three-part
names, table-valued functions, views or user-defined functions are rejected.
This deliberately supports a narrower syntax than general SQL Server.
"""
from contextlib import closing
import re

from app.services.studio_source_query_validation import validate_stored_sqlserver_query

_WORD = re.compile(r'[A-Za-z_][A-Za-z_0-9$]*')
_NUMBER = re.compile(r'\d+(?:\.\d+)?')
_SAFE_FUNCTIONS = frozenset(('COUNT', 'COUNT_BIG', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'ISNULL',
    'NULLIF', 'CAST', 'CONVERT', 'TRY_CAST', 'TRY_CONVERT', 'ROUND', 'ABS', 'CEILING', 'FLOOR',
    'LOWER', 'UPPER', 'LTRIM', 'RTRIM', 'TRIM', 'LEN', 'LEFT', 'RIGHT', 'SUBSTRING', 'REPLACE',
    'CONCAT', 'YEAR', 'MONTH', 'DAY', 'DATEADD', 'DATEDIFF', 'GETDATE', 'EOMONTH'))
_PAREN_KEYWORDS = frozenset(('SELECT', 'TOP', 'IN', 'NOT', 'EXISTS', 'ON', 'AND', 'OR', 'AS',
    'OVER', 'PARTITION', 'BY', 'WHEN', 'THEN', 'ELSE', 'CASE', 'DISTINCT', 'ALL', 'WHERE'))
_CLAUSES = frozenset(('WHERE','JOIN','INNER','LEFT','RIGHT','FULL','CROSS','ON','GROUP','ORDER',
    'HAVING','UNION','EXCEPT','INTERSECT','OFFSET','FETCH'))


def _tokens(query):
    tokens = []
    i = 0
    while i < len(query):
        char = query[i]
        if char.isspace(): i += 1; continue
        if query.startswith('--', i):
            end = query.find('\n', i + 2); i = len(query) if end < 0 else end + 1; continue
        if query.startswith('/*', i):
            i += 2; depth = 1
            while i < len(query) and depth:
                if query.startswith('/*', i): depth += 1; i += 2
                elif query.startswith('*/', i): depth -= 1; i += 2
                else: i += 1
            if depth: raise ValueError('QUERY_LOCAL_UNSUPPORTED')
            continue
        if char in "'[\"":
            closing_char = ']' if char == '[' else char
            start = i; i += 1
            while i < len(query):
                if query[i] == closing_char:
                    if i + 1 < len(query) and query[i + 1] == closing_char: i += 2; continue
                    i += 1; break
                i += 1
            else: raise ValueError('QUERY_LOCAL_UNSUPPORTED')
            raw = query[start:i]
            tokens.append(('literal' if char == "'" else 'identifier', raw)); continue
        match = _WORD.match(query, i)
        if match: tokens.append(('word', match.group())); i = match.end(); continue
        match = _NUMBER.match(query, i)
        if match: tokens.append(('number', match.group())); i = match.end(); continue
        if char not in '.,()=<>!+-*/%&|^~;': raise ValueError('QUERY_LOCAL_UNSUPPORTED')
        tokens.append(('symbol', char)); i += 1
    return tokens


def _identifier(token):
    if token[0] == 'word': return token[1]
    if token[0] != 'identifier': return None
    value = token[1]
    return value[1:-1].replace(']]', ']') if value[0] == '[' else value[1:-1].replace('""', '"')


def local_query_tables(query):
    validate_stored_sqlserver_query(query)
    tokens = _tokens(query)
    tables = []
    for i, token in enumerate(tokens):
        word = token[1].upper() if token[0] == 'word' else ''
        if word in ('APPLY', 'PIVOT', 'UNPIVOT', 'WITH'):
            raise ValueError('QUERY_LOCAL_UNSUPPORTED')
        if (i + 4 < len(tokens) and _identifier(token) and tokens[i+1][1] == '.'
                and _identifier(tokens[i+2]) and tokens[i+3][1] == '.' and _identifier(tokens[i+4])):
            raise ValueError('QUERY_LOCAL_CROSS_DATABASE_UNSUPPORTED')
        if i + 1 < len(tokens) and tokens[i+1][1] == '(' and token[0] in ('word', 'identifier'):
            if token[0] != 'word' or (i > 0 and tokens[i-1][1] == '.') or word not in _SAFE_FUNCTIONS | _PAREN_KEYWORDS:
                raise ValueError('QUERY_LOCAL_FUNCTION_UNSUPPORTED')
        if word not in ('FROM', 'JOIN'): continue
        j = i + 1
        if j >= len(tokens) or not _identifier(tokens[j]): raise ValueError('QUERY_LOCAL_TABLE_REQUIRED')
        first = _identifier(tokens[j]); j += 1
        schema, table = None, first
        if j < len(tokens) and tokens[j][1] == '.':
            if j + 1 >= len(tokens) or not _identifier(tokens[j+1]): raise ValueError('QUERY_LOCAL_TABLE_REQUIRED')
            schema, table = first, _identifier(tokens[j+1]); j += 2
        if j < len(tokens) and tokens[j][1] == '(': raise ValueError('QUERY_LOCAL_TABLE_REQUIRED')
        if j < len(tokens) and tokens[j][0] == 'word' and tokens[j][1].upper() == 'AS': j += 1
        if j < len(tokens) and _identifier(tokens[j]) and tokens[j][1].upper() not in _CLAUSES: j += 1
        if j < len(tokens) and tokens[j][1] == ',': raise ValueError('QUERY_LOCAL_USE_EXPLICIT_JOIN')
        if not table or len(table) > 128 or (schema is not None and (not schema or len(schema) > 128)):
            raise ValueError('QUERY_LOCAL_TABLE_REQUIRED')
        tables.append((schema, table))
    if not tables or len(tables) > 32: raise ValueError('QUERY_LOCAL_TABLE_REQUIRED')
    return tables


def verify_local_base_tables(target, query):
    from app.connectors.sqlserver import open_readonly_connection
    from app.services.studio_native_query_policy import native_production
    tables = local_query_tables(query)
    production = native_production('voice-auth') or native_production('studio-worker')
    if production:
        from app.services.studio_source_query_sqlserver import _IDENTITY_CHECK, validate_guarded_query
        validate_guarded_query(query, target.username)
    quote = lambda value: '[' + value.replace(']', ']]') + ']'
    with closing(open_readonly_connection(target)) as connection, closing(connection.cursor()) as cursor:
        connection.timeout = min(target.timeout, 30)
        if production:
            cursor.execute(_IDENTITY_CHECK)
            row = cursor.fetchone()
            if (not row or len(row) != 9 or not isinstance(row[0], str)
                    or row[0].casefold() != target.username.casefold()
                    or any(permission != 0 for permission in row[1:])):
                raise ValueError('QUERY_EXECUTION_IDENTITY_UNSAFE')
        for schema, table in tables:
            name = (quote(schema) + '.' if schema else '') + quote(table)
            cursor.execute("SELECT o.object_id FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id "
                "WHERE o.object_id=OBJECT_ID(?) AND o.type='U' AND o.is_ms_shipped=0 "
                "AND s.name NOT IN ('sys','INFORMATION_SCHEMA') "
                "AND HAS_PERMS_BY_NAME(QUOTENAME(s.name)+'.'+QUOTENAME(o.name),'OBJECT','SELECT')=1", name)
            if not cursor.fetchone(): raise ValueError('QUERY_LOCAL_BASE_TABLE_REQUIRED')
            if production:
                # An object or column grant can exist without a database-wide grant.
                cursor.execute("""SELECT CASE WHEN EXISTS (
                    SELECT 1 FROM sys.fn_my_permissions(?, 'OBJECT')
                    WHERE permission_name IN ('UPDATE','INSERT','DELETE','ALTER','CONTROL','TAKE OWNERSHIP')
                    ) THEN 1 ELSE 0 END""", name)
                access = cursor.fetchone()
                if not access or access[0] != 0:
                    raise ValueError('QUERY_EXECUTION_IDENTITY_UNSAFE')
    return tables
