"""Test pre-publication checks with disposable files and the database-size result stubbed."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, patch
from uuid import uuid4
from pool_worker import StorageGuard


def write(root):
    path = root / str(uuid4())
    path.mkdir()
    (path/'manifest.json').write_text(json.dumps({'run_id':path.name}))
    (path/'part.parquet').write_bytes(os.urandom(65536))
    return path


with TemporaryDirectory() as work, patch.dict(os.environ,CA_QUOTA_BYTES='1'), patch('pool_worker.check_binding'):
    root,audit = Path(work)/'parquet',Path(work)/'audit'
    root.mkdir()
    audit.mkdir()
    prior = write(root)
    old = (prior/'part.parquet').read_bytes()
    connect=MagicMock()
    connect.return_value.__enter__.return_value.execute.return_value.fetchone.return_value=(1024**2,)
    guard=StorageGuard(root,audit,connect)
    with guard.writer():
        guard.limit = guard.usage()+4096
        guard.check()
        oversized = write(root)
        try:
            guard.check(oversized.name)
            raise AssertionError('Oversized snapshot accepted')
        except ValueError as error:
            assert str(error)=='STORAGE_QUOTA'
        assert not oversized.exists() and (prior/'part.parquet').read_bytes()==old
        print('PASS oversized unpublished snapshot removed, previous file byte-for-byte unchanged')
        scratch = write(root)
        run = write(root)
        guard.limit = guard.usage(str(scratch))
        guard.check(run.name,scratch=scratch)
        assert run.exists()
        (audit/'pending.parquet').write_bytes(os.urandom(32768))
        try:
            guard.check(audit=True,scratch=scratch)
            raise AssertionError('Oversized audit accepted')
        except ValueError as error:
            assert str(error)=='STORAGE_QUOTA'
        assert run.exists() and (prior/'part.parquet').read_bytes()==old
        print('PASS exact limit, temporary window excluded, audit overage denied')
