"""Offline 1.4 integration check using real Parquet files with a simulated OSS transport."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import os, uuid
import pyarrow as pa
import pyarrow.parquet as pq
from server import create_app
from dataset_health_worker import inspect_snapshot

run, version = str(uuid.uuid4()), str(uuid.uuid4())
schema = dict(type='struct', fields=[dict(name='Key',type='string'),dict(name='Amount',type='integer')])
output = dict(id='data', path='output-0', schema=schema, row_count=3)
downloads = []


class Source:
    def manifest(self, run_id):
        assert run_id==run
        return dict(version=1,run_id=run,outputs=[output])

    def download_output(self, manifest, obj, path):
        assert obj==output
        path.mkdir(parents=True)
        downloads.append(path)
        (path/"_SUCCESS").touch()
        pq.write_table(pa.table({'Key':['A','A','B'],'Amount':[10,20,30]}),path/'part-test.parquet')


with TemporaryDirectory() as tmp:
    token = uuid.uuid4().hex
    os.environ.update(STUDIO_HISTORICAL_MODE='oss',STUDIO_ANALYZE='oss')
    audits = SimpleNamespace(root=tmp)
    storage = Source()
    app = create_app(tmp,token,storage,audits).test_client()
    data = dict(run_id=run,node_id='data',version=version,row_count=3)
    headers = {'X-Studio-Reader-Token':token}
    for endpoint in ('analyze','duplicates'):
        assert app.post('/internal/'+endpoint,json=data).status_code==403
    assert not downloads
    result = inspect_snapshot(tmp,audits,dict(run_id=run,output_node_id='data',output_version_id=version,
        schema_json=schema,row_count=3,keys=['Key'],date_column=None),storage)
    assert result['groups']==1 and result['extra']==1
    spec = dict(mode='pivot',filters=[],rows=[dict(name='Key',unit='raw')],columns=[],values=[dict(name='Amount',agg='sum')])
    response = app.post('/internal/analyze',json=dict(data,spec=spec),headers=headers)
    assert response.status_code==200 and response.json['data']['cells'][-1][-1]==['60'],response.json
    assert app.post('/internal/analyze',json=dict(data,spec=spec,row_count=2),headers=headers).status_code==409
    resp = app.post('/internal/duplicates',headers=headers,json=dict(data,keys=['Key'],groups=1,group=1,page=1,field_page=1))
    assert resp.status_code==200 and resp.json['data']['size']==2,resp.json
    assert len(downloads)==4 and not any(p.exists() for p in downloads)
print('PASS simulated OSS, scan, pivot, duplicates, authorization, stale count and cleanup')
