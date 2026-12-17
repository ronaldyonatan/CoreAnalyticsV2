import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import pyarrow as pa
import pyarrow.parquet as pq
from historical_window_candidate import build_window_candidate
from historical_diff import compare_historical
from historical_review_artifact import build_review_artifact
from historical_audit_storage import LocalAuditStorage
from historical_window_artifact import build_window_artifact
from parquet_reader import read_page

SCHEMA=pa.schema([('site',pa.string()),('id',pa.int64()),('day',pa.date32()),('amount',pa.int64())])
class WindowCandidateTests(unittest.TestCase):
 def setUp(self):
  self.tmp=TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
 def make(self,name,rows,schema=SCHEMA):
  path=self.root/name;path.mkdir();pq.write_table(pa.Table.from_pylist(rows,schema=schema),path/'part-00000.parquet');(path/'_SUCCESS').touch();return path
 def build(self,old,new,**opts):
  return build_window_candidate(old,new,self.root/'candidate',keys=['site','id'],date_column='day',start='2026-12-14',end_exclusive='2026-12-17',source_complete=True,**opts)
 def test_complete_candidate_retains_history_and_replaces_window(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10},{'site':'A','id':2,'day':date(2026,12,14),'amount':20},{'site':'A','id':3,'day':date(2026,12,15),'amount':30}])
  new=self.make('new',[{'site':'A','id':2,'day':date(2026,12,14),'amount':22},{'site':'A','id':3,'day':date(2026,12,15),'amount':30},{'site':'A','id':4,'day':date(2026,12,16),'amount':40}]);result=self.build(old,new)
  data=pq.read_table(self.root/'candidate'/'part-00000.parquet').to_pylist();self.assertEqual({x['id']:x['amount'] for x in data},{1:10,2:22,3:30,4:40});self.assertEqual(result['rows'],4)
  self.assertEqual(compare_historical(old,self.root/'candidate',['site','id'],'day','2026-12-14')['counts'],{'added':0,'removed':0,'changed':0})
 def test_new_data_published_while_previous_historical_changes_remain_pending(self):
  def row(i,day,amount):
   return {'site':'A','id':i,'day':date(2026,12,day),'amount':amount}
  old=self.make('approved',[row(1,12,10),row(2,13,20),row(3,15,30)])
  pending=self.make('pending',[row(1,12,99),row(4,13,40),row(3,15,30)])
  source=self.make('source',[row(3,15,30),row(5,16,50)])
  result=self.build(pending,source,review_before='2026-12-16',review_baseline=old)
  self.assertEqual((result['missing'],result['review_missing']),(0,1))
  diff=compare_historical(old,self.root/'candidate',['site','id'],'day','2026-12-16',review_path=self.root/'safe')
  self.assertEqual(diff['counts'],{'added':1,'removed':1,'changed':1})
  def amounts(folder):
   return {r['id']:r['amount'] for r in pq.read_table(self.root/folder/'part-00000.parquet').to_pylist()}
  self.assertEqual(amounts('safe'),{1:10,2:20,3:30,5:50})
  self.assertEqual(amounts('candidate'),{1:99,3:30,4:40,5:50})
  self.assertEqual(amounts('approved'),{1:10,2:20,3:30})
 def test_rejects_empty_and_outside_window_without_output(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10}]);new=self.make('new',[])
  with self.assertRaisesRegex(ValueError,'WINDOW_EMPTY_REQUIRES_REVIEW'):self.build(old,new)
  self.assertFalse((self.root/'candidate').exists())
 def test_two_daily_snapshots_keep_held_changes_and_publish_each_new_day(self):
  schema={'type':'struct','fields':[{'name':'site','type':'string'},{'name':'id','type':'long'},{'name':'day','type':'date'},{'name':'amount','type':'long'}]}
  def row(i,day,amount):
   return {'site':'A','id':i,'day':date(2026,12,day),'amount':amount}
  def values(result):
   page=read_page(self.root,{'run_id':result['run_id'],'node_id':'output','page':1})
   return {int(r[1]):int(r[3]) for r in page['rows']}
  approved=self.make('original',[row(1,14,10),row(2,14,20),row(3,15,30)])
  prior=None
  for day,rows,expected in [
      (16,[row(1,14,11),row(4,14,40),row(3,15,30),row(5,16,50)],{1:10,2:20,3:30,5:50}),
      (17,[row(3,15,30),row(5,16,50),row(6,17,60)],{1:10,2:20,3:30,5:50,6:60})]:
   today=date(2026,12,day).isoformat()
   proposed=build_window_artifact(prior or approved,self.make('source'+str(day),rows),self.root,schema,
      keys=['site','id'],date_column='day',start=date(2026,12,day-2).isoformat(),
      end_exclusive=date(2026,12,day+1).isoformat(),source_complete=True,review_before=today,
      review_baseline=approved if prior else None)
   prior=self.root/proposed['run_id']/'output-0'
   with LocalAuditStorage(self.root).stage() as audit:
    safe=build_review_artifact(approved,prior,['site','id'],'day',today,self.root,schema,audit.path)
    self.assertGreater(audit.receipt()['size_bytes'],0)
   self.assertEqual(safe['counts'],{'added':1,'removed':1,'changed':1})
   self.assertEqual(safe['counts']['removed'],proposed['review_missing'])
   self.assertEqual(values(safe),expected)
   approved=self.root/safe['run_id']/'output-0'
  self.assertEqual(values(proposed),{1:11,3:30,4:40,5:50,6:60})
 def test_key_moved_across_boundary_fails_closed(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10}]);new=self.make('new',[{'site':'A','id':1,'day':date(2026,12,15),'amount':10}])
  with self.assertRaisesRegex(ValueError,'WINDOW_KEY_MOVED_ACROSS_BOUNDARY'):self.build(old,new)
  self.assertFalse((self.root/'candidate').exists())
 def test_incomplete_window_and_wrong_range_are_rejected(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10}]);new=self.make('new',[{'site':'A','id':2,'day':date(2026,12,17),'amount':20}])
  with self.assertRaisesRegex(ValueError,'WINDOW_OUT_OF_RANGE'):self.build(old,new)
  (new/'_SUCCESS').unlink()
  with self.assertRaisesRegex(ValueError,'WINDOW_SNAPSHOT_INCOMPLETE'):self.build(old,new)
 def test_duplicate_identity_fails_closed(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10}]);row={'site':'A','id':2,'day':date(2026,12,15),'amount':20};new=self.make('new',[row,row])
  with self.assertRaisesRegex(ValueError,'WINDOW_DUPLICATE_KEY'):self.build(old,new)
 def test_historical_window_changes_are_detected_without_removing_other_months(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,11,10),'amount':10},{'site':'A','id':2,'day':date(2026,12,15),'amount':20}]);new=self.make('new',[{'site':'A','id':1,'day':date(2026,11,10),'amount':11}])
  result=build_window_candidate(old,new,self.root/'candidate',keys=['site','id'],date_column='day',start='2026-11-01',end_exclusive='2026-12-01',source_complete=True)
  self.assertEqual(result['rows'],2)
  self.assertEqual(compare_historical(old,self.root/'candidate',['site','id'],'day','2026-12-14')['counts'],{'added':0,'removed':0,'changed':1})
 def test_missing_prior_row_requires_explicit_review(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,12,14),'amount':10},{'site':'A','id':2,'day':date(2026,12,15),'amount':20}]);new=self.make('new',[{'site':'A','id':2,'day':date(2026,12,15),'amount':20}])
  with self.assertRaisesRegex(ValueError,'WINDOW_REMOVALS_REQUIRE_REVIEW'):self.build(old,new)
  self.assertFalse((self.root/'candidate').exists())
  self.build(old,new,allow_removals=True)
  self.assertEqual(pq.read_table(self.root/'candidate'/'part-00000.parquet').num_rows,1)
 def test_unverified_source_cannot_create_candidate(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10}]);new=self.make('new',[{'site':'A','id':2,'day':date(2026,12,15),'amount':20}])
  with self.assertRaisesRegex(ValueError,'WINDOW_SOURCE_NOT_VERIFIED'):
   build_window_candidate(old,new,self.root/'candidate',keys=['site','id'],date_column='day',start='2026-12-14',end_exclusive='2026-12-17',source_complete=False)
  self.assertFalse((self.root/'candidate').exists())
  self.assertEqual(pq.read_table(old/'part-00000.parquet').num_rows,1)
 def test_only_historical_removals_can_be_presented_for_pic_review(self):
  old=self.make('old',[{'site':'A','id':i,'day':date(2026,12,day),'amount':10} for i,day in [(1,14),(2,16)]])
  today=self.make('today',[{'site':'A','id':2,'day':date(2026,12,16),'amount':11}])
  past=self.make('past',[{'site':'A','id':1,'day':date(2026,12,14),'amount':10}])
  with self.assertRaisesRegex(ValueError,'WINDOW_REMOVALS_REQUIRE_REVIEW'):
   self.build(old,past,review_before='2026-12-16')
  result=self.build(old,today,review_before='2026-12-16')
  self.assertEqual(result['missing'],1)
  diff=compare_historical(old,self.root/'candidate',['site','id'],'day','2026-12-16',review_path=self.root/'safe')
  self.assertEqual(diff['counts'],{'added':0,'changed':0,'removed':1})
  self.assertEqual({r['id']:r['amount'] for r in pq.read_table(self.root/'safe'/'part-00000.parquet').to_pylist()},{1:10,2:11})
 def test_timezone_aware_dates_use_jakarta_boundary(self):
  schema=pa.schema([('site',pa.string()),('id',pa.int64()),('day',pa.timestamp('us',tz='UTC')),('amount',pa.int64())])
  old=self.make('old',[{'site':'A','id':1,'day':datetime(2026,12,13,18,tzinfo=timezone.utc),'amount':10}],schema)
  new=self.make('new',[{'site':'A','id':1,'day':datetime(2026,12,13,18,tzinfo=timezone.utc),'amount':12}],schema)
  self.build(old,new)
  self.assertEqual(pq.read_table(self.root/'candidate'/'part-00000.parquet').to_pylist()[0]['amount'],12)
 def test_historical_window_review_preserves_unapproved_and_updates_recent_rows(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,11,10),'amount':10},{'site':'A','id':2,'day':date(2026,12,15),'amount':20}])
  source=self.make('source',[{'site':'A','id':1,'day':date(2026,11,10),'amount':11}])
  candidate=self.root/'candidate'
  build_window_candidate(old,source,candidate,keys=['site','id'],date_column='day',start='2026-11-01',end_exclusive='2026-12-01',source_complete=True)
  schema={'type':'struct','fields':[{'name':'site','type':'string'},{'name':'id','type':'long'},{'name':'day','type':'date'},{'name':'amount','type':'long'}]}
  audits=self.root/'audits';audits.mkdir(mode=0o700)
  with LocalAuditStorage(audits).stage() as audit:
   review=build_review_artifact(old,candidate,['site','id'],'day','2026-12-14',self.root,schema,audit.path)
   self.assertEqual(review['counts'],{'added':0,'removed':0,'changed':1})
   self.assertTrue(review['materialized'])
   rows=pq.read_table(self.root/review['run_id']/'output-0'/'part-00000.parquet').to_pylist()
   self.assertEqual({row['id']:row['amount'] for row in rows},{1:10,2:20})
 def test_complete_artifact_is_readable_and_retains_old_data(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,1,1),'amount':10},{'site':'A','id':2,'day':date(2026,12,15),'amount':20}])
  source=self.make('source',[{'site':'A','id':2,'day':date(2026,12,15),'amount':22}])
  schema={'type':'struct','fields':[{'name':'site','type':'string'},{'name':'id','type':'long'},{'name':'day','type':'date'},{'name':'amount','type':'long'}]}
  result=build_window_artifact(old,source,self.root,schema,keys=['site','id'],date_column='day',start='2026-12-14',end_exclusive='2026-12-17',source_complete=True)
  page=read_page(self.root,{'run_id':result['run_id'],'node_id':'output','page':1})
  self.assertEqual({int(row[1]):int(row[3]) for row in page['rows']},{1:10,2:22})
 def test_failed_artifact_does_not_publish_or_leave_staging(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,12,15),'amount':10}])
  source=self.make('source',[])
  schema={'type':'struct','fields':[{'name':'site','type':'string'},{'name':'id','type':'long'},{'name':'day','type':'date'},{'name':'amount','type':'long'}]}
  before={p.name for p in self.root.iterdir()}
  with self.assertRaisesRegex(ValueError,'WINDOW_EMPTY_REQUIRES_REVIEW'):
   build_window_artifact(old,source,self.root,schema,keys=['site','id'],date_column='day',start='2026-12-14',end_exclusive='2026-12-17',source_complete=True)
  self.assertEqual({p.name for p in self.root.iterdir()},before)
  self.assertEqual(pq.read_table(old/'part-00000.parquet').to_pylist()[0]['amount'],10)
 def test_concurrent_writers_never_replace_existing_candidate(self):
  old=self.make('old',[{'site':'A','id':1,'day':date(2026,12,15),'amount':10}])
  source=self.make('source',[{'site':'A','id':1,'day':date(2026,12,15),'amount':20}])
  def attempt():
   try:
    self.build(old,source)
    return True
   except (FileExistsError, ValueError):
    return False
  with ThreadPoolExecutor(max_workers=2) as pool:
   results=list(pool.map(lambda _:attempt(),range(2)))
  self.assertEqual(results.count(True),1)
  self.assertTrue((self.root/'candidate'/'_SUCCESS').is_file())
  self.assertEqual(pq.read_table(self.root/'candidate'/'part-00000.parquet').to_pylist()[0]['amount'],20)
if __name__=='__main__':unittest.main()
