"""Native PostgreSQL speaker verification.
No BEAM calls. No biometric data in HTTP responses or logs.
"""
from __future__ import annotations
import math
import os
import subprocess
import tempfile
import threading
import time
from collections import deque
from pathlib import Path
from uuid import uuid4
from urllib.parse import urlsplit

import numpy as np
from flask import jsonify, request
from app.services.identity_pg_repository import _connect, identity_pg
from app.services.identity_provider import pg_voice_enabled
from app.services.session_security import (
    _canonical_origin, _same_origin, _secure_cookie, issue_session,
    current_session, valid_csrf, SESSION_COOKIE,
)
from app.services.auth_service import get_user_access_profile
from app.services.audio_processing import inspect_wav
from app.services.speaker_engine import speaker_engine
from app.services.identification_service import VOICE_LOGIN_THRESHOLD, VOICE_LOGIN_MARGIN

_LOCK = threading.Lock()
_ATTEMPTS = deque()
_MAX_UPLOAD = 5_000_000


def decode_vector(raw, dimension):
    if not isinstance(raw, (bytes, bytearray, memoryview)) or len(raw) != dimension * 4:
        raise ValueError('Invalid embedding size')
    vector = np.frombuffer(raw, dtype='<f4').copy()
    if not np.isfinite(vector).all() or float(np.linalg.norm(vector)) <= 1e-12:
        raise ValueError('Invalid embedding values')
    return speaker_engine.normalize_embedding(vector)


def load_profiles():
    """Include locked/inactive accounts as competitors if their profile remains active."""
    with _connect() as conn, conn.cursor() as cur:
        return read_profiles(cur)


def read_profiles(cur):
    """Keep ranking and enrollment on the same active profile inventory."""
    cur.execute('''
        SELECT p.voice_profile_id,p.user_id,p.model_name,p.model_version,
               p.embedding_dimension,p.centroid_embedding,p.threshold,p.sample_count,
               u.username,u.display_name,u.is_active AS account_active,u.is_locked
        FROM ca_identity.voice_profile p
        JOIN ca_identity.user_account u ON u.user_id=p.user_id
        WHERE p.is_active ORDER BY p.voice_profile_id
    ''')
    profiles = cur.fetchall()
    seen = set()
    for p in profiles:
        if p['user_id'] in seen:
            raise ValueError('Multiple active profiles per account')
        seen.add(p['user_id'])
        if (p['model_name'] != speaker_engine.model_name or
            p['model_version'] != speaker_engine.model_version or p['embedding_dimension'] != 192):
            raise ValueError('Incompatible active profile')
        p['vector'] = decode_vector(p['centroid_embedding'], 192)
        cur.execute('''SELECT embedding FROM ca_identity.voice_sample
                      WHERE voice_profile_id=%s AND is_valid ORDER BY sample_no''',
                    (p['voice_profile_id'],))
        samples = cur.fetchall()
        if not samples or len(samples) > p['sample_count']:
            raise ValueError('Invalid active sample inventory')
        for sample in samples:
            decode_vector(sample['embedding'], 192)
    return profiles


