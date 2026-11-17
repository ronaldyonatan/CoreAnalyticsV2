"""Read-only, bounded Typesense collections as logical tabular dataset sources.

The existing dataset metadata contract uses schema=typesense/type=BASE TABLE.
All filtering (including trusted row access) precedes pagination. Export avoids
requiring facet indexes or Typesense's case-insensitive text match semantics.
No partial results are returned when the bounded snapshot cannot be read.
"""
import json
import math
from urllib.parse import quote
from app.integration_runtime.typesense import TypesenseError, name

MAX_DOCUMENTS = 10000
MAX_BYTES = 4 * 1024 * 1024
SCALAR_TYPES = {'string', 'int32', 'int64', 'float', 'bool'}


def _client(target):
    from app.connectors.typesense_adapter import client
    return client(target)


def browse(target, query='', offset=0, limit=50):
    if (not isinstance(query, str) or len(query) > 128 or type(offset) is not int
            or not 0 <= offset <= 100000 or type(limit) is not int or not 1 <= limit <= 100):
        raise ValueError('DATASET_SEARCH_INVALID')
    collections = _client(target).collections()
    if not isinstance(collections, list):
        raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
    names = []
    for item in collections:
        if not isinstance(item, dict):
            raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
        value = name(item.get('name'))
        if query.casefold() in value.casefold():
            names.append(value)
    names.sort()
    return {'items': [{'schema': 'typesense', 'name': value, 'type': 'BASE TABLE'}
                      for value in names[offset:offset+limit]],
            'has_more': len(names) > offset+limit, 'offset': offset}


def _metadata(client, source):
    if (not isinstance(source, dict) or source.get('schema') != 'typesense'
            or source.get('type') != 'BASE TABLE'):
        raise ValueError('DATASET_SOURCE_INVALID')
    collection = name(source.get('name'))
    schema = client.schema(collection)
    if not isinstance(schema, dict) or not isinstance(schema.get('fields'), list):
        raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
    fields = schema['fields']
    if len(fields) > 512:
        raise ValueError('DATASET_TOO_MANY_COLUMNS')
    columns = [{'name': 'id', 'type': 'string'}]
    seen = {'id'}
    for field in fields:
        if (not isinstance(field, dict) or not isinstance(field.get('name'), str)
                or not isinstance(field.get('type'), str)):
            raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
        if field['name'] == 'id':
            continue
        if field['name'] in seen:
            raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
        seen.add(field['name'])
        # Dynamic schema wildcards are not actual document columns.
        if field['name'] == '.*' or '*' in field['name']:
            continue
        columns.append({'name': field['name'], 'type': field['type']})
    supported = [field for field in columns if field['type'] in SCALAR_TYPES][:30]
    return collection, columns, supported


def object_exists(target, source):
    _metadata(_client(target), source)
    return True


def _text(value, typ):
    if value is None:
        return None
    valid = (isinstance(value, str) if typ == 'string' else
             type(value) is bool if typ == 'bool' else
             type(value) is int if typ in ('int32', 'int64') else
             type(value) in (int, float) and math.isfinite(value))
    if not valid:
        raise TypesenseError('TYPESENSE_DOCUMENT_TYPE_INVALID')
    return ('true' if value else 'false') if typ == 'bool' else str(value)


