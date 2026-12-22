import unittest
from tempfile import TemporaryDirectory

import duckdb
from dataset_health_worker import measure


class QualityChecks(unittest.TestCase):
    def test_keys_across_files_and_identical_rows(self):
        with TemporaryDirectory() as temp, duckdb.connect(':memory:') as db:
            files=[temp+'/part-0.parquet',temp+'/part-1.parquet']
            db.execute("""CREATE TABLE items ("Key" int, "Line No" int, "Date" date);
                INSERT INTO items VALUES (1,1,'2026-12-10'),(1,2,'2026-12-11'),(2,1,NULL),(NULL,1,'2026-12-11')""")
            db.execute("COPY items TO ? (FORMAT parquet)",[files[0]])
            db.execute("COPY (SELECT * FROM items WHERE \"Key\"=2 OR \"Line No\"=2) TO ? (FORMAT parquet)",[files[1]])
            self.assertEqual(measure(files,['Key'],'Date'),dict(groups=2,extra=3,null_keys=1,null_dates=2,latest='2026-12-11'))
            self.assertEqual(measure(files,['Key','Line No'],None)['extra'],2)
            self.assertEqual(measure(files,[],None)['groups'],2)
            self.assertEqual(measure(files[:1],['Key','Line No'],None)['groups'],0)
            with self.assertRaises(ValueError):
                measure(files,['Unknown'],None)
            with self.assertRaises(ValueError):
                measure(files,[],'Line No')


    def test_recommendation_checks_beyond_sample(self):
        with TemporaryDirectory() as temp, duckdb.connect(':memory:') as db:
            path=temp+'/part-0.parquet'
            db.execute("""COPY (SELECT i%4096 AS TransactionNo, i//4096 AS SequenceNo,
                        i AS Amount, CASE WHEN i<4096 THEN i END AS RecordID
                        FROM range(4097) t(i)) TO ? (FORMAT parquet)""",[path])
            for keys in ([],['TransactionNo'],['RecordID']):
                result=measure([path],keys,None,row_count=4097)
                self.assertEqual(result['reason'],'verified')
                self.assertEqual(result['suggested'],['TransactionNo','SequenceNo'])
            chosen=['SequenceNo','TransactionNo']
            self.assertEqual(measure([path],[],None,row_count=4097,refresh_keys=chosen)['suggested'],chosen)

    def test_no_false_recommendations(self):
        with TemporaryDirectory() as temp, duckdb.connect(':memory:') as db:
            for i,(sql,count,reason) in enumerate([
                ('SELECT 1 AS ID',1,'insufficient'),
                ('SELECT 1 AS ID FROM range(2)',2,'identical'),
                ('SELECT i AS Amount, 1 AS ID FROM range(4) t(i)',4,'not_found'),
                ('SELECT i AS Amount, NULL AS OrderID FROM range(4) t(i)',4,'not_found'),
            ]):
                path=temp+f'/part-{i}.parquet'
                db.execute(f'COPY ({sql}) TO ? (FORMAT parquet)',[path])
                result=measure([path],[],None,row_count=count)
                self.assertEqual((result['reason'],result['suggested']),(reason,[]))


if __name__ == '__main__':
    unittest.main()
