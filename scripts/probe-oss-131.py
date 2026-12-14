"""Run inside the validation worker before changing the production database."""
import os
import uuid

import psycopg
from historical_validation_main import oss_configuration
from oss_parquet_storage import configured_storage


def check():
    store = configured_storage()
    options, root, audits = oss_configuration(os.environ, store)
    with psycopg.connect(**options) as conn:
        row = conn.execute("SELECT current_database(),current_user,session_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user").fetchone()
        if row != ('coreanalytics', 'coreanalytics_pipeline_worker', 'coreanalytics_pipeline_worker', False, False):
            raise RuntimeError('WORKER_ROLE_INVALID')
    for folder in (root, audits.root):
        if not os.access(folder, os.W_OK):
            raise RuntimeError('SCRATCH_NOT_WRITABLE')
    run = str(uuid.uuid4())
    name = 'audit.parquet'
    data = b'CoreAnalytics 1.3.1 OSS synthetic probe'
    store._put(run, name, data, len(data))
    try:
        body = store._get(run, name)
        try:
            if b''.join(body.iter_bytes()) != data:
                raise RuntimeError('OSS_PROBE_MISMATCH')
        finally:
            body.close()
    finally:
        store.client.delete_object(store.sdk.DeleteObjectRequest(bucket=store.bucket,key=store._key(run,name)))
    print('PostgreSQL TLS dan OSS baca, tulis, hapus objek uji OK')


try:
    check()
except Exception as error:
    raise SystemExit('Pemeriksaan worker gagal sebelum migrasi. Periksa akses OSS, TLS, dan role worker (' + type(error).__name__ + ').') from None
