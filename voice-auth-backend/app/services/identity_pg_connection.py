"""PostgreSQL Identity connection foundation, opt-in only. No runtime routing changes.

Never use the Data Studio SQL connection for Identity operations.
"""
from __future__ import annotations
import os
from app.services.studio_pg_transport import postgres_transport


def identity_connect(*, application_name: str = "coreanalytics_identity_preflight"):
    """Use as a context manager for a single PostgreSQL transaction.

    Credentials are supplied through CORE_IDENTITY_PG_* environment variables.
    No fallback to privileged roles. Defaults are local-development only.
    """
    from app.services.core_pg_pool import connect as pg_connect

    user = os.getenv("CORE_IDENTITY_PG_USER", "coreanalytics_app").strip()
    if user in {"postgres", "coreanalytics_migrator", ""}:
        raise RuntimeError("Identity application connection requires coreanalytics_app, not an elevated role")
    password = os.getenv("CORE_IDENTITY_PG_PASSWORD")
    if not password:
        raise RuntimeError("CORE_IDENTITY_PG_PASSWORD must be provided")
    host = os.getenv("CORE_IDENTITY_PG_HOST", "127.0.0.1")
    transport = postgres_transport(os.environ, "CORE_IDENTITY_PG", host)
    dbname = os.getenv("CORE_IDENTITY_PG_DATABASE", "coreanalytics")
    if dbname not in {"coreanalytics", "coreanalytics_c1_migration_test"}:
        raise RuntimeError("Unexpected Identity database; only local coreanalytics is supported")
    return pg_connect(
        host=host,
        **transport,
        port=int(os.getenv("CORE_IDENTITY_PG_PORT", "5433")),
        dbname=dbname,
        user=user,
        password=password,
        application_name=application_name,
        connect_timeout=5,
        options="-c statement_timeout=10000 -c default_transaction_read_only=on",
    )