def _snapshot(target, source, filters, row_access):
    client = _client(target)
    collection, columns, supported = _metadata(client, source)
    by_name = {field['name']: field['type'] for field in supported}
    if not isinstance(filters, dict) or len(filters) > 30 or not set(filters).issubset(by_name):
        raise ValueError('DATASET_FILTER_INVALID')
    for spec in filters.values():
        if (not isinstance(spec, dict) or set(spec) != {'mode', 'values'}
                or spec['mode'] not in ('include', 'exclude') or not isinstance(spec['values'], list)
                or not 1 <= len(spec['values']) <= 50
                or any(value is not None and (not isinstance(value, str) or len(value) > 256)
                       for value in spec['values'])):
            raise ValueError('DATASET_FILTER_INVALID')
    policy = None
    if row_access is not None:
        from app.services.studio_row_access_policy import reader_policy, RowAccessPolicyError
        policy = reader_policy(row_access, list(by_name))
        if policy is not None and by_name[policy['column']] != 'string':
            raise RowAccessPolicyError('ROW_ACCESS_COLUMN_TYPE_UNSUPPORTED')
    status, raw = client.request('GET', '/collections/'+quote(collection, safe='')+'/documents/export')
    if status in (401, 403):
        raise TypesenseError('TYPESENSE_READ_ACCESS_DENIED')
    if status != 200:
        raise TypesenseError('TYPESENSE_REQUEST_FAILED')
    if not isinstance(raw, bytes) or len(raw) > MAX_BYTES:
        raise TypesenseError('TYPESENSE_RESPONSE_LIMIT')
    rows, ids = [], set()
    try:
        lines = raw.decode('utf-8').splitlines()
        for count, line in enumerate(lines, 1):
            if count > MAX_DOCUMENTS:
                raise TypesenseError('TYPESENSE_DATASET_DOCUMENT_LIMIT')
            document = json.loads(line)
            if not isinstance(document, dict) or not isinstance(document.get('id'), str) or document['id'] in ids:
                raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
            ids.add(document['id'])
            values = {field['name']: _text(document.get(field['name']), field['type']) for field in supported}
            # Exact, untruncated comparison preserves case and trailing spaces.
            if policy is not None and values[policy['column']] not in policy['values']:
                continue
            if any((values[column][:256] if values[column] is not None else None) in spec['values']
                   if spec['mode'] == 'exclude' else
                   (values[column][:256] if values[column] is not None else None) not in spec['values']
                   for column, spec in filters.items()):
                continue
            rows.append(values)
    except (ValueError, UnicodeError) as exc:
        if isinstance(exc, TypesenseError):
            raise
        raise TypesenseError('TYPESENSE_RESPONSE_INVALID') from None
    rows.sort(key=lambda row: row['id'])
    return columns, supported, rows


def preview(target, source, page=1, filters=None, sort=None, *, row_access=None):
    if type(page) is not int or not 1 <= page <= 42949672:
        raise ValueError('DATASET_PAGE_INVALID')
    columns, supported, rows = _snapshot(target, source, {} if filters is None else filters, row_access)
    if sort is not None:
        types = {field['name']: field['type'] for field in supported}
        if (not isinstance(sort, dict) or set(sort) != {'column', 'direction'}
                or sort['column'] not in types or sort['direction'] not in ('asc', 'desc')):
            raise ValueError('DATASET_SORT_INVALID')
        column, typ = sort['column'], types[sort['column']]
        def key(row):
            value = row[column]
            converted = (int(value) if typ in ('int32', 'int64') else float(value)) if value is not None and typ in ('int32', 'int64', 'float') else value or ''
            return (value is not None, converted)
        rows.sort(key=key, reverse=sort['direction'] == 'desc')
    start = (page-1)*50
    return {'columns': columns, 'preview_columns': supported,
            'rows': [[row[field['name']][:256] if row[field['name']] is not None else None
                      for field in supported] for row in rows[start:start+50]],
            'has_more': len(rows) > start+50, 'omitted_columns': len(columns)-len(supported),
            'page': page, 'stable_order': False}


def filter_values(target, source, column, search, offset, filters, *, row_access=None):
    if (not isinstance(column, str) or not isinstance(search, str) or len(search) > 128
            or type(offset) is not int or not 0 <= offset <= 100000):
        raise ValueError('DATASET_FILTER_INVALID')
    _, supported, rows = _snapshot(target, source, filters, row_access)
    if column not in {field['name'] for field in supported}:
        raise ValueError('DATASET_FILTER_INVALID')
    values = {row[column] for row in rows if row[column] is None or
              len(row[column]) <= 256 and search.casefold() in row[column].casefold()}
    values = sorted(values, key=lambda value: (value is not None, value or ''))
    return {'values': values[offset:offset+50], 'has_more': len(values) > offset+50}
