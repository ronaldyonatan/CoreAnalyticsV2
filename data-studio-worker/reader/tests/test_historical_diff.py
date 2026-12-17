import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq
from historical_diff import compare_historical


class HistoricalDiffTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.old, self.new = self.root / 'old', self.root / 'new'
        self.old.mkdir(); self.new.mkdir()

    def write(self, folder, rows):
        schema = pa.schema([('source', pa.string()), ('id', pa.int64()), ('day', pa.date32()), ('amount', pa.int64())])
        pq.write_table(pa.Table.from_pylist(rows, schema=schema), folder / 'part-00000.parquet')
        (folder / '_SUCCESS').touch()

    def compare(self):
        return compare_historical(self.old, self.new, ['source', 'id'], 'day', '2026-12-10')

    def test_historical_changes_additions_and_removals_not_today(self):
        day = date(2026, 12, 9); today = date(2026, 12, 10)
        self.write(self.old, [{'source':'A','id':1,'day':day,'amount':100}, {'source':'A','id':2,'day':day,'amount':50}, {'source':'A','id':4,'day':today,'amount':1}])
        self.write(self.new, [{'source':'A','id':1,'day':day,'amount':130}, {'source':'B','id':2,'day':day,'amount':20}, {'source':'A','id':4,'day':today,'amount':2}, {'source':'A','id':5,'day':today,'amount':3}])
        result = self.compare()
        self.assertEqual(result['counts'], {'changed':1,'removed':1,'added':1})
        changed = next(item for item in result['items'] if item['kind'] == 'changed')
        self.assertEqual(changed['changed_columns'], ['amount'])
        self.assertEqual((changed['old']['amount'], changed['new']['amount']), (100,130))

    def test_duplicate_key_and_null_date_fail_closed(self):
        row = {'source':'A','id':1,'day':date(2026,12,9),'amount':100}
        self.write(self.old,[row]);self.write(self.new,[row,row])
        with self.assertRaisesRegex(ValueError,'VALIDATION_DUPLICATE_KEY'): self.compare()
        self.write(self.new,[{**row,'day':None}])
        with self.assertRaisesRegex(ValueError,'VALIDATION_NULL_KEY_OR_DATE'): self.compare()

    def test_incomplete_snapshot_never_becomes_deletions(self):
        self.write(self.old,[{'source':'A','id':1,'day':date(2026,12,9),'amount':100}])
        with self.assertRaisesRegex(ValueError,'VALIDATION_SNAPSHOT_INCOMPLETE'): self.compare()

    def test_sources_with_same_id_stay_independent_and_pagination_is_stable(self):
        day = date(2026, 12, 9)
        self.write(self.old, [{'source':'A','id':1,'day':day,'amount':1}, {'source':'B','id':1,'day':day,'amount':2}])
        self.write(self.new, [{'source':'A','id':1,'day':day,'amount':3}, {'source':'B','id':1,'day':day,'amount':4}])
        first = compare_historical(self.old, self.new, ['source','id'], 'day', '2026-12-10', limit=1, offset=0)
        second = compare_historical(self.old, self.new, ['source','id'], 'day', '2026-12-10', limit=1, offset=1)
        self.assertEqual(first['counts']['changed'], 2)
        self.assertEqual((first['items'][0]['old']['source'], second['items'][0]['old']['source']), ('A','B'))

    def test_schema_change_cannot_be_misidentified_as_deletions(self):
        row = {'source':'A','id':1,'day':date(2026,12,9),'amount':1}
        self.write(self.old,[row]); self.write(self.new,[row])
        pq.write_table(pa.table({'source':['A'], 'id':[1], 'day':[date(2026,12,9)], 'amount':['1']}), self.new/'part-00000.parquet')
        with self.assertRaisesRegex(ValueError,'VALIDATION_SCHEMA_CHANGED'): self.compare()

    def test_new_candidate_compares_to_approved_not_unreviewed(self):
        day = date(2026, 12, 9)
        base = {'source':'A','id':1,'day':day,'amount':100}
        self.write(self.old,[base]); self.write(self.new,[{**base,'amount':120}])
        first = self.compare()['items'][0]
        self.assertEqual((first['old']['amount'], first['new']['amount']), (100,120))
        self.write(self.new,[{**base,'amount':130}])
        second = self.compare()['items'][0]
        self.assertEqual((second['old']['amount'], second['new']['amount']), (100,130))
        self.write(self.new,[base])
        self.assertEqual(self.compare()['counts'], {'added':0,'removed':0,'changed':0})

    def test_unchanged_nan_is_not_reported_as_a_changed_column(self):
        schema = pa.schema([('id', pa.int64()), ('day', pa.date32()), ('reading', pa.float64()), ('amount', pa.int64())])
        for folder, amount in ((self.old,1),(self.new,2)):
            pq.write_table(pa.Table.from_pylist([{'id':1,'day':date(2026,12,9),'reading':float('nan'),'amount':amount}],schema=schema),folder/'part-00000.parquet')
            (folder/'_SUCCESS').touch()
        result=compare_historical(self.old,self.new,['id'],'day','2026-12-10')
        self.assertEqual(result['items'][0]['changed_columns'], ['amount'])

    def test_moved_date_is_historical_if_either_side_is_historical(self):
        self.write(self.old,[{'source':'A','id':1,'day':date(2026,12,9),'amount':100}])
        self.write(self.new,[{'source':'A','id':1,'day':date(2026,12,10),'amount':100}])
        self.assertEqual(self.compare()['counts']['changed'],1)

    def test_private_audit_delta_preserves_before_after_without_current_day(self):
        day = date(2026,12,9)
        self.write(self.old,[{'source':'A','id':1,'day':day,'amount':100}, {'source':'A','id':2,'day':day,'amount':9}])
        self.write(self.new,[{'source':'A','id':1,'day':day,'amount':130}, {'source':'B','id':3,'day':day,'amount':20}])
        audit = self.root / 'delta.parquet'
        result = compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',audit_path=audit)
        rows = pq.read_table(audit).to_pylist()
        self.assertEqual(len(rows),sum(result['counts'].values()))
        changed = next(row for row in rows if row['kind'] == 'changed')
        self.assertEqual((changed['previous']['amount'],changed['candidate']['amount']),(100,130))
        self.assertEqual(audit.stat().st_mode & 0o777,0o600)

    def test_failed_validation_does_not_publish_audit(self):
        row = {'source':'A','id':1,'day':date(2026,12,9),'amount':100}
        self.write(self.old,[row]); self.write(self.new,[row,row])
        audit = self.root / 'delta.parquet'
        with self.assertRaisesRegex(ValueError,'VALIDATION_DUPLICATE_KEY'):
            compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',audit_path=audit)
        self.assertFalse(audit.exists())

    def test_empty_audit_still_has_readable_schema(self):
        row = {'source':'A','id':1,'day':date(2026,12,9),'amount':100}
        self.write(self.old,[row]); self.write(self.new,[row])
        audit = self.root / 'delta.parquet'
        result = compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',audit_path=audit)
        self.assertEqual(result['counts'],{'added':0,'removed':0,'changed':0})
        table = pq.read_table(audit)
        self.assertEqual(table.num_rows,0)
        self.assertEqual(table.column_names,['kind','previous','candidate'])

    def test_review_snapshot_preserves_history_and_publishes_current_data(self):
        past=date(2026,12,9);today=date(2026,12,10)
        def row(i,day,amount): return {'source':'A','id':i,'day':day,'amount':amount}
        self.write(self.old,[row(1,past,10),row(2,past,20),row(4,today,40),row(5,today,50),row(7,today,70)])
        self.write(self.new,[row(1,past,11),row(3,past,30),row(4,today,41),row(6,today,60),row(7,past,71)])
        review=self.root/'review'
        result=compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',review_path=review)
        # The worker reads an audit delta and skips the sample query. The
        # protected output must match the independent direct comparison.
        fast=self.root/'from-audit'
        metadata=compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',
            review_path=fast,audit_path=self.root/'audit.parquet',include_items=False)
        self.assertEqual(metadata['counts'],result['counts'])
        self.assertEqual(metadata['items'],[])
        def sorted_rows(folder):
            return sorted(pq.read_table(folder/'part-00000.parquet').to_pylist(),key=lambda r:r['id'])
        self.assertEqual(sorted_rows(review),sorted_rows(fast))
        rows={r['id']:r for r in pq.read_table(review/'part-00000.parquet').to_pylist()}
        self.assertEqual(set(rows),{1,2,4,6,7})
        self.assertEqual({key:rows[key]['amount'] for key in rows},{1:10,2:20,4:41,6:60,7:70})
        self.assertEqual(result['counts'],{'added':1,'removed':1,'changed':2})
        self.assertTrue((review/'_SUCCESS').is_file())

    def test_invalid_key_never_publishes_review_snapshot(self):
        row={'source':'A','id':1,'day':date(2026,12,9),'amount':1}
        self.write(self.old,[row]);self.write(self.new,[row,row]);review=self.root/'review'
        with self.assertRaisesRegex(ValueError,'VALIDATION_DUPLICATE_KEY'):
            compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',review_path=review)
        self.assertFalse(review.exists())

    def test_latest_candidate_is_compared_to_reviewed_history_without_losing_new_rows(self):
        past=date(2026,12,9);today=date(2026,12,10)
        def row(i,day,amount): return {'source':'A','id':i,'day':day,'amount':amount}
        self.write(self.old,[row(1,past,100)])
        self.write(self.new,[row(1,past,120),row(2,today,10)])
        first=self.root/'review1'
        compare_historical(self.old,self.new,['source','id'],'day','2026-12-10',review_path=first)
        self.write(self.new,[row(1,past,130),row(2,today,11),row(3,today,30)])
        second=self.root/'review2'
        result=compare_historical(first,self.new,['source','id'],'day','2026-12-10',review_path=second)
        changed=result['items'][0]
        self.assertEqual((changed['old']['amount'],changed['new']['amount']),(100,130))
        rows={r['id']:r['amount'] for r in pq.read_table(second/'part-00000.parquet').to_pylist()}
        self.assertEqual(rows,{1:100,2:11,3:30})


if __name__ == '__main__': unittest.main()
