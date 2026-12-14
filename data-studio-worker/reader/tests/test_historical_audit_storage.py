import hashlib
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from historical_audit_storage import LocalAuditStorage


class AuditStorageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.storage = LocalAuditStorage(self.root)

    def write(self, audit):
        Path(audit.path).write_bytes(b'audit delta')
        os.chmod(audit.path, 0o600)

    def test_receipt_and_attached_file(self):
        with self.storage.stage() as audit:
            self.write(audit)
            receipt = audit.receipt()
            audit.commit_started = audit.attached = True
        self.assertEqual(receipt['sha256'],hashlib.sha256(b'audit delta').hexdigest())
        self.assertEqual(receipt['size_bytes'],11)
        self.assertTrue(Path(audit.path).exists())

    def test_stale_or_incomplete_file_removed_but_ambiguous_commit_kept(self):
        with self.storage.stage() as incomplete: self.write(incomplete)
        self.assertFalse(Path(incomplete.path).exists())
        with self.storage.stage() as stale:
            self.write(stale); stale.commit_started = stale.discard = True
        self.assertFalse(Path(stale.path).exists())
        with self.assertRaises(RuntimeError):
            with self.storage.stage() as ambiguous:
                self.write(ambiguous); ambiguous.commit_started = True
                raise RuntimeError('connection lost during commit')
        self.assertTrue(Path(ambiguous.path).exists())

    def test_non_private_root_and_symlink_file_rejected(self):
        os.chmod(self.root,0o755)
        with self.assertRaisesRegex(ValueError,'ROOT_NOT_PRIVATE'): LocalAuditStorage(self.root)
        os.chmod(self.root,0o700)
        with self.storage.stage() as audit:
            os.symlink('/etc/passwd',audit.path)
            with self.assertRaises(OSError): audit.receipt()


if __name__ == '__main__': unittest.main()
