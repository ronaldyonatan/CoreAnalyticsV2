"""Create a complete, reader-verified snapshot for a bounded source result.

The caller is responsible for verified source completeness, artifact locks,
publication and an atomic database generation check.
"""
import json
import os
import shutil
import uuid
from pathlib import Path

from historical_window_candidate import build_window_candidate
from parquet_reader import build_output_index


def build_window_artifact(baseline, source, root, schema, *, run_id=None, name='output', **window):
    root = Path(root)
    if not root.is_absolute() or not root.is_dir() or root.is_symlink():
        raise ValueError('WINDOW_ARTIFACT_ROOT_INVALID')
    if not isinstance(schema, dict) or schema.get('type') != 'struct' or not isinstance(schema.get('fields'), list):
        raise ValueError('WINDOW_ARTIFACT_SCHEMA_INVALID')
    run_id = str(uuid.uuid4()) if run_id is None else run_id
    if str(uuid.UUID(run_id)) != run_id:
        raise ValueError('WINDOW_RUN_INVALID')
    run = root / run_id
    os.mkdir(run, 0o700)
    try:
        result = build_window_candidate(baseline, source, run / 'output-0', **window)
        manifest = {'version': 1, 'run_id': run_id, 'outputs': [{'id': 'output', 'name': name, 'path': 'output-0', 'row_count': result['rows'], 'schema': schema}]}
        with (run / 'manifest.pending').open('x', encoding='utf-8') as stream:
            json.dump(manifest, stream, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(run / 'manifest.pending', run / 'manifest.json')
        directory = os.open(run, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        verified, _, rows = build_output_index(str(root.resolve()), run_id, 'output')
        if verified != schema or rows != result['rows']:
            raise ValueError('WINDOW_ARTIFACT_VERSION_MISMATCH')
        return {'run_id': run_id, 'output_node_id': 'output', 'row_count': rows, 'schema_json': schema, **result}
    except BaseException:
        shutil.rmtree(run)
        raise
