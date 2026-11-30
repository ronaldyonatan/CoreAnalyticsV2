"""Offline patcher contract checks: no Flask or database needed."""
import ast
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('c1_route_patcher', ROOT / 'tools' / 'apply_c1_group_route_test_patch.py')
PATCHER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PATCHER)


class PatchContract(unittest.TestCase):
    def sample(self):
        blocks = []
        for method, op in zip(PATCHER.ROUTE_FUNCS, PATCHER.CALLS):
            blocks.append('def ' + method + '():\n'
                          '    try:\n'
                          '        row = core_api.' + op + '(group_id="g")\n'
                          '    except Exception as exc:\n'
                          '        return str(exc)\n\n')
        return ('from flask import Blueprint\n'
                'management_bp = Blueprint("management", __name__)\n'
                '@management_bp.before_request\n'
                'def _guard_pg_management():\n'
                '    # Fail closed if PG preview is explicitly requested but misconfigured.\n'
                '    return None\n\n' + '\n'.join(blocks))

    def test_patch_compiles_and_replaces_five_calls(self):
        original = self.sample()
        result = PATCHER.patch(original)
        ast.parse(result)
        self.assertEqual(result.count('_c1_group_route_call("'), 5)
        self.assertEqual(result.count('if _c1_group_test_requested():\n        return _c1_group_test_guard()'), 1)
        for op in PATCHER.CALLS:
            self.assertNotIn(f'core_api.{op}(', result)
        self.assertIn('return getattr(core_api, method)(**kwargs)', result)

    def test_rejects_repeat_patch(self):
        result = PATCHER.patch(self.sample())
        with self.assertRaisesRegex(ValueError, 'already present'):
            PATCHER.patch(result)

    def test_rejects_missing_route_call(self):
        bad = self.sample().replace('core_api.save_group_menus(', 'other.save_group_menus(')
        with self.assertRaisesRegex(ValueError, 'Expected exactly one'):
            PATCHER.patch(bad)

    def test_rejects_unexpected_before_request(self):
        bad = self.sample().replace('    # Fail closed if PG preview is explicitly requested but misconfigured.\n', '')
        with self.assertRaisesRegex(ValueError, 'Guard body differs'):
            PATCHER.patch(bad)

    def test_rejects_missing_endpoint(self):
        bad = self.sample().replace('def set_group_status():', 'def renamed():')
        with self.assertRaisesRegex(ValueError, 'Missing one'):
            PATCHER.patch(bad)


if __name__ == '__main__':
    unittest.main()
