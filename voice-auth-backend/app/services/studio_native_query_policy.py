"""Optional local SQL dataset approvals, shared by the API and Spark driver.

The original reviewed connection keeps its own configuration. A local operator
can pin additional connections to independently reviewed read-only logins.
This file is never mounted in an organization container.
"""
import json
import os
import re
from pathlib import Path
from uuid import UUID

POLICY = Path('/run/studio/sql-query-logins.json')


def additional_logins():
    if os.getenv('STUDIO_SLOT'):
        return {}
    try:
        entries = json.loads(POLICY.read_text(encoding='utf8'))
        if not isinstance(entries, dict):
            return {}
        for key, login in entries.items():
            if (str(UUID(key)) != key or not isinstance(login, str)
                    or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.@\\-]{0,127}', login)
                    or login.casefold() in ('sa', 'dbo')):
                return {}
        return entries
    except (OSError, ValueError):
        return {}


def approved_connections():
    primary = os.getenv('STUDIO_DATASET_QUERY_CONNECTION_ID', '').strip().lower()
    approved = additional_logins()
    if primary and (not os.getenv('STUDIO_SLOT') or os.getenv('STUDIO_DATASET_QUERY_EXECUTION_LOGIN')):
        # The original API may omit the login. Its worker still enforces the pin.
        approved[primary] = os.getenv('STUDIO_DATASET_QUERY_EXECUTION_LOGIN') or None
    return approved


def native_production(service):
    """Never enable automatic selection in a tenant slot or local trial."""
    return (os.getenv('CORE_PG_POOL_PROFILE') == 'production'
            and os.getenv('CORE_PG_POOL_SERVICE') == service
            and os.getenv('STUDIO_PARQUET_STORAGE') == 'oss'
            and not os.getenv('STUDIO_SLOT') and not os.getenv('CA_SHARED_SLOT'))


def production_queries():
    return native_production('voice-auth') and os.getenv('CORE_SQL_QUERY_PRODUCTION') == 'YES'


def pin_leased_query(environment, sources):
    """Scope the Spark guard to the single server-bound, leased STORED source.

    The native binder has already resolved the versioned target from the vault,
    checked the query digest, identity and base tables. Never accept a graph's
    choice of login or change the configured pin on the original connection.
    """
    if not native_production('studio-worker') or not any(s['kind'] == 'sqlserver_query' for s in sources):
        return
    if len(sources) != 1 or sources[0].get('identity_mode') != 'connection':
        raise ValueError('INGEST_BIND_FAILED')
    source = sources[0]
    key = str(UUID(str(source['connection_id'])))
    primary = str(UUID(environment['STUDIO_DATASET_QUERY_CONNECTION_ID']))
    login = source['username']
    if (environment.get('STUDIO_DATASET_QUERY_SQLSERVER_ENABLED', '').lower() != 'true'
            or environment.get('C1_NATIVE_SQLSERVER_QUERY_TRIAL') != 'YES_LOCAL_ONLY'
            or login != source.get('execution_login') or not isinstance(login, str)
            or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.@\\-]{0,127}', login)
            or login.casefold() in ('sa', 'dbo')):
        raise ValueError('INGEST_BIND_FAILED')
    if key == primary:
        if login != environment.get('STUDIO_DATASET_QUERY_EXECUTION_LOGIN'):
            raise ValueError('INGEST_BIND_FAILED')
        return
    environment.update(STUDIO_DATASET_QUERY_CONNECTION_ID=key, STUDIO_DATASET_QUERY_EXECUTION_LOGIN=login)
