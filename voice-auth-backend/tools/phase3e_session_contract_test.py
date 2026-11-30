"""Offline contract test; does not connect to PostgreSQL or start Flask."""
import ast
import json
import pathlib
import unittest
from typing import Any, Dict, Optional

BASE = pathlib.Path(__file__).resolve().parents[1] / "app" / "services"


def load_normalizer():
    source = ast.parse((BASE / "auth_service.py").read_text(encoding="utf-8"))
    names = {"_first_data_row", "_json_object_list", "normalize_user_access_response"}
    selected = [node for node in source.body if isinstance(node, ast.FunctionDef) and node.name in names]
    assert len(selected) == 3
    namespace = {"Any": Any, "Dict": Dict, "Optional": Optional, "json": json}
    exec(compile(ast.Module(body=selected, type_ignores=[]), "auth_service.py", "exec"), namespace)
    return namespace["normalize_user_access_response"]


class ContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.normalizer = staticmethod(load_normalizer())

    def test_pg_envelope(self):
        response = {"data": [{"success": True, "groups_json": '[{"group_code":"ADMIN"}]',
                              "menus_json": '[{"route_key":"company_performance"}]'}]}
        result = self.normalizer(response)
        self.assertEqual(len(result["groups"]), 1)
        self.assertEqual(result["menus"][0]["route_key"], "company_performance")

    def test_empty_grants_valid(self):
        result = self.normalizer({"data": [{"success": True, "groups_json": "[]", "menus_json": "[]"}]})
        self.assertEqual(result, {"groups": [], "menus": []})

    def test_missing_grants_fail_closed(self):
        with self.assertRaises(RuntimeError):
            self.normalizer({"data": [{"success": True}]})

    def test_malformed_json_fail_closed(self):
        with self.assertRaises(RuntimeError):
            self.normalizer({"data": [{"success": True, "groups_json": "bad", "menus_json": "[]"}]})

    def test_explicit_rejection(self):
        with self.assertRaises(RuntimeError):
            self.normalizer({"data": [{"success": False, "groups_json": "[]", "menus_json": "[]"}]})

    def test_session_payload_has_normalized_access(self):
        source = ast.parse((BASE / "auth_api.py").read_text(encoding="utf-8"))
        func = next(n for n in source.body if isinstance(n, ast.FunctionDef) and n.name == "session_status")
        keys = [node.value for node in ast.walk(func) if isinstance(node, ast.Constant) and isinstance(node.value, str)]
        self.assertIn("access", keys)
        self.assertIn("access_raw", keys)
        self.assertIn("SESSION_VALID", keys)


if __name__ == "__main__":
    unittest.main(verbosity=2)
