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
