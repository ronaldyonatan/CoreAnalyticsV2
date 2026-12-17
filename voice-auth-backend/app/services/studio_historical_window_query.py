"""Construct a bounded SQL Server dataset query from a full source query.

This helper is not an authorization boundary. Callers must use the existing
read-only query validation and lease-bound connector before executing it.
"""
from datetime import date

from app.services.studio_source_query_validation import sqlserver_derived_table_query


def bounded_sqlserver_query(query, column, start, end_exclusive):
    if not isinstance(column, str) or not column or len(column) > 128 or '\x00' in column:
        raise ValueError('WINDOW_COLUMN_INVALID')
    def day(value):
        try:
            if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                raise ValueError()
            return date.fromisoformat(value)
        except ValueError:
            raise ValueError('WINDOW_RANGE_INVALID') from None
    lower, upper = day(start), day(end_exclusive)
    if lower >= upper:
        raise ValueError('WINDOW_RANGE_INVALID')
    inner = sqlserver_derived_table_query(query)
    quoted = '[' + column.replace(']', ']]') + ']'
    return (f'SELECT * FROM (\n{inner}\n) AS [ca_window_source]\n'
            f'WHERE [ca_window_source].{quoted} >= CONVERT(date, \'{lower.isoformat()}\', 23)\n'
            f'  AND [ca_window_source].{quoted} < CONVERT(date, \'{upper.isoformat()}\', 23)')
