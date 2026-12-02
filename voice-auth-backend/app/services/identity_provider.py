"""Explicit opt-in for native PostgreSQL password login."""
from __future__ import annotations
import os
from app.services.studio_pg_transport import postgres_transport


def pg_password_enabled() -> bool:
    provider = os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER', 'beam').strip().lower()
    if provider not in ('beam', 'postgres'):
        raise RuntimeError('Invalid CORE_IDENTITY_PASSWORD_PROVIDER; use beam or postgres')
    if provider == 'postgres':
        if os.getenv('CORE_IDENTITY_PG_ENABLE_WRITES') != 'YES_LOCAL_ONLY':
            raise RuntimeError('Postgres password login requires the explicit write gate')
        postgres_transport(os.environ, 'CORE_IDENTITY_PG', os.getenv('CORE_IDENTITY_PG_HOST', '127.0.0.1'))
    return provider == 'postgres'


def password_backend():
    if pg_password_enabled():
        from app.services.identity_pg_repository import identity_pg
        return identity_pg
    from app.clients.core_api_client import core_api
    return core_api


def pg_reset_enabled() -> bool:
    if not pg_password_enabled():
        return False
    return pg_reset_production_enabled() or os.getenv('CORE_IDENTITY_PG_RESET_ENABLED') == 'YES_LOCAL_ONLY'


def pg_reset_production_enabled() -> bool:
    return (os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER', 'beam').strip().lower() == 'postgres'
            and os.getenv('CORE_IDENTITY_PG_RESET_PRODUCTION') == 'YES')


def beam_voice_allowed() -> bool:
    """Do not mix BEAM voice identities with PostgreSQL password identities.

    A native PostgreSQL voice repository and matching session flow must be
    completed before voice login can be enabled in the PostgreSQL preview.
    Invalid provider configurations are deliberately not treated as BEAM.
    """
    return not pg_password_enabled()


def pg_voice_enabled() -> bool:
    """Enable native voice for an explicitly configured PostgreSQL deployment."""
    provider = os.getenv('CORE_IDENTITY_VOICE_PROVIDER', 'beam').strip().lower()
    if provider not in ('beam', 'postgres'):
        raise RuntimeError('Invalid voice identity provider')
    if provider != 'postgres':
        return False
    if not pg_password_enabled():
        raise RuntimeError('Native voice requires native password identity')
    return (os.getenv('CORE_IDENTITY_PG_VOICE_TRIAL') == 'YES_LOCAL_ONLY'
            or os.getenv('CORE_IDENTITY_PG_VOICE_PRODUCTION') == 'YES')
