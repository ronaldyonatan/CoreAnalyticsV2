"""E7-A2B experimental read-only voice candidate repository.

No application route imports this module. A connection is passed explicitly by
trusted test harness code; this module never provisions credentials or a writer.
Biometric rows must NOT be returned by an HTTP handler or logged.
"""
from __future__ import annotations

import math
import struct
from uuid import UUID
from typing import Any


class VoiceCandidateDataError(ValueError):
    """A candidate row is incompatible with the expected embedding format."""


def _safe_uuid(value: Any) -> str:
    try:
        return str(UUID(str(value)))
    except (TypeError, ValueError, AttributeError) as exc:
        raise VoiceCandidateDataError("invalid UUID") from exc


def _safe_embedding(raw: Any, dimension: Any) -> tuple[float, ...]:
    # The source stores raw float32 bytes as produced by NumPy's tobytes().
    # Do not silently normalize or use malformed embeddings for matching.
    try:
        d = int(dimension)
    except (ValueError, TypeError) as exc:
        raise VoiceCandidateDataError("invalid embedding dimension") from exc
    if not (1 <= d <= 65536) or isinstance(dimension, bool):
        raise VoiceCandidateDataError("embedding dimension outside bounds")
    if not isinstance(raw, (bytes, bytearray, memoryview)) or len(raw) != d * 4:
        raise VoiceCandidateDataError("embedding byte length mismatch")
    result = struct.unpack('<' + str(d) + 'f', bytes(raw))
    if not all(math.isfinite(x) for x in result):
        raise VoiceCandidateDataError("nonfinite embedding")
    return result


def read_active_voice_candidate_profiles(conn: Any, *, limit: int = 500) -> list[dict[str, Any]]:
    """Read bounded active candidate rows for offline validation only.

    No user access flags, enrollment completion or voice verification are
    checked here. This function is NOT sufficient for authenticating a user.
    The caller must provide an already read-only, least-privilege connection.
    """
    if type(limit) is not int or not 1 <= limit <= 500:
        raise ValueError("limit must be between 1 and 500")
    # Isolated test/staging only. Runtime does not register or call this method.
    # The supplied connection must already be scoped to the NOLOGIN reader
    # (e.g. SET LOCAL ROLE by a privileged test harness) and read-only.
    with conn.cursor() as cursor:
        cursor.execute(
            "SELECT current_database(), current_user, current_setting('transaction_read_only')"
        )
        context = cursor.fetchone()
        if context != ('coreanalytics_c1_test', 'coreanalytics_e7a2_voice_reader', 'on') and context != ('coreanalytics_c1_staging', 'coreanalytics_e7a2_voice_reader', 'on'):
            raise RuntimeError('Voice reader requires isolated test DB, exact role and read-only transaction')
        cursor.execute(
            "SELECT voice_profile_id, user_id, profile_status, threshold, "
            "embedding_dimension, centroid_embedding "
            "FROM ca_identity.e7a2_voice_profile_candidate "
            "WHERE profile_status = 'ACTIVE' ORDER BY voice_profile_id LIMIT %s",
            (limit,),
        )
        rows = cursor.fetchall()
    result: list[dict[str, Any]] = []
    for row in rows:
        record = dict(zip((
            'voice_profile_id', 'user_id', 'profile_status', 'threshold',
            'embedding_dimension', 'centroid_embedding'
        ), row))
        result.append(decode_candidate_profile(record))
    return result


def decode_candidate_profile(row: dict[str, Any]) -> dict[str, Any]:
    """Convert a trusted DB row into an internal in-memory test object."""
    if not isinstance(row, dict):
        raise VoiceCandidateDataError("row must be a dictionary")
    status = row.get('profile_status')
    if status != 'ACTIVE':
        raise VoiceCandidateDataError("only ACTIVE profiles may be decoded")
    threshold = row.get('threshold')
    try:
        t = float(threshold)
    except (TypeError, ValueError) as exc:
        raise VoiceCandidateDataError("invalid threshold") from exc
    if not math.isfinite(t) or not -1 <= t <= 1:
        raise VoiceCandidateDataError("threshold outside bounds")
    return {
        'voice_profile_id': _safe_uuid(row.get('voice_profile_id')),
        'user_id': _safe_uuid(row.get('user_id')),
        'threshold': t,
        'embedding': _safe_embedding(row.get('centroid_embedding'), row.get('embedding_dimension')),
    }
