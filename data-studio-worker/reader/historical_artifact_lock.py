"""Cross-worker locks for immutable snapshots under validation."""
import fcntl
import os
import stat
import uuid
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def artifact_lock(root,output_id,*,exclusive=False):
    ident=str(uuid.UUID(str(output_id)))
    path=Path(root)/('lock-'+ident)
    flags=os.O_CREAT|os.O_RDWR|getattr(os,'O_NOFOLLOW',0)
    fd=os.open(path,flags,0o600)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_mode & 0o077:
            raise ValueError('VALIDATION_LOCK_INVALID')
        fcntl.flock(fd,(fcntl.LOCK_EX|fcntl.LOCK_NB) if exclusive else fcntl.LOCK_SH)
        try: yield
        finally: fcntl.flock(fd,fcntl.LOCK_UN)
    finally:
        os.close(fd)
