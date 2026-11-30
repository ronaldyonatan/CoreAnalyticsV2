"""Offline guards/contract checks; no PostgreSQL connections and no writes."""
import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch, Mock

MODULE = Path(__file__).resolve().parents[1] / 'app/services/management_pg_group_candidate.py'
spec = importlib.util.spec_from_file_location('c1_group_candidate_under_test', MODULE)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class CandidateSafetyTests(unittest.TestCase):
    def test_default_is_disabled(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(mod._candidate_enabled())
            with self.assertRaises(mod.GroupCandidateDisabled):
                with mod._connection():
                    pass

    def test_production_database_never_allowed(self):
        env = {
            'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY',
            'CORE_C1_GROUP_PG_HOST': '127.0.0.1',
            'CORE_C1_GROUP_PG_DATABASE': 'coreanalytics',
            'CORE_C1_GROUP_PG_USER': 'restricted',
            'CORE_C1_GROUP_PG_PASSWORD': 'not-a-real-password',
        }
        with patch.dict(os.environ, env, clear=True):
            self.assertFalse(mod._candidate_enabled())

    def test_remote_database_never_allowed(self):
        env = {
            'CORE_C1_GROUP_CANDIDATE': 'YES_LOCAL_TEST_ONLY',
            'CORE_C1_GROUP_PG_HOST': '172.16.20.178',
            'CORE_C1_GROUP_PG_DATABASE': 'coreanalytics_c1_test',
            'CORE_C1_GROUP_PG_USER': 'restricted',
            'CORE_C1_GROUP_PG_PASSWORD': 'not-a-real-password',
        }
        with patch.dict(os.environ, env, clear=True):
            self.assertFalse(mod._candidate_enabled())

    def test_invalid_uuid_rejected(self):
        for value in ('', 'abc', '1 OR TRUE', None):
            with self.subTest(value=value), self.assertRaises(mod.GroupCandidateInvalid):
                mod._uuid(value)

    def test_ids_deduplicated_and_empty_revocation_supported(self):
        a = 'd5f4bdc4-4ffa-466c-9fe9-9b688f8b685e'
        self.assertEqual(mod._ids([a, a], kind='GROUP'), [a])
        self.assertEqual(mod._ids([], kind='MENU'), [])
        with self.assertRaises(mod.GroupCandidateInvalid):
            mod._ids('invalid', kind='MENU')

    def test_invalid_group_code_rejected(self):
        self.assertEqual(mod._group_code('group_test'), 'GROUP_TEST')
        for value in ('', 'a-b', 'a' * 51, 'a;drop table'):
            with self.subTest(value=value), self.assertRaises(mod.GroupCandidateInvalid):
                mod._group_code(value)

    def test_audit_metadata_matches_text_column(self):
        cursor = Mock()
        actor = 'd5f4bdc4-4ffa-466c-9fe9-9b688f8b685e'
        mod._audit(cursor, actor=actor, session_id=actor,
                   action='CREATE_GROUP', target=actor)
        sql, params = cursor.execute.call_args.args
        self.assertIn('%s::text', sql)
        self.assertNotIn('%s::jsonb', sql)
        self.assertEqual(params[:3], (actor, actor, 'CREATE_GROUP'))
        self.assertEqual(__import__('json').loads(params[3]), {'target_id': actor})

    def test_authorization_rejects_missing_actor_and_session(self):
        cursor = Mock()
        lock = Mock()
        missing_actor = Mock()
        missing_actor.fetchone.return_value = None
        missing_session = Mock()
        missing_session.fetchone.return_value = None
        cursor.execute.side_effect = [lock, missing_actor, missing_session]
        actor = 'd5f4bdc4-4ffa-466c-9fe9-9b688f8b685e'
        with self.assertRaises(mod.GroupCandidateDenied):
            mod._authorize(cursor, actor, actor)
        self.assertIn('pg_advisory_xact_lock(',
                      cursor.execute.call_args_list[0].args[0])
        self.assertEqual(cursor.execute.call_args_list[0].args[1], (130014, 1))

    def test_all_write_methods_stay_dormant(self):
        uid = 'd5f4bdc4-4ffa-466c-9fe9-9b688f8b685e'
        with patch.dict(os.environ, {}, clear=True):
            methods = [
                lambda: mod.pg_group_candidate.create_group(group_code='TEST', group_name='Test', actor_id=uid, session_id=uid),
                lambda: mod.pg_group_candidate.update_group(group_id=uid, group_name='Test', actor_id=uid, session_id=uid),
                lambda: mod.pg_group_candidate.set_group_active(group_id=uid, is_active=True, actor_id=uid, session_id=uid),
                lambda: mod.pg_group_candidate.save_user_groups(user_id=uid, group_ids=[], actor_id=uid, session_id=uid),
                lambda: mod.pg_group_candidate.save_group_menus(group_id=uid, menu_ids=[], actor_id=uid, session_id=uid),
            ]
            for method in methods:
                with self.assertRaises(mod.GroupCandidateDisabled):
                    method()


if __name__ == '__main__':
    unittest.main()
