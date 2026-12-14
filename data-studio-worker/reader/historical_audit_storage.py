"""Private local audit staging; database CAS decides visibility.

An ambiguous database outcome leaves the file in place for later reconciled
garbage collection. Removing an attached audit would destroy review history.
"""
import hashlib
import os
import stat
import uuid
from contextlib import contextmanager
from pathlib import Path

from historical_diff import _equal


class StagedAudit:
    def __init__(self, root):
        self.id = uuid.uuid4()
        self.path = str(root / (str(self.id) + '.parquet'))
        self.attached = False
        self.commit_started = False
        self.discard = False

    def receipt(self):
        flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
        fd = os.open(self.path, flags)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o077 or info.st_size <= 0:
                raise ValueError('VALIDATION_AUDIT_FILE_INVALID')
            digest = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        return {'audit_id': str(self.id), 'sha256': digest.hexdigest(), 'size_bytes': info.st_size}


class LocalAuditStorage:
    def __init__(self, root):
        root = Path(root)
        if not root.is_absolute() or root.is_symlink() or not root.is_dir():
            raise ValueError('VALIDATION_AUDIT_ROOT_INVALID')
        if root.stat().st_mode & 0o077:
            raise ValueError('VALIDATION_AUDIT_ROOT_NOT_PRIVATE')
        self.root = root.resolve()

    @contextmanager
    def stage(self):
        audit = StagedAudit(self.root)
        try:
            yield audit
        finally:
            # A failed/unknown commit may have succeeded on the server. Keep
            # that file until a DB-aware collector proves it is unreferenced.
            if not audit.attached and (audit.discard or not audit.commit_started):
                try:
                    os.unlink(audit.path)
                except FileNotFoundError:
                    pass

    def read_page(self, receipt, *, offset=0, limit=50, kind=None):
        """Read a receipt already authorized by the caller, never a user path."""
        import pyarrow.parquet as pq
        if type(offset) is not int or not 0 <= offset <= 10000000 or type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError('VALIDATION_PAGE_INVALID')
        if kind not in (None, 'added', 'changed', 'removed'):
            raise ValueError('VALIDATION_PAGE_INVALID')
        try:
            audit_id = uuid.UUID(str(receipt['audit_id']))
            digest_expected, size_expected = receipt['sha256'], receipt['size_bytes']
        except (ValueError, TypeError, KeyError):
            raise ValueError('VALIDATION_AUDIT_RECEIPT_INVALID') from None
        if not isinstance(digest_expected,str) or len(digest_expected)!=64 or any(c not in '0123456789abcdef' for c in digest_expected) or type(size_expected) is not int or size_expected <= 0:
            raise ValueError('VALIDATION_AUDIT_RECEIPT_INVALID')
        fd = os.open(self.root / (str(audit_id)+'.parquet'),os.O_RDONLY | getattr(os,'O_NOFOLLOW',0))
        with os.fdopen(fd,'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o077 or info.st_size != size_expected:
                raise ValueError('VALIDATION_AUDIT_FILE_INVALID')
            digest=hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024*1024),b''): digest.update(chunk)
            if digest.hexdigest()!=digest_expected: raise ValueError('VALIDATION_AUDIT_INTEGRITY_FAILED')
            stream.seek(0)
            parquet=pq.ParquetFile(stream)
            if parquet.schema_arrow.names != ['kind','previous','candidate']:
                raise ValueError('VALIDATION_AUDIT_FILE_INVALID')
            rows = []
            position = 0
            matched = 0
            for group in range(parquet.metadata.num_row_groups):
                for batch in parquet.iter_batches(batch_size=256, row_groups=[group]):
                    kinds = batch.column(0).to_pylist()
                    selected = [i for i, value in enumerate(kinds) if kind is None or value == kind]
                    if matched < offset + limit and matched + len(selected) > offset:
                        start = max(0, offset - matched)
                        end = min(len(selected), offset + limit - matched)
                        indices = selected[start:end]
                        data = batch.to_pylist()
                        rows.extend((position + i, data[i]) for i in indices)
                    matched += len(selected)
                    position += batch.num_rows
            items = []
            for index, row in rows:
                row_kind = row['kind']
                if row_kind not in ('added','removed','changed'): raise ValueError('VALIDATION_AUDIT_FILE_INVALID')
                old = None if row_kind == 'added' else row['previous']
                new = None if row_kind == 'removed' else row['candidate']
                changed = [] if old is None or new is None else [key for key in old if not _equal(old[key],new[key])]
                items.append({'kind':row_kind,'old':old,'new':new,'changed_columns':changed,'row_index':index})
            return {'items':items,'offset':offset,'limit':limit,'total':matched}
