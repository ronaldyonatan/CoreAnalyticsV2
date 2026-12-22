"""Atomic, requester-scoped row counts for the native batch canvas."""
import json
import os
import tempfile
import uuid

from pyspark import StorageLevel


class BatchProgress:
    def __init__(self, root, run_id, actor):
        self.actor = str(uuid.UUID(actor))
        # Shared API reads only this tenant's progress files, never its Parquet volume.
        if (root / '.progress').is_dir() and not (root / '.progress').is_symlink():
            root = root / '.progress'
        self.root = root
        self.path = root / f'.flow-{run_id}.json'
        self.nodes = {}

    def __call__(self, node, phase, counts=None):
        self.nodes[node] = {'phase': phase, 'rows': counts or {}}
        try:
            with tempfile.NamedTemporaryFile(mode='w', dir=self.root, prefix='.flow-pending-',
                                             encoding='utf-8', delete=False) as stream:
                temporary = stream.name
                os.fchmod(stream.fileno(), 0o644)
                json.dump({'actor': self.actor, 'nodes': self.nodes}, stream)
            os.replace(temporary, self.path)
        except OSError:
            # Losing metrics should never turn a valid ETL run into a failure.
            return
        finally:
            if 'temporary' in locals():
                try:
                    os.unlink(temporary)
                except OSError:
                    pass

    def materialize(self, node, frames):
        # Cache transformed rows before counting so downstream Spark actions
        # reuse the same evaluated rows instead of rerunning the transforms.
        counts = {}
        for port, frame in frames.items():
            frame.persist(StorageLevel.DISK_ONLY)
            counts[port] = frame.count()
        self(node, 'COMPLETE', counts)
