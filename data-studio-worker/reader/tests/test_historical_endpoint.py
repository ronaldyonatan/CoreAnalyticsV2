import datetime
import hashlib
import json
import tempfile
import unittest
import uuid
from pathlib import Path
import pyarrow as pa
import pyarrow.parquet as pq
from server import create_app
from historical_audit_storage import LocalAuditStorage
from historical_diff import compare_historical


class HistoricalEndpointTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.client=create_app(self.root,'a'*64).test_client()
        self.headers={'X-Studio-Reader-Token':'a'*64}
        self.schema={'type':'struct','fields':[{'name':'id','type':'integer'},{'name':'day','type':'date'},{'name':'amount','type':'integer'}]}

    def snapshot(self, values):
        run=str(uuid.uuid4());directory=self.root/run/'output-0';directory.mkdir(parents=True)
        table=pa.table({'id':pa.array([r[0] for r in values],type=pa.int32()),'day':pa.array([r[1] for r in values],type=pa.date32()),'amount':pa.array([r[2] for r in values],type=pa.int32())})
        pq.write_table(table,directory/'part-00000.parquet');(directory/'_SUCCESS').touch()
        manifest={'version':1,'run_id':run,'outputs':[{'id':'output','path':'output-0','row_count':len(values),'schema':self.schema}]}
        (self.root/run/'manifest.json').write_text(json.dumps(manifest))
        digest=hashlib.sha256(json.dumps(self.schema,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        return {'run_id':run,'node_id':'output','row_count':len(values),'schema_digest':digest}

    def test_auth_identity_and_historical_change(self):
        day=datetime.date(2026,12,9)
        old=self.snapshot([(1,day,100)]);new=self.snapshot([(1,day,130)])
        req={'old':old,'new':new,'keys':['id'],'date_column':'day','cutoff':'2026-12-10','limit':50,'offset':0}
        self.assertEqual(self.client.post('/internal/historical-diff',json=req).status_code,403)
        r=self.client.post('/internal/historical-diff',json=req,headers=self.headers)
        self.assertEqual(r.status_code,200);self.assertEqual(r.json['data']['counts']['changed'],1)
        self.assertEqual(r.json['data']['items'][0]['old']['amount'],'100')
        r=self.client.post('/internal/historical-diff',json={**req,'new':{**new,'row_count':2}},headers=self.headers)
        self.assertEqual(r.status_code,409);self.assertEqual(r.json['code'],'VALIDATION_VERSION_MISMATCH')

    def test_invalid_path_rejected(self):
        req={'old':{'run_id':'../private','node_id':'output','row_count':1,'schema_digest':'0'*64},'new':{},'keys':['id'],'date_column':'day','cutoff':'2026-12-10','limit':50,'offset':0}
        self.assertEqual(self.client.post('/internal/historical-diff',json=req,headers=self.headers).status_code,400)

    def test_audit_page_requires_token_and_valid_receipt(self):
        day=datetime.date(2026,12,9)
        old=self.snapshot([(1,day,100)]);new=self.snapshot([(1,day,130)])
        audit_root=self.root/'audits';audit_root.mkdir(mode=0o700)
        audits=LocalAuditStorage(audit_root)
        with audits.stage() as audit:
            compare_historical(self.root/old['run_id']/'output-0',self.root/new['run_id']/'output-0',['id'],'day','2026-12-10',audit_path=audit.path)
            receipt=audit.receipt();audit.attached=True
        client=create_app(self.root,'a'*64,audits=audits).test_client()
        req={'receipt':receipt,'offset':0,'limit':10}
        self.assertEqual(client.post('/internal/historical-audit-page',json=req).status_code,403)
        response=client.post('/internal/historical-audit-page',json=req,headers=self.headers)
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['data']['items'][0]['changed_columns'],['amount'])
        self.assertEqual(response.json['data']['items'][0]['new']['amount'],'130')
        req['receipt']['sha256']='0'*64
        self.assertEqual(client.post('/internal/historical-audit-page',json=req,headers=self.headers).status_code,400)


if __name__=='__main__':unittest.main()
