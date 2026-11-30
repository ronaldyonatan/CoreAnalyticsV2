"""Offline tests for real C1 test verifier; no PostgreSQL or BEAM calls."""
import hashlib
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from app.services import management_pg_group_candidate as candidate
from app.services.management_pg_group_test_session_verifier import verify_pg_test_session

TOKEN = 'AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf01'
ACTOR = '11111111-1111-4111-8111-111111111111'
SESSION = '22222222-2222-4222-8222-222222222222'


class FakeCursor:
    def __init__(self, records):
        self.records = records

    def fetchall(self):
        return self.records


class FakeConnection:
    def __init__(self, records):
        self.records = records
        self.sql = ''
        self.params = ()

    def execute(self, sql, params):
        self.sql, self.params = sql, params
        return FakeCursor(self.records)


class VerifierTests(unittest.TestCase):
    def setUp(self):
        self.row = {'user_id': ACTOR, 'session_id': SESSION}
        self.conn = FakeConnection([self.row])
        self.connections = 0

        @contextmanager
        def connector():
            self.connections += 1
            yield self.conn

        p = patch.object(candidate, '_connection', connector)
        p.start()
        self.addCleanup(p.stop)

    def test_accept_valid_pg_cookie_using_raw_token_digest(self):
        result = verify_pg_test_session('pg.' + TOKEN)
        self.assertEqual(result, {'database': 'coreanalytics_c1_test', **self.row})
        self.assertEqual(self.conn.params, (hashlib.sha256(TOKEN.encode('ascii')).hexdigest(),))
        self.assertIn("s.auth_method='PASSWORD'", self.conn.sql)
        self.assertIn('s.revoked_at IS NULL', self.conn.sql)
        self.assertIn('u.is_active AND NOT u.is_locked', self.conn.sql)
        self.assertIn('LIMIT 2', self.conn.sql)
        self.assertEqual(self.connections, 1)

    def test_reject_beam_and_invalid_token_before_database(self):
        for value in ('beam-value', 'pg.', 'pg.short', 'pg.x' * 200, 'pg.'+'a'*64+'!'):
            with self.subTest(value=value[:15]):
                self.assertIsNone(verify_pg_test_session(value))
        self.assertEqual(self.connections, 0)

    def test_unknown_or_revoked_session_is_denied(self):
        self.conn.records = []
        self.assertIsNone(verify_pg_test_session('pg.' + TOKEN))

    def test_duplicate_digest_fails_closed(self):
        self.conn.records = [self.row, self.row]
        self.assertIsNone(verify_pg_test_session('pg.' + TOKEN))

    def test_missing_identity_fails_closed(self):
        self.conn.records = [{'user_id': ACTOR, 'session_id': None}]
        self.assertIsNone(verify_pg_test_session('pg.' + TOKEN))

    def test_connection_failure_propagates_for_http_503(self):
        @contextmanager
        def broken_connection():
            raise ConnectionError('test DB unavailable')
            yield

        with patch.object(candidate, '_connection', broken_connection):
            with self.assertRaises(ConnectionError):
                verify_pg_test_session('pg.' + TOKEN)


if __name__ == '__main__':
    unittest.main()
