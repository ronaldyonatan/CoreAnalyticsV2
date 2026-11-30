import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import shutil
import unittest


ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('c1_row_access_source_guard', ROOT / 'scripts/c1_row_access_source_guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

VALID = """CREATE OR ALTER PROCEDURE studio.spDatasetRowAccessRpc @Payload nvarchar(max)
AS BEGIN
-- DATASET_ROW_ACCESS_V1 fnObjectAccessHmac256 object_access_rpc_nonce
IF @Action NOT IN ('RESOLVE','GET','SET','ENABLE','DISABLE','PIPELINE_SOURCE_STATUS') RETURN;
END;"""


class RowAccessInstallerGuardTests(unittest.TestCase):
    def test_requires_expected_gateway_and_safety_markers(self):
        guard.validate_row_access_rpc(VALID)
        for source in ('SELECT 1', VALID.replace('fnObjectAccessHmac256', 'unverified'),
                       VALID.replace("'DISABLE',", '')):
            with self.subTest(source=source), self.assertRaises(ValueError):
                guard.validate_row_access_rpc(source)

    def test_invalid_source_cannot_overwrite_installers(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for directory in ('scripts', 'data-studio-backend/row-access', 'artifacts'):
                (root / directory).mkdir(parents=True)
            for name in ('build_dataset_row_access_dev.py', 'build_dataset_row_access_trial_dev.py', 'c1_row_access_source_guard.py'):
                shutil.copyfile(ROOT / 'scripts' / name, root / 'scripts' / name)
            (root / 'data-studio-backend/row-access/schema.draft.sql').write_text('-- fixture')
            (root / 'data-studio-backend/row-access/spDatasetRowAccessRpc.sql').write_text('SELECT 1')
            paths = [root / 'artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-DRAFT-INSTALL-DEV.sql',
                     root / 'artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-TRIAL-INSTALL-DEV.sql']
            for path in paths: path.write_text('original')
            for name in ('build_dataset_row_access_dev.py', 'build_dataset_row_access_trial_dev.py'):
                result = subprocess.run([sys.executable, str(root / 'scripts' / name)], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('ROW_ACCESS_RPC_SOURCE_INVALID', result.stderr)
            self.assertEqual(['original', 'original'], [p.read_text() for p in paths])

    def test_reviewed_shaped_source_builds_both_fixture_installers(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for directory in ('scripts', 'data-studio-backend/row-access', 'artifacts'):
                (root / directory).mkdir(parents=True)
            for name in ('build_dataset_row_access_dev.py', 'build_dataset_row_access_trial_dev.py', 'c1_row_access_source_guard.py'):
                shutil.copyfile(ROOT / 'scripts' / name, root / 'scripts' / name)
            (root / 'data-studio-backend/row-access/schema.draft.sql').write_text('-- fixture')
            (root / 'data-studio-backend/row-access/spDatasetRowAccessRpc.sql').write_text(VALID)
            for name in ('build_dataset_row_access_dev.py', 'build_dataset_row_access_trial_dev.py'):
                result = subprocess.run([sys.executable, str(root / 'scripts' / name)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
            draft = (root / 'artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-DRAFT-INSTALL-DEV.sql').read_text()
            self.assertIn("''RESOLVE'',''GET'',''SET'',''PIPELINE_SOURCE_STATUS''", draft)
            self.assertNotIn("''SET'',''ENABLE'',''DISABLE''", draft)
