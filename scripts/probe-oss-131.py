"""Run inside the validation worker before changing the production database."""
import os
import re
import sys
import uuid


def report(stage, error):
    # Never print exception messages, request URLs, headers or credentials.
    cause = error.__context__ or error
    detail = cause.unwrap() if callable(getattr(cause, 'unwrap', None)) else cause
    parts = [type(error).__name__]
    for field in ('status_code', 'code', 'request_id', 'sqlstate'):
        value = getattr(detail, field, None)
        if value and re.fullmatch(r'[A-Za-z0-9_.-]{1,96}', str(value)):
            parts.append(f'{field}={value}')
    print(f'{stage} gagal ({" ".join(parts)}).', file=sys.stderr, flush=True)


def probe_object(store, kind, name):
    run = str(uuid.uuid4())
    data = b'CoreAnalytics 1.3.1 OSS synthetic probe'
    try:
        store._put(run, name, data, len(data))
    except Exception as error:
        report(f'OSS {kind} PutObject', error)
        return 'failed'

    # Only clean up a unique object we successfully created. A cleanup
    # exception must not hide an earlier read or integrity error.
    result = 'ok'
    try:
        body = store._get(run, name)
        try:
            if b''.join(body.iter_bytes()) != data:
                print(f'OSS {kind} isi objek uji berbeda.', file=sys.stderr)
                result = 'failed'
        finally:
            body.close()
    except Exception as error:
        report(f'OSS {kind} GetObject', error)
        result = 'failed'

    try:
        store.client.delete_object(store.sdk.DeleteObjectRequest(
            bucket=store.bucket, key=store._key(run, name)))
    except Exception as error:
        report(f'OSS {kind} DeleteObject', error)
        print(f'Periksa objek sintetis di bawah prefix Parquet {run}/{name} ({len(data)} byte).',
              file=sys.stderr)
        if isinstance(error, store.sdk.exceptions.OperationError):
            detail = error.unwrap()
            if (result == 'ok' and isinstance(detail, store.sdk.exceptions.ServiceError)
                    and detail.status_code == 403 and detail.code == 'AccessDenied'):
                return 'delete-denied'
        return 'failed'
    return result


def probe_storage(store):
    audit = probe_object(store, 'audit', 'audit.parquet')
    if audit == 'failed':
        return 'failed'
    print('OSS audit baca dan tulis OK.', file=sys.stderr)
    # Audits are retained. Retirement deletes only part files of a superseded
    # dataset, which can have a different RAM policy from audit.parquet.
    return probe_object(store, 'kandidat', f'{uuid.uuid4()}/output-0/part-probe.parquet')


def check():
    import psycopg
    from historical_validation_main import oss_configuration
    from oss_parquet_storage import configured_storage

    stage = 'Konfigurasi worker OSS'
    try:
        store = configured_storage()
        options, root, audits = oss_configuration(os.environ, store)
        stage = 'PostgreSQL TLS dan role worker'
        with psycopg.connect(**options) as conn:
            row = conn.execute("SELECT current_database(),current_user,session_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user").fetchone()
            if row != ('coreanalytics', 'coreanalytics_pipeline_worker', 'coreanalytics_pipeline_worker', False, False):
                raise RuntimeError('WORKER_ROLE_INVALID')
        stage = 'Izin tulis direktori sementara'
        for folder in (root, audits.root):
            if not os.access(folder, os.W_OK):
                raise RuntimeError('SCRATCH_NOT_WRITABLE')
        print('PostgreSQL TLS, role worker, dan direktori sementara OK.', file=sys.stderr)
        stage = 'Uji objek OSS'
        return probe_storage(store)
    except Exception as error:
        report(stage, error)
        return 'failed'


if __name__ == '__main__':
    result = check()
    if result not in ('ok', 'delete-denied'):
        raise SystemExit('Pemeriksaan worker gagal sebelum migrasi.')
    print('CA131_OSS=' + result)
