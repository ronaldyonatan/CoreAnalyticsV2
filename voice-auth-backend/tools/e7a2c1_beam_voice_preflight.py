"""E7-A2C1: read-only BEAM voice inventory; DO NOT export or log biometrics.

Uses CoreVoiceProfileActive and CoreVoiceSampleList contracts already present in
core_api_client.py. Runs only with explicit operator opt-in and prints counts.
"""
from __future__ import annotations
import argparse
import base64
from collections import Counter
import math
import struct
from uuid import UUID
from typing import Any


def rows(response: Any) -> list[dict]:
    if not isinstance(response, dict):
        raise ValueError('unexpected API response')
    if response.get('result') == 'error' or response.get('success') is False:
        raise ValueError('source API reported an error')
    data = response.get('data')
    if isinstance(data, dict):
        return [data]
    if isinstance(data, list) and all(isinstance(x, dict) for x in data):
        return data
    raise ValueError('unexpected BEAM data structure')


def uuid_value(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError('UUID is not a string')
    parsed = UUID(value)
    if parsed.version is None or parsed.int == 0:
        raise ValueError('invalid UUID')
    return str(parsed)


def decode_embedding(value: Any, *, dimension: int | None = None) -> int:
    if not isinstance(value, str) or len(value) > 400000:
        raise ValueError('invalid embedding encoding')
    try:
        raw = base64.b64decode(value, validate=True)
    except Exception as exc:
        raise ValueError('malformed base64') from exc
    if not raw or len(raw) % 4 or len(raw) > 65536 * 4:
        raise ValueError('invalid embedding length')
    count = len(raw) // 4
    if dimension is not None and count != dimension:
        raise ValueError('embedding dimension mismatch')
    if not all(math.isfinite(v) for v in struct.unpack('<' + str(count) + 'f', raw)):
        raise ValueError('nonfinite embedding')
    return count


def audit(profiles: list[dict], samples_for_profile) -> dict[str, int]:
    """No user identifiers or embeddings leave this function."""
    c = Counter(profiles_seen=len(profiles))
    seen_profiles: set[str] = set()
    seen_users: set[str] = set()
    for profile in profiles:
        try:
            pid = uuid_value(profile.get('voice_profile_id'))
            uid = uuid_value(profile.get('user_id'))
            if pid in seen_profiles or uid in seen_users:
                raise ValueError('duplicate profile or active user')
            seen_profiles.add(pid)
            seen_users.add(uid)
            threshold = float(profile.get('threshold'))
            if not math.isfinite(threshold) or not -1 <= threshold <= 1:
                raise ValueError('threshold outside bounds')
            dimension = decode_embedding(profile.get('centroid_embedding_base64'))
            # Actual data may have additional fields; don't invent defaults for
            # model metadata required by the PG candidate schema.
            for key in ('model_name', 'model_version'):
                if not isinstance(profile.get(key), str) or not profile[key].strip():
                    raise ValueError('missing model metadata')
            if profile.get('embedding_dimension') is not None and int(profile['embedding_dimension']) != dimension:
                raise ValueError('declared dimension mismatch')
        except (TypeError, ValueError, OverflowError):
            c['profiles_invalid'] += 1
            continue
        c['profiles_valid'] += 1
        try:
            samples = rows(samples_for_profile(pid))
        except Exception:
            c['sample_api_errors'] += 1
            continue
        c['samples_seen'] += len(samples)
        sample_numbers: set[int] = set()
        valid_samples = 0
        for sample in samples:
            try:
                num = sample.get('sample_no')
                if type(num) is not int or not 1 <= num <= 1000 or num in sample_numbers:
                    raise ValueError('sample number invalid')
                sample_numbers.add(num)
                if uuid_value(sample.get('voice_profile_id')) != pid:
                    raise ValueError('sample belongs to different profile')
                uuid_value(sample.get('voice_sample_id'))
                path = sample.get('storage_path')
                if not isinstance(path, str) or not 1 <= len(path.strip()) <= 1024:
                    raise ValueError('storage path invalid')
                duration = sample.get('duration_ms')
                if type(duration) is not int or duration <= 0:
                    raise ValueError('duration invalid')
                quality = float(sample.get('quality_score'))
                if not math.isfinite(quality) or not -1e9 <= quality <= 1e9:
                    raise ValueError('quality invalid')
                decode_embedding(sample.get('embedding_base64'), dimension=dimension)
                valid_samples += 1
            except (TypeError, ValueError, OverflowError):
                c['samples_invalid'] += 1
        c['samples_valid'] += valid_samples
        if valid_samples == 0:
            c['profiles_without_valid_samples'] += 1
        if profile.get('sample_count') is not None and int(profile['sample_count']) != valid_samples:
            c['sample_count_mismatches'] += 1
    return dict(c)


def main() -> int:
    parser = argparse.ArgumentParser(description='Read-only voice preflight; summary only, no biometrics exported')
    parser.add_argument('--confirm-read-beam-voice', action='store_true', required=True)
    args = parser.parse_args()
    from app.clients.core_api_client import core_api
    try:
        profile_rows = rows(core_api.get_active_voice_profiles())
        result = audit(profile_rows, core_api.get_voice_samples)
    except Exception:
        print('STOP: BEAM voice preflight failed (details and biometric content withheld)')
        return 2
    for key in ('profiles_seen','profiles_valid','profiles_invalid','sample_api_errors','samples_seen',
                'samples_valid','samples_invalid','profiles_without_valid_samples','sample_count_mismatches'):
        print(f'{key}: {result.get(key, 0)}')
    anomalies = sum(result.get(x, 0) for x in ('profiles_invalid','sample_api_errors','samples_invalid',
                                               'profiles_without_valid_samples','sample_count_mismatches'))
    print('RESULT:', 'PASS: eligible for next validation stage' if not anomalies else 'BLOCKED: review mapping and source quality')
    print('NO BIOMETRIC VALUES, USER IDS OR SOURCE FILES EXPORTED')
    return 0 if not anomalies else 3


if __name__ == '__main__':
    raise SystemExit(main())