def match(incoming, profiles):
    incoming = np.asarray(incoming, dtype=np.float32).reshape(-1)
    if incoming.size != 192 or not np.isfinite(incoming).all() or float(np.linalg.norm(incoming)) <= 1e-12:
        raise ValueError('Invalid incoming embedding')
    if not (math.isfinite(VOICE_LOGIN_THRESHOLD) and 0 < VOICE_LOGIN_THRESHOLD <= 1 and
            math.isfinite(VOICE_LOGIN_MARGIN) and 0 < VOICE_LOGIN_MARGIN <= 2):
        raise ValueError('Invalid runtime matching policy')
    candidates=[]
    for p in profiles:
        threshold = VOICE_LOGIN_THRESHOLD if p['threshold'] is None else float(p['threshold'])
        if not math.isfinite(threshold) or not 0 < threshold <= 1:
            raise ValueError('Invalid profile threshold')
        score = speaker_engine.cosine_similarity(incoming, p['vector'])
        if not math.isfinite(score):
            raise ValueError('Invalid match score')
        candidates.append((score, p, max(threshold, VOICE_LOGIN_THRESHOLD)))
    if not candidates:
        return 'UNKNOWN', None, None, None, None
    candidates.sort(key=lambda c:c[0], reverse=True)
    best, profile, threshold = candidates[0]
    second = candidates[1][0] if len(candidates)>1 else None
    margin = best-second if second is not None else None
    if best < threshold:
        decision='UNKNOWN'
    elif margin is not None and margin < VOICE_LOGIN_MARGIN:
        decision='AMBIGUOUS'
    elif not profile['account_active'] or profile['is_locked']:
        decision='UNKNOWN'
    else:
        decision='VERIFIED'
    return decision, profile if decision=='VERIFIED' else None, best, second, threshold


def audit(decision, profile=None, best=None, second=None, threshold=None):
    # Audit failure is fatal to native trial login. This is the biometric decision,
    # not a claim that a session was issued successfully.
    with _connect(write=True) as conn, conn.cursor() as cur:
        cur.execute('''INSERT INTO ca_identity.voice_auth_event
            (voice_auth_log_id,detected_user_id,best_score,second_best_score,score_margin,
             threshold_used,decision,model_name,created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,clock_timestamp() AT TIME ZONE 'Asia/Jakarta')''',
            (uuid4(),profile['user_id'] if profile else None,best,second,
             best-second if best is not None and second is not None else None,
             threshold,decision,speaker_engine.model_name))


def fail(code, status, decision='ERROR', message=None):
    response=jsonify(success=False,code=code,decision=decision,user=None,
                     message=message or 'Voice access unavailable. Please use manual access or retry.')
    response.headers['Cache-Control']='no-store'
    return response,status


def _archive_session():
    # Reject legacy cookies before calling current_session (no BEAM fallback).
    if not request.cookies.get(SESSION_COOKIE, '').startswith('pg.'):
        return None
    session = current_session()
    if not session or not session.get('user_id') or not session.get('session_id'):
        return None
    return session


def _archive_allowed(uid):
    access = get_user_access_profile(uid, backend=identity_pg)
    return any(isinstance(item, dict) and str(item.get('route_key', '')).lower() == 'executive_briefing'
               for item in access.get('menus', []))


def voice_origin_allowed():
    origin = _canonical_origin(request.headers.get('Origin', ''))
    if not origin or not _same_origin():
        return False
    if os.getenv('CORE_IDENTITY_PG_VOICE_PRODUCTION') == 'YES':
        configured = _canonical_origin(os.getenv('CORE_IDENTITY_PG_VOICE_ORIGIN', ''))
        return bool(configured and configured.startswith('https://')
                    and origin == configured and _secure_cookie())
    return urlsplit(origin).hostname in ('localhost', '127.0.0.1', '::1')


