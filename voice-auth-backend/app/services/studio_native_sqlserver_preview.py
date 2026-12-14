"""Isolated SQL Server query preview for the native local trial."""
from dataclasses import asdict
import json
import math
from pathlib import Path
import subprocess
import sys

from app.connectors.sqlserver import SqlServerTarget
from app.services.studio_source_query_validation import validate_source_query


def preview(target, query):
    if not isinstance(target, SqlServerTarget):
        raise ValueError('QUERY_SOURCE_UNSUPPORTED')
    validate_source_query(query, 'sqlserver')
    payload = json.dumps({'target': asdict(target), 'query': query}, ensure_ascii=False).encode('utf8')
    if len(payload) > 128 * 1024:
        raise ValueError('QUERY_INPUT_INVALID')
    try:
        process = subprocess.run([sys.executable, '-m', 'app.services.studio_native_sqlserver_preview_runner'],
            input=payload, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=str(Path(__file__).resolve().parents[2]), timeout=40, check=False)
        if process.returncode or len(process.stdout) > 2 * 1024 * 1024:
            raise ValueError('QUERY_PREVIEW_UNAVAILABLE')
        result = json.loads(process.stdout)
        if not isinstance(result, dict) or result.get('success') is not True:
            if isinstance(result, dict) and result.get('code') == 'QUERY_EXECUTION_IDENTITY_UNSAFE':
                raise ValueError('QUERY_EXECUTION_IDENTITY_UNSAFE')
            raise ValueError('QUERY_PREVIEW_UNAVAILABLE')
        data = result.get('data')
        if (not isinstance(data, dict) or set(data) != {'columns', 'rows', 'has_more'}
                or not isinstance(data['columns'], list) or not 1 <= len(data['columns']) <= 128
                or any(not isinstance(name, str) or not name or len(name) > 128 for name in data['columns'])
                or len(set(data['columns'])) != len(data['columns'])
                or not isinstance(data['rows'], list) or len(data['rows']) > 50
                or type(data['has_more']) is not bool):
            raise ValueError('QUERY_PREVIEW_UNAVAILABLE')
        for row in data['rows']:
            if (not isinstance(row, list) or len(row) != len(data['columns'])
                    or any(value is not None and type(value) not in (str, int, float, bool) for value in row)
                    or any(type(value) is float and not math.isfinite(value) for value in row)
                    or any(isinstance(value, str) and len(value) > 256 for value in row)):
                raise ValueError('QUERY_PREVIEW_UNAVAILABLE')
        return data
    except (OSError, subprocess.TimeoutExpired, UnicodeError, json.JSONDecodeError):
        raise ValueError('QUERY_PREVIEW_UNAVAILABLE') from None
