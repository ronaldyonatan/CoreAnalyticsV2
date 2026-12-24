"""Run in an isolated Studio worker image with the native API and local Spark."""
import io,json,os,subprocess,tempfile,unittest,uuid
from pathlib import Path
from unittest.mock import patch
from flask import Flask
from app.routes import c1_studio_native_pipeline_draft_api as api
from app.services.studio_native_pipeline_dispatcher import bind_native_direct_inputs
from app.studio_native_runtime import register_native_studio

class NativeCsv(unittest.TestCase):
    @unittest.skipUnless(Path("/opt/studio-worker/run_batch.py").is_file(), "requires Studio worker image")
    def test_csv(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,
            STUDIO_FILE_SOURCE_ROOT=tmp+'/uploads',STUDIO_BATCH_STORAGE_ROOT=tmp+'/out',
            STUDIO_SPARK_MASTER='local[1]',SPARK_LOCAL_IP='127.0.0.1',
            C1_STUDIO_NATIVE_PIPELINE_DIRECT='YES_LOCAL_ONLY',C1_STUDIO_NATIVE_PIPELINE_DRAFTS='YES_LOCAL_ONLY'):
            Path(tmp+'/out').mkdir()
            app=Flask('csv')
            register_native_studio(app)
            client=app.test_client()
            path='/api/studio/native-pipeline-drafts/files'
            actor=str(uuid.uuid4())
            with patch.object(api,'_principal',return_value=actor) as auth, patch.object(api,'_mutating') as csrf:
                csv='KPI,Actual\n'+''.join('Metric,%s\n'%i for i in range(125))
                res=client.post(path,data={'file':(io.BytesIO(csv.encode()),'KPI.csv'),'reusable':'true'})
                self.assertEqual(res.status_code,201,res.json)
                csrf.assert_called_once()
                meta=res.json['data']
                self.assertEqual(meta['row_count'],125)
                url=path+'/'+meta['source_id']
                self.assertEqual(client.get(url).status_code,200)
                auth.return_value=str(uuid.uuid4())
                self.assertEqual(client.get(url).status_code,400)
                auth.return_value=actor
                graph={'sources':[{'id':'input','kind':'file','file_source_id':meta['source_id'],'schema':meta['columns']}],
                       'nodes':[],'outputs':[{'id':'out','name':'KPI','input':{'node':'input','port':'main'}}]}
                with patch.object(api,'spark_graph_preview',return_value={}) as preview:
                    res=client.post(path.rsplit('/',1)[0]+'/sample-preview',json=graph)
                    self.assertTrue(preview.called,res.json)
                    self.assertLessEqual(len(preview.call_args.args[0][0]['rows']),50)
            request=bind_native_direct_inputs(actor,str(uuid.uuid4()),graph,None,None)
            result=subprocess.run(['python','/opt/studio-worker/run_batch.py'],env=dict(os.environ,PYTHONPATH='/opt/studio-worker'),input=json.dumps(request),text=True,capture_output=True,timeout=150)
            self.assertEqual(result.returncode,0,(result.stdout,result.stderr[-600:]))
            self.assertEqual(json.loads(result.stdout)['data']['outputs'][0]['row_count'],125)
            self.assertTrue(list(Path(tmp+'/out').rglob('*.parquet')))

if __name__=='__main__':
    unittest.main()