def native_identify(*, archive=False):
    if not pg_voice_enabled():
        return fail('PG_VOICE_NOT_MIGRATED',503)
    if not voice_origin_allowed():
        return fail('VOICE_ORIGIN_REJECTED',403)
    if not _LOCK.acquire(blocking=False):
        return fail('VOICE_BUSY',429)
    try:
        archive_session = None
        if archive:
            if not valid_csrf():
                return fail('CSRF_ORIGIN_REJECTED',403)
            archive_session = _archive_session()
            if not archive_session:
                return fail('AUTH_REQUIRED',401)
            if not _archive_allowed(str(archive_session['user_id'])):
                return fail('ARCHIVE_FORBIDDEN',403)
        now=time.monotonic()
        while _ATTEMPTS and now-_ATTEMPTS[0]>=60:
            _ATTEMPTS.popleft()
        if len(_ATTEMPTS)>=5:
            return fail('VOICE_RATE_LIMIT',429)
        _ATTEMPTS.append(now)
        request.max_content_length=_MAX_UPLOAD
        if request.content_length is None or not 0<request.content_length<=_MAX_UPLOAD:
            return fail('VOICE_UPLOAD_SIZE',413)
        audio=request.files.get('audio')
        if not audio:
            return fail('AUDIO_REQUIRED',400,'REJECTED_QUALITY')
        suffix=Path(audio.filename or '').suffix.lower()
        if suffix not in ('.webm','.wav','.m4a','.mp4','.ogg'):
            return fail('AUDIO_FORMAT_INVALID',400,'REJECTED_QUALITY')
        with tempfile.TemporaryDirectory(prefix='core_native_voice_') as root:
            src=Path(root)/('input'+suffix); wav=Path(root)/'input.wav'
            audio.save(src)
            # Decode bounded audio, no network protocols and no shell.
            try:
                subprocess.run(['ffmpeg','-nostdin','-v','error','-y','-protocol_whitelist','file,pipe',
                                '-f',{'.webm':'matroska','.wav':'wav','.m4a':'mov','.mp4':'mov','.ogg':'ogg'}[suffix],
                                '-i',str(src),'-t','16','-ar','16000','-ac','1','-sample_fmt','s16',str(wav)],
                               check=True,timeout=20,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                quality=inspect_wav(str(wav))
            except (subprocess.SubprocessError,OSError,ValueError):
                audit('REJECTED_QUALITY',threshold=VOICE_LOGIN_THRESHOLD)
                return fail('AUDIO_DECODE_FAILED',400,'REJECTED_QUALITY')
            if not quality.is_valid:
                audit('REJECTED_QUALITY',threshold=VOICE_LOGIN_THRESHOLD)
                return fail('VOICE_QUALITY',400,'REJECTED_QUALITY',quality.reason)
            profiles=load_profiles()
            incoming=speaker_engine.create_embedding(str(wav))
            decision,profile,best,second,threshold=match(incoming,profiles)
            if archive:
                audit(decision,profile,best,second,threshold)
                if decision != 'VERIFIED' or str(profile['user_id']) != str(archive_session['user_id']):
                    return fail('VOICE_NOT_VERIFIED',403,'UNKNOWN')
                # Recheck session and authorization after expensive matching.
                latest = _archive_session()
                if not latest or latest['session_id'] != archive_session['session_id'] or latest['user_id'] != archive_session['user_id']:
                    return fail('AUTH_REQUIRED',401)
                if not _archive_allowed(str(latest['user_id'])):
                    return fail('ARCHIVE_FORBIDDEN',403)
                response = jsonify(success=True)
                response.headers['Cache-Control'] = 'no-store'
                return response,200
            audit(decision,profile,best,second,threshold)
            if decision!='VERIFIED':
                return fail('VOICE_NOT_VERIFIED',401,decision)
            uid=str(profile['user_id'])
            access=get_user_access_profile(uid,backend=identity_pg)
            if not isinstance(access.get('groups'),list) or not isinstance(access.get('menus'),list):
                return fail('AUTH_ACCESS_ERROR',503)
            response=jsonify(success=True,decision='VERIFIED',access=access,user={
                'user_id':uid,'username':profile['username'],'display_name':profile['display_name'],
                'voice_profile_id':str(profile['voice_profile_id'])})
            if not issue_session(response,uid,'VOICE',voice_profile_id=str(profile['voice_profile_id'])):
                return fail('SESSION_CREATE_FAILED',503)
            return response,200
    except Exception as exc:
        # Never log SQL values, embeddings, filenames, raw audio or credentials.
        print('Native voice trial unavailable:',type(exc).__name__)
        return fail('PG_VOICE_UNAVAILABLE',503)
    finally:
        _LOCK.release()
