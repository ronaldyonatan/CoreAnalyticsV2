"""Signed native SQL Server dataset metadata transport.

Metadata creation is not wired to an endpoint until query-source authorization,
worker execution and full ingestion have been verified together.
"""
import hashlib
import hmac
import json
import time
import uuid

from app.routes.c1_studio_native_preview_api import _key
from app.services.identity_pg_connection import identity_connect
from app.services.studio_source_query_validation import validate_stored_sqlserver_query


def create(actor, dataset_id, connection_id, connection_version, name, description, query):
    try:
        actor, dataset_id, connection_id = (str(uuid.UUID(str(value))) for value in (actor, dataset_id, connection_id))
    except (ValueError, TypeError, AttributeError):
        raise ValueError('DATASET_QUERY_INPUT_INVALID') from None
    if (type(connection_version) is not int or connection_version < 1
            or not isinstance(name, str) or not 1 <= len(name.strip()) <= 150
            or not isinstance(description, str) or len(description) > 1000):
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    validate_stored_sqlserver_query(query)
    payload = json.dumps({'connection_id': connection_id, 'connection_version': connection_version,
                          'dataset_name': name.strip(), 'description': description, 'query': query},
                         ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    if len(payload.encode('utf8')) > 65536:
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    epoch, nonce = int(time.time()), uuid.uuid4()
    context = f'studio-native-query-create-v1|{actor}|DATASET|{dataset_id}|{epoch}|{nonce}|{payload}'
    signature = hmac.new(_key(), context.encode('utf8'), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_sqlserver_query_create') as conn:
        conn.execute('SET TRANSACTION READ WRITE')
        row = conn.execute('SELECT ca_studio.c1_native_sqlserver_query_create(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                           (actor, dataset_id, epoch, nonce, payload, signature)).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('DATASET_QUERY_METADATA_UNAVAILABLE')
    return row[0]


def edit(actor, dataset_id, action, *, expected_version=None, query=None):
    try:
        actor, dataset_id = (str(uuid.UUID(str(value))) for value in (actor, dataset_id))
    except (ValueError, TypeError, AttributeError):
        raise ValueError('DATASET_QUERY_INPUT_INVALID') from None
    if action == 'GET':
        command = {'action': 'GET'}
    elif action == 'UPDATE':
        if type(expected_version) is not int or expected_version < 1:
            raise ValueError('DATASET_QUERY_INPUT_INVALID')
        validate_stored_sqlserver_query(query)
        command = {'action': 'UPDATE', 'expected_version': expected_version, 'query': query}
    else:
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    payload = json.dumps(command, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    if len(payload.encode('utf8')) > 65536:
        raise ValueError('DATASET_QUERY_INPUT_INVALID')
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'studio-native-query-edit-v1|{actor}|{dataset_id}|{epoch}|{nonce}|{payload}'
    signature = hmac.new(_key(), message.encode('utf8'), hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_native_sqlserver_query_edit') as conn:
        if action == 'UPDATE': conn.execute('SET TRANSACTION READ WRITE')
        row = conn.execute('SELECT ca_studio.c1_native_sqlserver_query_edit(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s,%s)',
                           (actor, dataset_id, epoch, nonce, payload, signature)).fetchone()
    if not row or not isinstance(row[0], dict):
        raise RuntimeError('DATASET_QUERY_METADATA_UNAVAILABLE')
    return row[0]
