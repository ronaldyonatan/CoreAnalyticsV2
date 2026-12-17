import unittest

from app.services.studio_historical_window_query import bounded_sqlserver_query


class WindowQueryTests(unittest.TestCase):
    def test_bounds_full_query_without_losing_trailing_comments(self):
        query = bounded_sqlserver_query('SELECT * FROM dbo.items; -- end', 'TransactionDate', '2026-12-14', '2026-12-17')
        self.assertIn('dbo.items -- end\n)', query)
        self.assertIn("[TransactionDate] >= CONVERT(date, '2026-12-14', 23)", query)
        self.assertIn("[TransactionDate] < CONVERT(date, '2026-12-17', 23)", query)

    def test_identifier_is_quoted(self):
        query = bounded_sqlserver_query('SELECT 1 AS x', 'x] OR 1=1 --', '2026-01-01', '2026-02-01')
        self.assertIn('[x]] OR 1=1 --]', query)

    def test_rejects_invalid_dates_and_query(self):
        for start, end in [('2026-02-30', '2026-03-01'), ('2026-03-01', '2026-03-01'), ("2026-01-01'", '2026-03-01')]:
            with self.assertRaises(ValueError):
                bounded_sqlserver_query('SELECT * FROM dbo.items', 'day', start, end)
        with self.assertRaises(ValueError):
            bounded_sqlserver_query('SELECT 1; DELETE FROM dbo.items', 'day', '2026-01-01', '2026-02-01')
