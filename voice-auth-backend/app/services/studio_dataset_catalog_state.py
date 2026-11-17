"""Durable catalog-only archives. Source data and SQL metadata are untouched."""
import os
import sqlite3
import uuid
from pathlib import Path
from contextlib import closing


def _path():
    path = Path(os.environ.get('STUDIO_DATASET_CATALOG_STATE_PATH') or
                Path(__file__).resolve().parents[2] / 'storage' / 'dataset-catalog.sqlite3')
    if not path.is_absolute():
        raise ValueError('DATASET_CATALOG_STATE_PATH_INVALID')
    return path


def archived_ids():
    path = _path()
    if not path.exists():
        return set()
    with closing(sqlite3.connect(path, timeout=10)) as conn:
        return {row[0] for row in conn.execute('SELECT dataset_id FROM catalog_archive')}


def archive(actor, dataset_id):
    from app.services.studio_object_access import require_access
    actor, dataset_id = str(uuid.UUID(str(actor))), str(uuid.UUID(str(dataset_id)))
    # Owner-only, verified through the existing signed metadata authority.
    require_access(actor, 'DATASET', dataset_id, 'delete')
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=10)) as conn, conn:
        conn.execute('CREATE TABLE IF NOT EXISTS catalog_archive '
                     '(dataset_id TEXT PRIMARY KEY, archived_by TEXT NOT NULL, '
                     'archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)')
        conn.execute('INSERT OR IGNORE INTO catalog_archive(dataset_id,archived_by) VALUES (?,?)',
                     (dataset_id, actor))
    return {'dataset_id': dataset_id, 'archived': True}
