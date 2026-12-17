"""Run inside the local window worker image with --network none."""
import json
from datetime import date
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import pyarrow as pa
import pyarrow.parquet as pq

from app.services.studio_forensic_window_worker import WindowIngest, assemble
from parquet_reader import read_page


class WindowIngestTest(unittest.TestCase):
    schema = {'type':'struct','fields':[{'name':'id','type':'long'}, {'name':'day','type':'date'}]}

    def write(self, root, run, ids, dates):
        path=root/run/'output-0'
        path.mkdir(parents=True)
        pq.write_table(pa.table({'id':ids,'day':pa.array(dates,type=pa.date32())}),path/'part-0.parquet')
        (path/'_SUCCESS').touch()
        (root/run/'manifest.json').write_text(json.dumps({'version':1,'run_id':run,'outputs':[
            {'id':'output','path':'output-0','row_count':len(ids),'schema':self.schema}]}))

    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.old=str(uuid4())
        self.write(self.root,self.old,[1,2],[date(2024,1,1),date(2026,12,14)])
        self.plan={'baseline':{'run_id':self.old,'schema_json':json.dumps(self.schema),'output_node_id':'output','row_count':2},
                   'date_column':'day','keys':['id'],'kind':'weekly','scheduled_for':'2026-12-16T01:00:00+07:00','total':13}
        self.request={'run_id':str(uuid4()),'sources':[{'kind':'sqlserver_query','query':'SELECT * FROM items','identity_mode':'connection'}],
                      'outputs':[{'name':'items','id':'output'}],'nodes':[]}
        self.progress=[]

    def fetch(self,job,path):
        start,end=re.findall(r"'(\d{4}-\d\d-\d\d)'",job['sources'][0]['query'])
        ids,dates=[len(self.progress)+3],[date.fromisoformat(start)]
        if end=='2026-12-17':
            ids.append(2)
            dates.append(date(2026,12,15))
        self.write(path,job['run_id'],ids,dates)

    def execute(self,fetch):
        with TemporaryDirectory(dir=self.root) as scratch:
            return assemble(self.root,Path(scratch),self.plan,self.request,fetch,lambda i,n:self.progress.append((i,n)),lambda:None)

    def test_monthly_chunks_publish_once_and_retain_old_history(self):
        self.assertEqual(self.execute(self.fetch),{'prior_rows':1,'window_rows':14,'missing':0})
        self.assertEqual(self.progress,[(i,1) for i in range(1,13)]+[(13,2)])
        result=read_page(self.root,{'run_id':self.request['run_id'],'node_id':'output','page':1})
        self.assertEqual(len(result['rows']),15)
        rows={str(i):day for i,day in result['rows']}
        self.assertEqual((rows['1'],rows['2']),('2024-01-01','2026-12-15'))

    def test_interrupted_week_never_creates_final_run(self):
        def interrupted(job,path):
            if len(self.progress)==5:
                raise RuntimeError('offline')
            self.fetch(job,path)
        with self.assertRaisesRegex(RuntimeError,'offline'):
            self.execute(interrupted)
        self.assertEqual(list(self.root.iterdir()),[self.root/self.old])

    @unittest.skipUnless(__import__('os').getenv('TEST_STORAGE')=='loopback-oss', 'OSS release integration')
    @patch.dict('os.environ', CORE_STUDIO_RUNTIME_ROLE='native-worker', STUDIO_PARQUET_STORAGE='oss')
    def test_oss_window(self):
        from oss_loopback import loopback_storage
        from app.services.studio_forensic_window_worker import materialize
        from app.services.studio_dispatcher import committed_outputs
        with loopback_storage() as (storage, objects), patch('oss_parquet_storage.configured_storage',return_value=storage):
            old=self.root/self.old
            storage.publish(old,json.loads((old/'manifest.json').read_text()))
            baseline=dict(objects)
            dispatcher=Mock(root=self.root, worker_id=str(uuid4()), stopping=False, heartbeat_seconds=5)
            def execute(kind,total,fail=False):
                self.progress.clear()
                self.plan.update(kind=kind,total=total)
                run=self.request['run_id']=str(uuid4())
                lease=(run,dispatcher.worker_id,1)
                dispatcher.store._lease.return_value=lease
                calls=[]
                def step(sql,params):
                    self.assertEqual(params[:3],lease)
                    operation,i,rows,manifest=params[3:]
                    calls.append(operation)
                    if operation=='plan':
                        return (self.plan,)
                    if operation=='chunk':
                        self.progress.append((i,rows))
                    if operation=='publish':
                        self.assertEqual(manifest.obj['outputs'],committed_outputs(self.root,run,self.request))
                        self.assertEqual(manifest.obj['outputs'][0]['row_count'],total+2)
                    return (True,)
                dispatcher.store._execute.side_effect=step
                with patch('app.services.studio_forensic_window_worker.fetch_chunk',side_effect=lambda d,j,p:self.fetch(j,p)):
                    def ingest():
                        return WindowIngest(dispatcher).process(self.request,self.request,
                            {'requested_by':str(uuid4()),'pipeline_id':str(uuid4())})
                    if fail:
                        with patch.object(storage,'publish',side_effect=OSError('upload failed')), self.assertRaises(OSError):
                            ingest()
                        self.assertNotIn('publish',calls)
                        self.assertIsNone(storage.manifest(run))
                        return
                    self.assertTrue(ingest())
                self.assertEqual(calls,['plan']+['chunk']*total+['publish'])
                self.assertFalse((self.root/run).exists())
                with TemporaryDirectory() as tmp:
                    materialize(storage,Path(tmp),run)
                    page=read_page(tmp,{'run_id':run,'node_id':'output','page':1})
                    self.assertIn(['1','2024-01-01'],page['rows'])
            execute('daily',1,True)
            execute('daily',1)
            execute('weekly',13)
            self.assertEqual(len(objects),6)
            self.assertEqual({k:objects[k] for k in baseline},baseline)

    def test_wrong_month_within_weekly_cycle_is_not_counted(self):
        def wrong_month(job,path):
            self.write(path,job['run_id'],[5],[date(2026,3,1)])
        with self.assertRaisesRegex(ValueError,'WINDOW_OUT_OF_RANGE'):
            self.execute(wrong_month)
        self.assertEqual(self.progress,[])
        self.assertEqual(list(self.root.iterdir()),[self.root/self.old])

    @unittest.skipUnless(__import__('os').getenv('TEST_OSS_CANDIDATES')=='1', 'OSS trial')
    @patch.dict('os.environ', STUDIO_PARQUET_STORAGE='oss', STUDIO_OSS_CANDIDATES='1')
    def test_oss_daily_carries_pending_proposal_in_separate_namespace(self):
        from oss_loopback import loopback_storage
        from oss_parquet_storage import manifest_digest
        from app.services.studio_dispatcher import candidate_publication, committed_outputs
        from app.services.studio_forensic_window_worker import materialize
        run = self.request['run_id']
        pending = str(uuid4())
        self.write(self.root,pending,[9,2],[date(2024,1,2),date(2026,12,14)])
        self.plan.update(kind='daily',total=1,scheduled_for='2026-12-17T01:00:00+07:00',
                         review_before='2026-12-17',pending_input={**self.plan['baseline'],'run_id':pending})
        dispatcher = Mock(root=self.root, worker_id=str(uuid4()), stopping=False, heartbeat_seconds=5)
        lease = (run,dispatcher.worker_id,1)
        dispatcher.store._lease.return_value=lease
        seals=[]
        with loopback_storage(delete_log=[]) as (storage, objects), patch('oss_parquet_storage.configured_storage',return_value=storage):
            stage=storage.candidates()
            for target,previous in ((storage,self.old),(stage,pending)):
                path=self.root/previous
                target.publish(path,json.loads((path/'manifest.json').read_text()))
            original=dict(objects)
            def step(sql, params):
                if 'oss_candidate_digest' in sql:
                    self.assertEqual(params,(pending,))
                    return (manifest_digest(stage.manifest(pending)),)
                self.assertEqual(params[:3],lease)
                if 'oss_candidate_stage' in sql:
                    seals.append(params[3])
                    return (True,)
                if params[3]=='plan':
                    return (self.plan,)
                if params[3]=='publish':
                    self.assertEqual(params[-1].obj['outputs'][0]['row_count'],3)
                    self.assertEqual(seals,[None,manifest_digest(stage.manifest(run))])
                return (True,)
            dispatcher.store._execute.side_effect=step
            def fetch(_,job,path):
                self.assertEqual(re.findall(r"'(\d{4}-\d\d-\d\d)'",job['sources'][0]['query']),['2026-12-15','2026-12-18'])
                self.write(path,job['run_id'],[3],[date(2026,12,17)])
            with patch('app.services.studio_forensic_window_worker.fetch_chunk',side_effect=fetch):
                candidate=candidate_publication(dispatcher,run)
                self.assertTrue(candidate)
                self.assertTrue(WindowIngest(dispatcher).process(self.request,self.request,
                    {'requested_by':str(uuid4()),'pipeline_id':str(uuid4())},candidate=candidate))
            self.assertIsNone(committed_outputs(self.root,run,self.request))
            self.assertEqual(seals,[None,manifest_digest(stage.manifest(run))])
            with TemporaryDirectory() as tmp:
                materialize(stage,Path(tmp),run)
                result=read_page(tmp,{'run_id':run,'node_id':'output','page':1})
                self.assertEqual({str(i):day for i,day in result['rows']},
                                 {'9':'2024-01-02','2':'2026-12-14','3':'2026-12-17'})
            self.assertEqual({k:objects[k] for k in original},original)

    def test_daily_only_retrieves_three_days(self):
        self.plan.update(kind='daily',total=1)
        self.assertEqual(self.execute(self.fetch),{'prior_rows':1,'window_rows':2,'missing':0})
        result=read_page(self.root,{'run_id':self.request['run_id'],'node_id':'output','page':1})
        self.assertEqual({str(i):day for i,day in result['rows']},{'1':'2024-01-01','2':'2026-12-15','3':'2026-12-14'})

    def test_dataset_seven_days_without_forensics(self):
        self.plan.update(kind='daily', total=1, days=7, review_before=None)
        def fetch(job, path):
            query=job['sources'][0]['query']
            self.assertEqual(re.findall(r"'(\d{4}-\d\d-\d\d)'",query),['2026-12-10','2026-12-17'])
            self.fetch(job,path)
        self.assertEqual(self.execute(fetch),{'prior_rows':1,'window_rows':2,'missing':0})
        result=read_page(self.root,{'run_id':self.request['run_id'],'node_id':'output','page':1})
        self.assertEqual({str(i):day for i,day in result['rows']},{'1':'2024-01-01','2':'2026-12-15','3':'2026-12-10'})

    def test_missing_row_without_forensics_keeps_baseline(self):
        self.plan.update(kind='daily', total=1, days=7, review_before=None)
        def fetch(job,path):
            self.write(path,job['run_id'],[3],[date(2026,12,16)])
        with self.assertRaisesRegex(ValueError,'WINDOW_REMOVALS_REQUIRE_REVIEW'):
            self.execute(fetch)
        self.assertEqual(list(self.root.iterdir()),[self.root/self.old])

    def test_next_daily_read_is_bounded_and_carries_older_pending_changes(self):
        pending=str(uuid4())
        self.write(self.root,pending,[9,2],[date(2024,1,2),date(2026,12,14)])
        self.plan.update(kind='daily',total=1,scheduled_for='2026-12-17T01:00:00+07:00',
                         review_before='2026-12-17',pending_input={**self.plan['baseline'],'run_id':pending})
        def next_day(job,path):
            query=job['sources'][0]['query']
            self.assertIn('WHERE',query.upper())
            self.assertEqual(re.findall(r"'(\d{4}-\d\d-\d\d)'",query),['2026-12-15','2026-12-18'])
            self.write(path,job['run_id'],[3],[date(2026,12,17)])
        self.assertEqual(self.execute(next_day),{'prior_rows':0,'missing':0,'review_missing':1,'window_rows':1})
        self.assertEqual(self.progress,[(1,1)])
        result=read_page(self.root,{'run_id':self.request['run_id'],'node_id':'output','page':1})
        self.assertEqual({str(i):day for i,day in result['rows']},{'9':'2024-01-02','2':'2026-12-14','3':'2026-12-17'})

    def test_date_predicates_reach_spark_jdbc_before_load(self):
        self.plan.update(kind='daily',total=1)
        original='SELECT a.*, b.[name] FROM [items] a LEFT JOIN [sites] b ON b.[id] = a.[site]'
        self.request['sources'][0].update(
            id='source',query=original,hostname='db.test',address='10.8.0.5',port=1433,
            database='fixture',connection_id=str(uuid4()),username='fixture_reader',password='synthetic',
            execution_login='fixture_reader',timeout=10,encrypt=True,trust_server_certificate=False)
        def fetch(job,path):
            # The batch driver has its own app package in the local worker image.
            # Exercise its real JDBC option builder with an offline Spark reader.
            probe="""
import json, os, sys
from unittest.mock import MagicMock
from app.batch_sources import read_sources
source=json.load(sys.stdin)
os.environ.update(STUDIO_DATASET_QUERY_SQLSERVER_ENABLED='true',C1_NATIVE_SQLSERVER_QUERY_TRIAL='YES_LOCAL_ONLY',
                  STUDIO_SQL_ALLOW_PRIVATE='true',STUDIO_SQL_ALLOWED_PORTS='1433',
                  STUDIO_DATASET_QUERY_CONNECTION_ID=source['connection_id'],
                  STUDIO_DATASET_QUERY_EXECUTION_LOGIN=source['execution_login'])
spark=MagicMock()
reader=spark.read.format.return_value
reader.option.return_value=reader
reader.load.return_value.columns=['id','day','name']
read_sources(spark,[source],'/tmp')
reader.load.assert_called_once_with()
print(json.dumps([call.args[1] for call in reader.option.call_args_list if call.args[0]=='dbtable']))
"""
            output=subprocess.check_output([sys.executable,'-c',probe],cwd='/opt/studio-worker',
                                           input=json.dumps(job['sources'][0]),text=True)
            query,=json.loads(output)
            self.assertIn(original,query)
            self.assertIn("WHERE [ca_window_source].[day] >= CONVERT(date, '2026-12-14', 23)",query)
            self.assertIn("AND [ca_window_source].[day] < CONVERT(date, '2026-12-17', 23)",query)
            self.fetch(job,path)
        self.execute(fetch)
        self.assertEqual(self.progress,[(1,2)])
        self.assertEqual(self.request['sources'][0]['query'],original)

    @patch.dict('os.environ', CORE_STUDIO_RUNTIME_ROLE='native-worker', STUDIO_PARQUET_STORAGE='local')
    def test_dispatcher_progress_and_single_publication(self):
        dispatcher=Mock(root=self.root, worker_id=str(uuid4()), stopping=False, heartbeat_seconds=5)
        lease=(self.request['run_id'],dispatcher.worker_id,1)
        dispatcher.store._lease.return_value=lease
        calls=[]
        def step(sql,params):
            self.assertEqual(params[:3],lease)
            operation,i,rows,manifest=params[3:]
            calls.append(operation)
            if operation=='plan':
                return (self.plan,)
            if operation=='chunk':
                self.progress.append((i,rows))
            if operation=='publish':
                self.assertEqual((i,rows),(13,14))
                self.assertEqual(manifest.obj['outputs'][0]['row_count'],15)
            return (True,)
        dispatcher.store._execute.side_effect=step
        with patch('app.services.studio_forensic_window_worker.fetch_chunk',
                   side_effect=lambda _dispatcher,job,path:self.fetch(job,path)):
            self.assertTrue(WindowIngest(dispatcher).process(self.request,self.request,
                {'requested_by':str(uuid4()),'pipeline_id':str(uuid4())}))
        self.assertEqual(calls,['plan']+['chunk']*13+['publish'])
        self.assertEqual(dispatcher.authorize_pipeline.call_count,14)


if __name__=='__main__':
    unittest.main()
