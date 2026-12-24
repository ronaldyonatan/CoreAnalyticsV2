"""Signed access to the opt-in validation gate."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import time
import uuid
from urllib.parse import urlsplit

import requests

from app.routes.c1_studio_native_preview_api import _key
from app.services.identity_pg_connection import identity_connect


def enabled():
    if os.getenv('STUDIO_PARQUET_STORAGE', 'local') == 'oss':
        return os.getenv('STUDIO_HISTORICAL_MODE') == 'oss'
    return os.getenv('STUDIO_HISTORICAL_VALIDATION_LOCAL') == 'YES_LOCAL_ONLY'


def control(actor, dataset_id, action, *, fields=None):
    if action not in ('VIEW', 'AUDIT', 'PREPARE', 'ENABLE', 'DECIDE'):
        raise ValueError('VALIDATION_INPUT_INVALID')
    actor, dataset_id = uuid.UUID(str(actor)), uuid.UUID(str(dataset_id))
    if fields is None:
        fields = {}
    if not isinstance(fields, dict) or 'action' in fields:
        raise ValueError('VALIDATION_INPUT_INVALID')
    expected = {'VIEW': set(), 'AUDIT': {'audit_id'}, 'PREPARE': {'keys','date_column','grace_days','reviewer_user_id'}, 'ENABLE': {'keys','date_column','grace_days','reviewer_user_id'},
                'DECIDE': {'candidate_output_id','generation','approve'}}[action]
    if set(fields) != expected:
        raise ValueError('VALIDATION_INPUT_INVALID')
    payload = json.dumps({'action': action, **fields}, ensure_ascii=True, separators=(',', ':'), allow_nan=False)
    if len(payload) > 8192:
        raise ValueError('VALIDATION_INPUT_INVALID')
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f'{actor}|DATASET|{dataset_id}|{epoch}|{nonce}'
    signature = hmac.new(_key(), f'historical-validation-v1|{context}|{payload}'.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_historical_validation') as conn:
        if action not in ('VIEW', 'AUDIT'):
            conn.execute('SET TRANSACTION READ WRITE')
        row = conn.execute('SELECT ca_studio.historical_validation_control(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                           (actor, dataset_id, epoch, nonce, payload, signature)).fetchone()
        if (action == 'DECIDE' and fields['approve'] is True and row and row[0].get('success') is True
                and os.getenv('STUDIO_PARQUET_STORAGE') == 'oss' and os.getenv('STUDIO_OSS_CANDIDATES') == '1'):
            from oss_parquet_storage import configured_storage, finish_activation
            finish_activation(conn, configured_storage(), fields['candidate_output_id'])
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('VALIDATION_SERVICE_UNAVAILABLE')
    return row[0]


def windows_enabled():
    if os.getenv('STUDIO_PARQUET_STORAGE') == 'oss':
        return enabled() and os.getenv('STUDIO_FORENSIC_WINDOWS') == 'oss'
    return (os.getenv('STUDIO_FORENSIC_WINDOWS') == 'YES_LOCAL_ONLY'
            and os.getenv('STUDIO_HISTORICAL_VALIDATION_LOCAL') == 'YES_LOCAL_ONLY'
            and os.getenv('STUDIO_PARQUET_STORAGE') == 'local')


def window_control(actor, dataset_id, action):
    if not windows_enabled() or action not in ('view', 'enable', 'pause', 'weekly'):
        raise ValueError('VALIDATION_INPUT_INVALID')
    actor, dataset_id = uuid.UUID(str(actor)), uuid.UUID(str(dataset_id))
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'forensic-window-v1|{actor}|DATASET|{dataset_id}|{epoch}|{nonce}|{action}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='forensic_windows') as conn:
        if action != 'view':
            conn.execute('SET TRANSACTION READ WRITE')
        row = conn.execute(
            'SELECT ca_studio.forensic_window_control(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
            (actor, dataset_id, epoch, nonce, action, signature)).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('VALIDATION_SERVICE_UNAVAILABLE')
    return row[0]


def history_page(actor, dataset_id, *, before=0, size=None, start='', end=''):
    from datetime import date
    if size is None and (start or end):
        size = 10
    if size is not None:
        try:
            if type(size) is not int or size not in (10, 25, 50) or (start and end and start > end):
                raise ValueError
            for value in (start, end):
                if value and date.fromisoformat(value).isoformat() != value:
                    raise ValueError
        except (ValueError, TypeError):
            raise ValueError('VALIDATION_INPUT_INVALID') from None
    if type(before) is not int or not 0 <= before <= 9223372036854775807:
        raise ValueError('VALIDATION_PAGE_INVALID')
    actor, dataset_id = uuid.UUID(str(actor)), uuid.UUID(str(dataset_id))
    if size is not None:
        with identity_connect(application_name='c1_historical_history') as conn:
            available = conn.execute("SELECT to_regprocedure('ca_studio.historical_validation_history_page(uuid,uuid,bigint,uuid,bigint,integer,date,date,text)') IS NOT NULL").fetchone()[0]
        if not available:
            return _legacy_history_range(actor, dataset_id, before, size, start, end)
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f'{actor}|DATASET|{dataset_id}|{epoch}|{nonce}'
    message = (f'historical-history-v1|{context}|{before}' if size is None else
               f'historical-history-v2|{context}|{before}|{size}|{start}|{end}')
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_historical_history') as conn:
        if size is None:
            row = conn.execute('SELECT ca_studio.historical_validation_history(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s::bigint,%s)',
                               (actor, dataset_id, epoch, nonce, before, signature)).fetchone()
        else:
            row = conn.execute('SELECT ca_studio.historical_validation_history_page(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s::bigint,%s::integer,%s::date,%s::date,%s)',
                               (actor, dataset_id, epoch, nonce, before, size, start or None, end or None, signature)).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('VALIDATION_SERVICE_UNAVAILABLE')
    return row[0]


def audit_page(actor, dataset_id, audit_id, *, offset=0, limit=50, kind=None):
    if type(offset) is not int or not 0 <= offset <= 10000000 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError('VALIDATION_PAGE_INVALID')
    if kind not in (None, 'added', 'changed', 'removed'):
        raise ValueError('VALIDATION_PAGE_INVALID')
    audit_id=str(uuid.UUID(str(audit_id)))
    authorized=control(actor,dataset_id,'AUDIT',fields={'audit_id':audit_id})
    if authorized.get('success') is not True:
        raise PermissionError('VALIDATION_ACCESS_DENIED')
    receipt=authorized.get('data')
    if not isinstance(receipt,dict) or receipt.get('audit_id') != audit_id:
        raise RuntimeError('VALIDATION_AUDIT_UNAVAILABLE')
    url=os.getenv('STUDIO_PARQUET_READER_URL','').rstrip('/')
    parsed=urlsplit(url)
    if parsed.scheme not in ('http','https') or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('','/'):
        raise RuntimeError('VALIDATION_AUDIT_UNAVAILABLE')
    if parsed.scheme=='http' and parsed.hostname not in ('127.0.0.1','::1','localhost') and os.getenv('STUDIO_PARQUET_ALLOW_HTTP','').lower()!='true':
        raise RuntimeError('VALIDATION_AUDIT_UNAVAILABLE')
    try:
        path=Path(os.environ['STUDIO_PARQUET_READER_TOKEN_FILE'])
        if path.stat().st_size>257: raise ValueError()
        token=path.read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9]{32,256}',token): raise ValueError()
        with requests.Session() as session:
            session.trust_env=False
            session.verify=os.getenv('STUDIO_PARQUET_READER_CA_FILE') or True
            with session.post(url+'/internal/historical-audit-page',json={'receipt':receipt,'offset':offset,'limit':limit,'kind':kind},
                              headers={'X-Studio-Reader-Token':token},timeout=(3,30),allow_redirects=False,stream=True) as response:
                data=bytearray()
                for chunk in response.iter_content(65536):
                    if len(data)+len(chunk)>4*1024*1024: raise ValueError()
                    data.extend(chunk)
                payload=json.loads(data)
                if response.status_code!=200 or payload.get('success') is not True: raise ValueError()
                result=payload['data']
        if (not isinstance(result,dict) or result.get('offset')!=offset or result.get('limit')!=limit
            or type(result.get('total')) is not int or not isinstance(result.get('items'),list) or len(result['items'])>limit):
            raise ValueError()
    except Exception:
        raise RuntimeError('VALIDATION_AUDIT_UNAVAILABLE') from None
    # Permission may have changed while the reader was processing the request.
    if control(actor,dataset_id,'AUDIT',fields={'audit_id':audit_id}) != authorized:
        raise PermissionError('VALIDATION_ACCESS_DENIED')
    return result


def overview(actor):
    actor = uuid.UUID(str(actor))
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'data-forensics-overview-v1|{actor}|{epoch}|{nonce}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='data_forensics_overview') as conn:
        row = conn.execute(
            'SELECT ca_studio.data_forensics_overview(%s::uuid,%s::bigint,%s::uuid,%s)',
            (actor, epoch, nonce, signature),
        ).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('VALIDATION_SERVICE_UNAVAILABLE')
    return row[0]


def row_review(actor, dataset_id, audit_id, operation, row_number):
    actor, dataset_id, audit_id = (uuid.UUID(str(value)) for value in (actor, dataset_id, audit_id))
    if operation not in ('LIST', 'MARK', 'UNMARK') or type(row_number) is not int or not 0 <= row_number <= 10000000:
        raise ValueError('VALIDATION_INPUT_INVALID')
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f'{actor}|DATASET|{dataset_id}|{epoch}|{nonce}'
    message = f'forensics-row-review-v1|{context}|{audit_id}|{operation}|{row_number}'
    signature = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    with identity_connect(application_name='forensics_row_review') as conn:
        if operation != 'LIST':
            conn.execute('SET TRANSACTION READ WRITE')
        row = conn.execute(
            'SELECT ca_studio.historical_row_review_control(%s::uuid,%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s,%s)',
            (actor, dataset_id, audit_id, epoch, nonce, operation, row_number, signature),
        ).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('VALIDATION_SERVICE_UNAVAILABLE')
    return row[0]

def _legacy_history_range(actor, dataset_id, before, size, start, end):
    """Bound work on installations that only provide signed v1 history pages."""
    from datetime import datetime, timezone, timedelta
    wib = timezone(timedelta(hours=7))
    items = []
    for _ in range(20):
        result = history_page(actor, dataset_id, before=before)
        if result.get('success') is not True:
            return result
        page = result['data']
        for item in page['items']:
            day = datetime.fromisoformat(item['created_at'].replace('Z', '+00:00')).astimezone(wib).date().isoformat()
            if (start and day < start) or (end and day > end):
                continue
            if len(items) == size:
                return {'success': True, 'data': {'items': items, 'next_before': items[-1]['event_id']}}
            items.append(item)
        before = page['next_before']
        if not before or (not start and not end and len(items) == size):
            break
    return {'success': True, 'data': {'items': items, 'next_before': before}}
