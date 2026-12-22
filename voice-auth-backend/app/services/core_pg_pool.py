"""One bounded pool per CoreAnalytics process, never for source databases."""
import atexit
from contextlib import contextmanager
import logging
import os
import threading

# A single instance of each service uses at most 24 connections (13 worker).
# Only enabled by the explicit Compose overlays.
LIMITS = {
    "voice-auth": 8,
    "dataset-health-worker": 1,
    "data-alert-worker": 1,
    "studio-worker": 6,
    "studio-scheduler": 2,
    "historical-validation-worker": 4,
    "ea-invitation-worker": 2,
}
_WORKER_SERVICES = {"studio-worker", "studio-scheduler", "historical-validation-worker", "dataset-health-worker"}
_lock = threading.Lock()
_pool = None
_pid = None
_log = logging.getLogger(__name__)


def close_pool():
    global _pool
    with _lock:
        pool, _pool = _pool, None
    if pool is not None and _pid == os.getpid():
        pool.close(timeout=3)


atexit.register(close_pool)


def _reset(conn):
    # psycopg_pool rolls back unfinished transactions before this callback.
    # Discard temporary tables, advisory locks, role and all session settings.
    from psycopg.rows import tuple_row

    conn.row_factory = tuple_row
    conn.autocommit = True
    conn.execute("DISCARD ALL")
    conn.autocommit = False


def _get_pool(service, params):
    global _pool, _pid
    from psycopg_pool import ConnectionPool

    if service not in LIMITS:
        raise ValueError("PG_POOL_SERVICE_INVALID")
    role = "coreanalytics_pipeline_worker" if service in _WORKER_SERVICES else "coreanalytics_app"
    profile = os.getenv("CORE_PG_POOL_PROFILE", "local")
    if profile == "local":
        transport_valid = params.get("host") == "postgres-db" and params.get("port") == 5432 and not params.get("hostaddr")
    elif profile == "production":
        prefix = "C1_PIPELINE_WORKER" if service in _WORKER_SERVICES else "CORE_IDENTITY_PG"
        host = os.getenv(prefix + "_HOST", "")
        port = os.getenv(prefix + "_PORT", "")
        ca = os.getenv(prefix + "_SSLROOTCERT", "")
        transport_valid = bool(host and not any(c in host for c in ',/ ') and port.isdigit()
                               and 1 <= int(port) <= 65535 and os.path.isabs(ca) and params.get("host") == host
                               and params.get("port") == int(port)
                               and params.get("sslmode") == "verify-full"
                               and params.get("sslrootcert") == ca
                               and params.get("gssencmode") == "disable"
                               and not params.get("hostaddr"))
    else:
        transport_valid = False
    if (not transport_valid or params.get("dbname") != "coreanalytics" or params.get("user") != role
            or not params.get("password")):
        raise ValueError("PG_POOL_PROFILE_INVALID")

    if os.getenv("CA_SHARED_SLOT"):
        from local_profile import physical
        if profile != 'local':
            raise ValueError("SHARED_PROFILE_INVALID")
        params = physical(params, service in _WORKER_SERVICES)
    params = dict(params, application_name="ca_pool:" + service, prepare_threshold=None)
    with _lock:
        if _pool is not None:
            if _pid != os.getpid() or _pool.kwargs != params:
                raise RuntimeError("PG_POOL_PROFILE_CHANGED")
            return _pool

        limit = LIMITS[service]
        if os.getenv("CA_SHARED_SLOT"):
            limit = min(limit, 4)

        pool = ConnectionPool(
            name=service, kwargs=params, min_size=0, max_size=limit,
            timeout=10, max_waiting=20, max_lifetime=1800,
            # The library shrinks by one connection per idle interval.
            # Even a completely full, unused pool should drain in ~5 min.
            max_idle=300 / (limit + 1), reconnect_timeout=30,
            check=ConnectionPool.check_connection, reset=_reset, open=False,
        )
        pool.open()
        _pid, _pool = os.getpid(), pool
        _log.info("PostgreSQL pool started service=%s max=%d", service, limit)
        return pool


def _settings(options):
    # Only the existing, server-side application profiles are accepted. Do not
    # create a pool for every route, or interpolate GUCs supplied by a request.
    fields = (options or "").split()
    settings = {}
    for i in range(0, len(fields), 2):
        if fields[i] != "-c" or i + 1 == len(fields):
            raise ValueError("PG_POOL_OPTIONS_INVALID")
        key, _, value = fields[i + 1].partition("=")
        if key not in ("default_transaction_read_only", "TimeZone", "statement_timeout") or not value:
            raise ValueError("PG_POOL_OPTIONS_INVALID")
        settings[key] = value
    return settings


@contextmanager
def _checkout(service, params):
    from psycopg.rows import tuple_row
    from psycopg_pool import PoolTimeout, TooManyRequests

    row_factory = params.pop("row_factory", tuple_row)
    label = params.pop("application_name", None)
    settings = _settings(params.pop("options", ""))
    pool = _get_pool(service, params)
    if label:
        settings["application_name"] = label
    try:
        with pool.connection() as conn:
            # Apply each caller's profile outside the business transaction.
            # Many gateways must issue SET TRANSACTION READ WRITE first.
            if settings:
                conn.autocommit = True
                sql = "SELECT " + ", ".join(["set_config(%s,%s,false)"] * len(settings))
                conn.execute(sql, tuple(v for item in settings.items() for v in item))
                conn.autocommit = False
            conn.row_factory = row_factory
            yield conn
            # pool.connection commits on success and rolls back on exceptions.
            # Never retry a business statement after a lost or ambiguous commit.
    except (PoolTimeout, TooManyRequests):
        _log.warning("PostgreSQL checkout unavailable service=%s stats=%s", service, pool.get_stats())
        raise


def connect(**params):
    """Existing callers always use 'with connect(...) as conn'."""
    service = os.getenv("CORE_PG_POOL_SERVICE")
    if service:
        return _checkout(service, params)
    if os.getenv("CA_SHARED_SLOT"):
        raise RuntimeError("SHARED_POOL_REQUIRED")
    import psycopg
    return psycopg.connect(**params)
