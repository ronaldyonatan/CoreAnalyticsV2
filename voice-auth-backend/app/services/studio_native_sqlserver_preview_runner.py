"""Fresh process: never emit credentials, SQL, or database error messages."""
import json
import sys


def main():
    try:
        raw = sys.stdin.buffer.read(128 * 1024 + 1)
        if len(raw) > 128 * 1024:
            raise ValueError('QUERY_INPUT_INVALID')
        payload = json.loads(raw)
        if not isinstance(payload, dict) or set(payload) != {'target', 'query'}:
            raise ValueError('QUERY_INPUT_INVALID')
        import pyodbc
        pyodbc.pooling = False
        from app.connectors.sqlserver import SqlServerTarget, open_readonly_connection
        from app.routes.c1_studio_native_connections_api import _source_policy
        from app.services.studio_source_query_sqlserver import preview_readonly_connection_query
        with _source_policy():
            data = preview_readonly_connection_query(SqlServerTarget(**payload['target']), payload['query'],
                                                     connect=open_readonly_connection)
        output = json.dumps({'success': True, 'data': data}, ensure_ascii=False, allow_nan=False).encode('utf8')
        if len(output) > 2 * 1024 * 1024:
            raise ValueError('QUERY_PREVIEW_TOO_LARGE')
    except Exception as exc:
        try:
            from app.services.studio_native_sqlserver_preview import preview_error_code
            code = preview_error_code(exc)
        except Exception:
            code = 'QUERY_PREVIEW_UNAVAILABLE'
        output = json.dumps({'success': False, 'code': code}).encode('utf8')
    sys.stdout.buffer.write(output)


if __name__ == '__main__':
    main()
