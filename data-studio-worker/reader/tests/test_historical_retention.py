import json
import os
import unittest
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from historical_artifact_lock import artifact_lock
from historical_retention import remove_superseded


class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.locks=self.root/'locks';self.locks.mkdir(mode=0o700)
        self.run_id=str(uuid.uuid4());self.output_id=str(uuid.uuid4());self.run=self.root/self.run_id;self.run.mkdir()
        self.output=self.run/'output-0';self.output.mkdir();(self.output/'_SUCCESS').touch();(self.output/'part-0.parquet').write_bytes(b'test')
        (self.run/'manifest.json').write_text(json.dumps({'version':1,'run_id':self.run_id,'outputs':[{'id':'output','path':'output-0'}]}))
    def retire(self): remove_superseded(self.root,self.locks,self.run_id,self.output_id)
    def test_removes_only_output_and_retains_metadata(self):
        self.retire();self.assertFalse(self.output.exists());self.assertTrue((self.run/'manifest.json').exists())
        self.retire()  # crash recovery is idempotent
    def test_shared_reader_lock_prevents_removal(self):
        with artifact_lock(self.locks,self.output_id):
            with self.assertRaises(BlockingIOError): self.retire()
        self.assertTrue(self.output.exists())
        self.retire();self.assertFalse(self.output.exists())
    def test_rejects_symlink_and_wrong_manifest(self):
        os.symlink('/etc/passwd',self.output/'evil')
        with self.assertRaisesRegex(ValueError,'RETIRE_PATH_INVALID'): self.retire()
        self.assertTrue(self.output.exists())
        (self.output/'evil').unlink()
        (self.run/'manifest.json').write_text(json.dumps({'version':1,'run_id':self.run_id,'outputs':[{'id':'output','path':'../bad'}]}))
        with self.assertRaisesRegex(ValueError,'RETIRE_MANIFEST_INVALID'): self.retire()
        self.assertTrue(self.output.exists())
    def test_recovers_after_rename(self):
        quarantine=self.run/('.retired-'+self.output_id)
        self.output.rename(quarantine);self.retire();self.assertFalse(quarantine.exists())


if __name__=='__main__':unittest.main()
