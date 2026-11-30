"""E6-E4D3D2 dormant writer boundary.

Intentionally NOT wired to Flask or SQL. Existing writer role is NOLOGIN and
existing security-definer RPC requires session_user=that NOLOGIN role.
No safe, working runtime write transport exists at this stage.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from uuid import UUID


class WriterNotProvisioned(RuntimeError):
    pass


@dataclass(frozen=True)
class TrustedActor:
    """Actor identity must originate from verified server-side auth code."""
    user_id: UUID
    authenticated_by_server: bool


def write_connection(*, actor: TrustedActor, action: str, connection_id: UUID, payload: dict) -> None:
    """Never execute SQL until a tested dedicated writer transport exists."""
    if not isinstance(actor, TrustedActor) or not actor.authenticated_by_server:
        raise PermissionError('TRUSTED_SESSION_REQUIRED')
    if not isinstance(actor.user_id, UUID) or not isinstance(connection_id, UUID):
        raise ValueError('UUID_REQUIRED')
    if action not in {'CREATE', 'UPDATE', 'REKEY', 'DEACTIVATE'}:
        raise ValueError('INVALID_ACTION')
    if not isinstance(payload, dict):
        raise ValueError('INVALID_PAYLOAD')
    # Never infer trust from an HTTP header, arbitrary request fields, or env.
    # Even a supplied 'enabled' environment switch cannot bypass the missing
    # database principal design and provisioning checks.
    raise WriterNotProvisioned('PG_NATIVE_WRITE_EXECUTOR_NOT_PROVISIONED')
