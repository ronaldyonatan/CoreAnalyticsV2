import json
import os
import subprocess
import unittest
from unittest.mock import patch
from uuid import UUID

import pyodbc
from app.connectors.sqlserver import SqlServerTarget
from app.services import studio_native_query_policy as policy
from app.services.studio_native_sqlserver_preview import preview, preview_error_code


class SQLPreviewDiagnostics(unittest.TestCase):
    target = SqlServerTarget('fixture', 1433, 'fixture', 'reader', 'fixture')

    def test_driver_categories_are_sanitized(self):
        for number, code in ((229, 'PERMISSION_DENIED'), (207, 'COLUMN_NOT_FOUND'),
                             (208, 'OBJECT_NOT_FOUND'), (209, 'COLUMN_AMBIGUOUS'),
                             (102, 'SYNTAX_ERROR')):
            error = pyodbc.ProgrammingError('42000', f'private data ({number}) (SQLExecDirectW)')
            self.assertEqual(preview_error_code(error), 'QUERY_SQL_' + code)
        self.assertEqual(preview_error_code(pyodbc.Error('HYT00', 'secret')), 'QUERY_PREVIEW_TIMEOUT')
        self.assertEqual(preview_error_code(RuntimeError('secret')), 'QUERY_PREVIEW_UNAVAILABLE')

    @patch('app.services.studio_native_sqlserver_preview.subprocess.run')
    def test_preview_forwards_only_fixed_codes(self, run):
        run.return_value.returncode = 0
        for value, expected in [('QUERY_SQL_PERMISSION_DENIED', 'QUERY_SQL_PERMISSION_DENIED'),
                                ('secret', 'QUERY_PREVIEW_UNAVAILABLE'), ([], 'QUERY_PREVIEW_UNAVAILABLE')]:
            run.return_value.stdout = json.dumps({'success':False, 'code':value, 'detail':'secret'}).encode()
            with self.assertRaisesRegex(ValueError, '^'+expected+'$'):
                preview(self.target,'SELECT 1')
        run.side_effect = subprocess.TimeoutExpired('fixture',40)
        with self.assertRaisesRegex(ValueError, '^QUERY_PREVIEW_TIMEOUT$'):
            preview(self.target,'SELECT 1')

    @patch.dict(os.environ, {'STUDIO_DATASET_QUERY_CONNECTION_ID':str(UUID(int=1))}, clear=True)
    @patch.object(policy, 'POLICY')
    def test_approved_logins_are_separate_and_tenant_fenced(self, file):
        first, second = str(UUID(int=1)), str(UUID(int=2))
        file.read_text.return_value = json.dumps({first:'change', second:'reader'})
        self.assertEqual(policy.approved_connections(), {first:None,second:'reader'})
        with patch.dict(os.environ, {'STUDIO_SLOT':'tenant'}):
            self.assertEqual(policy.approved_connections(), {})
        for value in ('{}','bad', '[]', '{"*":"reader"}', json.dumps({second:'sa'})):
            file.read_text.return_value = value
            self.assertEqual(policy.approved_connections(), {first:None})


if __name__ == '__main__':
    unittest.main()
