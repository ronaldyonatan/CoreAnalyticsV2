from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
STR = r"((?:[^']|'')*)"

class TypesenseHTTPMigrationTests(unittest.TestCase):
    def test_shared_header_scanner_and_read_only_fixtures_are_embedded(self):
        sys.path.insert(0, str(ROOT/'scripts'))
        from sql_procedure_header import NORMALIZE, SELF_TESTS
        from build_typesense_http_header import generate
        migration = (ROOT/'data-studio-backend/migrations/032_TYPESENSE_INTERNAL_HTTP_TRIAL_DEV.sql').read_text()
        self.assertIn(NORMALIZE, migration)
        self.assertIn(SELF_TESTS, migration)
        self.assertNotIn("IF LEFT(@next,26)", migration)
        self.assertEqual(generate(migration), migration)
        # Self-tests temporarily use @next, then restore the actual patched RPC.
        self.assertLess(migration.index('SET @next=@ddl_patched_rpc;'), migration.index('BEGIN TRAN;'))

    def test_patch_matches_installed_031_and_current_rpc(self):
        installed = (ROOT/'data-studio-backend/migrations/031_INTEGRATION_HUB_DEV.sql').read_text()
        original = re.search(r"EXEC sys\.sp_executesql N'(CREATE OR ALTER PROCEDURE studio\.spTypesenseConnectionRpc(?:[^']|'')*)';", installed).group(1).replace("''", "'")
        migration = (ROOT/'data-studio-backend/migrations/032_TYPESENSE_INTERNAL_HTTP_TRIAL_DEV.sql').read_text()
        pairs = re.findall(r"SET @needle=N'"+STR+r"';\s*SET @replacement=N'"+STR+r"';", migration)
        self.assertEqual(len(pairs), 4)
        patched = original
        for before, after in pairs:
            before, after = before.replace("''", "'"), after.replace("''", "'")
            self.assertEqual(patched.count(before), 1)
            patched = patched.replace(before, after)
        self.assertIn("VALUES(@actor,'CONNECTION',@id,'CREATE',@actor);", patched)
        audit = (ROOT/'data-studio-backend/migrations/032C_TYPESENSE_AUDIT_FIX_DEV.sql').read_text()
        audit_pairs = re.findall(r"SET @needle=N'"+STR+r"';\s*SET @replacement=N'"+STR+r"';", audit)
        self.assertEqual(len(audit_pairs), 3)
        for before, after in audit_pairs:
            before, after = before.replace("''", "'"), after.replace("''", "'")
            self.assertEqual(patched.count(before), 1)
            patched = patched.replace(before, after)
        canonical = (ROOT/'data-studio-backend/integrations/spTypesenseConnectionRpc.sql').read_text()
        self.assertEqual(patched.strip(), canonical.strip())
        self.assertEqual(patched.count("CASE WHEN JSON_VALUE(@Payload,'$.EncryptTransport')='true' THEN 1 ELSE 0 END"), 2)
        self.assertIn("@host<>N'172.16.20.49' OR @port<>8108", patched)
        self.assertIn('BEGIN TRAN', migration)
        self.assertIn('original_definition', migration)
        self.assertIn('ROLLBACK', migration)

    def test_audit_repair_uses_existing_contract_and_preserves_security(self):
        sys.path.insert(0, str(ROOT/'scripts'))
        from build_typesense_audit_fix import generate
        migration = (ROOT/'data-studio-backend/migrations/032C_TYPESENSE_AUDIT_FIX_DEV.sql').read_text()
        self.assertEqual(migration, generate())
        self.assertIn("UPPER(definition) LIKE N'%ACTION_TYPE%'", migration)
        self.assertIn("LIKE N'%REGISTER%'", migration)
        self.assertNotIn('DROP CONSTRAINT', migration.upper())
        self.assertNotIn('ALTER TABLE', migration.upper())
        self.assertIn('original_definition', migration)
        canonical = (ROOT/'data-studio-backend/integrations/spTypesenseConnectionRpc.sql').read_text()
        self.assertIn("VALUES(@actor,'CONNECTION',@id,'REGISTER',@actor)", canonical)
        self.assertEqual(canonical.count('INSERT studio.object_access_audit'), 1)
        self.assertIn("studio.fnStudioAccessLevel(@actor,'CONNECTION',@id),0)<20", canonical)
        self.assertIn('updated_by=CONVERT', canonical)
