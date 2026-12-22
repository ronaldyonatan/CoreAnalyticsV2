"""Adapter from an authorized organization snapshot to the local analysis runtime."""
import json
import os
import subprocess
from pathlib import Path
from threading import BoundedSemaphore
from uuid import UUID

from app.routes.local_organizations import Problem

slot = BoundedSemaphore(1)


def spark_type(arrow):
    if arrow.startswith('date'):
        return 'date'
    if arrow.startswith('timestamp'):
        return 'timestamp'
    if arrow.startswith(('int', 'uint')):
        return 'long'
    return arrow


def analyze_snapshot(folder: Path, item, body):
    fields = [dict(name=f['name'], type=spark_type(f['type'])) for f in item['fields']]
    meta = dict(version=item['id'], fields=fields, total=item['row_count'])
    if 'spec' not in body:
        return meta
    if body.get('version') != meta['version']:
        raise Problem('ANALYZE_STALE', 409)
    if not isinstance(body['spec'], dict) or not meta['total']:
        raise Problem('ANALYZE_INVALID')
    if not slot.acquire(blocking=False):
        raise Problem('ANALYZE_BUSY', 429)
    try:
        # Only a server-selected immutable file crosses into the child process.
        # The reader has its own Python ABI and inherits no API credentials.
        path = folder / (UUID(item['id']).hex + '.parquet')
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as source:
            if os.fstat(source.fileno()).st_size != item['bytes']:
                raise Problem('ANALYZE_STALE', 409)
            task = json.dumps(dict(meta=meta, spec=body['spec'], fd=source.fileno())).encode()
            proc = subprocess.run(
                ['/opt/analysis/runtime/ld.so', '--library-path', '/opt/analysis/lib:/opt/analysis/runtime',
                 '/opt/analysis/bin/python3.12', '-I', '-B', '-m', 'organization_analyze'],
                pass_fds=(source.fileno(),), env={'HOME':'/tmp','OPENBLAS_NUM_THREADS':'1'},
                input=task, stdout=subprocess.PIPE, timeout=32, check=False)
        if proc.returncode == 2:
            raise Problem('ANALYZE_INVALID')
        if proc.returncode == 3:
            raise Problem('ANALYZE_LIMIT', 422)
        if proc.returncode:
            raise Problem('ANALYZE_UNAVAILABLE', 503)
        return json.loads(proc.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise Problem('ANALYZE_UNAVAILABLE', 503) from None
    finally:
        slot.release()


def saved_analysis(db, key, slug, asset, item, args):
    from psycopg.errors import InsufficientPrivilege
    from psycopg.types.json import Jsonb
    from app.services.saved_analysis import check_settings, PipelineError
    from app.routes.local_organizations import field
    from app.routes.local_organization_studio import identifier

    if not isinstance(args, dict) or len(json.dumps(args, ensure_ascii=False).encode()) > 120000:
        raise Problem('ANALYZE_INVALID')
    action = field(args, 'action')
    command = dict(action=action)
    if action not in ('save', 'list') or 'id' in args:
        if type(args.get('revision')) is not int or not 0 < args['revision'] < 2147483647:
            raise Problem('ANALYZE_INVALID')
        command.update(id=identifier(args, 'id'), revision=args['revision'])
    if action in ('grant', 'revoke'):
        command.update(user=identifier(args, 'user'))
    if isinstance(args.get('search'), str):
        command.update(search=args['search'][:120])
    meta = dict(fields=[dict(name=f['name'], type=spark_type(f['type'])) for f in item['fields']])
    try:
        if action == 'save':
            if args.get('version') != item['id']:
                raise Problem('ANALYZE_STALE', 409)
            check_settings(args.get('view'), meta)
            command.update(view=args['view'], title=field(args, 'title', 120))
        result = db.execute('SELECT ca_saas.local_analysis(%s,%s,%s,%s)',
                            (key, slug, asset, Jsonb(command))).fetchone()[0]
        if result is None:
            raise Problem('ANALYZE_CONFLICT', 409)
        if action == 'open':
            check_settings(result, meta)
        return result
    except PipelineError:
        raise Problem('ANALYZE_INVALID') from None
    except InsufficientPrivilege:
        raise Problem('ANALYZE_RECIPIENT_DENIED' if action=='grant' else 'FORBIDDEN', 403) from None
