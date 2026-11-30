"""Phase 2.1 connector capability registry (server-side, allowlisted)."""
from dataclasses import dataclass
from threading import RLock
from typing import Callable


@dataclass(frozen=True)
class ConnectorSpec:
    kind: str
    capabilities: frozenset[str]
    bind_source: Callable
    make_target: Callable | None = None
    validate_target: Callable | None = None
    test_connection: Callable | None = None
    browse: Callable | None = None
    object_exists: Callable | None = None
    preview: Callable | None = None
    filter_values: Callable | None = None


_REGISTRY: dict[str, ConnectorSpec] = {}
_REGISTRY_LOCK = RLock()


def register(spec: ConnectorSpec) -> None:
    if not isinstance(spec, ConnectorSpec) or not spec.kind or not spec.kind.isidentifier():
        raise ValueError('CONNECTOR_INVALID')
    if not callable(spec.bind_source):
        raise ValueError('CONNECTOR_INVALID')
    with _REGISTRY_LOCK:
        if spec.kind in _REGISTRY:
            raise ValueError('CONNECTOR_DUPLICATE')
        _REGISTRY[spec.kind] = spec


def get(kind: str) -> ConnectorSpec:
    # Never dynamically import modules based on browser or persisted metadata.
    if not isinstance(kind, str) or kind not in _REGISTRY:
        raise ValueError('CONNECTOR_UNSUPPORTED')
    return _REGISTRY[kind]


def capabilities():
    with _REGISTRY_LOCK:
        return {name: sorted(spec.capabilities) for name, spec in sorted(_REGISTRY.items())}


def resolve(kind: str | None = None) -> ConnectorSpec:
    """Resolve a server-registered connector; legacy rows default to SQL Server."""
    with _REGISTRY_LOCK:
        from app.connectors.sqlserver_adapter import install
        if 'sqlserver' not in _REGISTRY:
            install()
        from app.connectors.postgresql_adapter import install as install_postgresql
        if 'postgresql' not in _REGISTRY:
            install_postgresql()
        from app.connectors.typesense_adapter import install as install_typesense
        if 'typesense' not in _REGISTRY:
            install_typesense()
        from app.connectors.bigquery_adapter import install as install_bigquery
        if 'bigquery' not in _REGISTRY:
            install_bigquery()
        from app.connectors.relational_trial import install as install_relational
        if 'azure_sql' not in _REGISTRY:
            install_relational()
        from app.connectors.redshift_trial import install as install_redshift
        if 'redshift' not in _REGISTRY:
            install_redshift()
        return get(kind or 'sqlserver')
