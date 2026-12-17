"""A private two-run OSS fixture. No real SQL source, database or catalog writes."""
from datetime import date
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import uuid

import pyarrow as pa
import pyarrow.parquet as pq
from app.services.studio_forensic_window_worker import assemble_oss
from oss_parquet_storage import OssStorage, configured_storage
from parquet_reader import read_page


def probe(store, root):
    # Keep all test manifests outside the immutable production run namespace.
    store = OssStorage(store.sdk, store.client, store.bucket, store.prefix+'/_preflight/134')
    old, merged = (str(uuid.uuid4()) for _ in range(2))
    schema = {'type':'struct','fields':[{'name':'id','type':'long'}, {'name':'day','type':'date'}]}
    uploaded = []
    put = store._put

    def record(run, name, body, size):
        if run not in (old, merged):
            raise ValueError('Unexpected run')
        put(run, name, body, size)
        uploaded.append(store._key(run, name))

    def write(folder, run, ids, days):
        dest = folder/run/'output-0'
        dest.mkdir(parents=True)
        pq.write_table(pa.table({'id':ids,'day':pa.array(days,type=pa.date32())}), dest/'part-probe.parquet')
        (dest/'_SUCCESS').touch()
        metadata = {'version':1,'run_id':run,'outputs':[{'id':'output','name':'probe','path':'output-0',
                                                         'row_count':len(ids),'schema':schema}]}
        (folder/run/'manifest.json').write_text(json.dumps(metadata))
        return metadata

    def fetch(job, path):
        query = job['sources'][0]['query']
        if "'2026-12-14'" not in query or "'2026-12-17'" not in query:
            raise ValueError('Unexpected period')
        write(path,job['run_id'],[2,3],[date(2026,12,15),date(2026,12,16)])

    store._put = record
    try:
        store.publish(root/old,write(root,old,[1,2],[date(2024,1,1),date(2026,12,14)]))
        plan = {'baseline':{'run_id':old,'schema_json':json.dumps(schema),'row_count':2,'output_node_id':'output'},
                'keys':['id'],'date_column':'day','days':3,'kind':'daily','total':1,'scheduled_for':'2026-12-16T01:00:00+07:00'}
        request = {'run_id':merged,'nodes':[],'outputs':[{'name':'probe','id':'output'}],
                   'sources':[{'kind':'sqlserver_query','query':'SELECT * FROM items','identity_mode':'connection'}]}
        assemble_oss(store, root, plan, request, fetch, lambda i,n:None, lambda:None)
        page = read_page(str(root/'verify'),{'run_id':merged,'node_id':'output','page':1})
        if {str(i):day for i,day in page['rows']} != {'1':'2024-01-01','2':'2026-12-15','3':'2026-12-16'}:
            raise ValueError('Unexpected merged data')
    finally:
        store._put = put
        failed = []
        for key in reversed(uploaded):
            try:
                store.client.delete_object(store.sdk.DeleteObjectRequest(bucket=store.bucket,key=key))
            except Exception:
                print('Gagal menghapus objek uji',key,file=sys.stderr)
                failed.append(key)
        if failed:
            print('Periksa sisa objek uji pada ID',old,merged,file=sys.stderr)
            raise RuntimeError('Cleanup failed')


if __name__ == '__main__':
    try:
        with TemporaryDirectory(prefix='.release-probe-',dir=os.environ['STUDIO_BATCH_STORAGE_ROOT']) as tmp:
            probe(configured_storage(),Path(tmp))
        print('PASS_OSS_WINDOW')
    except Exception as exc:
        print('Gagal menguji penggabungan OSS',type(exc).__name__,file=sys.stderr)
        sys.exit(1)
