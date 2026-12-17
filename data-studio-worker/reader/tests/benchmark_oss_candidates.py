"""Offline, deterministic Forensics benchmark. Run in a disposable, networkless reader."""
import json
import os
from pathlib import Path
import resource
import shutil
import sys
import tempfile
import threading
import time
import uuid

import duckdb
from historical_review_artifact import build_review_artifact
from historical_window_artifact import build_window_artifact
from oss_loopback import loopback_storage
from oss_parquet_storage import manifest_digest

MIB = 1024**2
keys = ['HealthcareID','TransactionNo','SequenceNo']
day = 'TransactionDate'


def measure(root, rows, disk):
    peak = [0]
    stopped = threading.Event()
    stages = {}
    started = time.perf_counter()
    def mark(name):
        nonlocal started
        now = time.perf_counter()
        stages[name] = round(now-started, 3)
        started = now
        print(name, stages[name], 's', flush=True)
    def monitor():
        while not stopped.wait(.1):
            # Count this trial's files, including DuckDB spills and open
            # anonymous temporary files. Mock OSS sits outside this root.
            try:
                used = sum(p.stat().st_blocks*512 for p in root.rglob('*') if p.is_file())
                for fd in Path('/proc/self/fd').iterdir():
                    try:
                        name=os.readlink(fd)
                        if name.startswith(str(root)+'/') and name.endswith(' (deleted)'):
                            used+=fd.stat().st_blocks*512
                    except FileNotFoundError:
                        pass
            except FileNotFoundError:
                continue
            peak[0] = max(peak[0],used)
    initial = shutil.disk_usage(root).free
    if initial < 6*1024**3:
        raise RuntimeError('At least 6 GiB free required')
    thread = threading.Thread(target=monitor, daemon=True)
    thread.start()
    baseline, changes = root/'baseline', root/'delta'
    period = dict(start='2026-12-14',end_exclusive='2026-12-17',review_before='2026-12-15')
    # 365 dates, 24 columns, three keys, one historical correction and two days of fresh changes.
    sql = """SELECT (i%31)::INTEGER AS HealthcareID, i//2 AS TransactionNo,
        (i%2)::INTEGER AS SequenceNo, DATE '2025-12-17' + (i%365)::INT AS TransactionDate,
        (i%7)::INT AS Qty, (hash(i)%10000000)::BIGINT + ({bump}) AS Amount,
        md5(i::VARCHAR) AS Reference, ('P'||(i%100000)::VARCHAR) AS Subject,
        ('Office '||(i%31)::VARCHAR) AS Office, ('Type '||(i%13)::VARCHAR) AS Category,
        """ + ','.join(f'(hash(i+{j})%10000)::INT AS metric_{j}' for j in range(14))
    with duckdb.connect(':memory:') as db:
        db.execute("SET threads=2; SET memory_limit='512MB'; SET preserve_insertion_order=false")
        for folder, delta in ((baseline,False),(changes,True)):
            folder.mkdir()
            query = sql.format(bump='CASE WHEN i=362 OR i%365>=363 THEN 1 ELSE 0 END' if delta else '0')
            query += f' FROM range({rows}) t(i)' + (' WHERE i%365>=362' if delta else '')
            db.execute('COPY ('+query+') TO ? (FORMAT PARQUET,COMPRESSION ZSTD)',[str(folder/'part-0.parquet')])
            (folder/'_SUCCESS').touch()
        schema={'type':'struct','fields':[{'name':name,'type':{'INTEGER':'integer','BIGINT':'long','DATE':'date','VARCHAR':'string'}[kind]}
            for name,kind,*_ in db.execute('DESCRIBE '+query).fetchall()]}
    mark('generate')
    run=str(uuid.uuid4())
    info=build_window_artifact(baseline,changes,root,schema,run_id=run,source_complete=True,keys=keys,date_column=day,**period)
    assert info['row_count']==rows and info['window_rows']==sum(len(range(k,rows,365)) for k in (362,363,364))
    mark('merge')
    meta=json.loads((root/run/'manifest.json').read_text())
    size=sum(p.stat().st_size for p in (root/run/'output-0').glob('*.parquet'))
    deletes=[]
    with loopback_storage(delete_log=deletes,disk=disk) as (store,objects):
        stage=store.candidates()
        stage.publish(root/run,meta)
        sealed=stage.manifest(run)
        digest=manifest_digest(sealed)
        assert store.manifest(run) is None
        mark('stage')
        stage.download_output(sealed,sealed['outputs'][0],root/'pending')
        mark('read_candidate')
        result=build_review_artifact(baseline,root/'pending',keys,day,period['review_before'],root,schema,str(root/'audit.parquet'))
        assert result['counts']=={'changed':1,'added':0,'removed':0} and result['row_count']==rows
        mark('forensics_review')
        store.promote_candidate(run,digest)
        mark('promote_verify')
        store.retire_dataset_output(run)
        assert deletes and not any('/_candidates/' in key for key in objects)
        assert manifest_digest(store.manifest(run))==digest
        mark('retire')
        store.download_output(sealed,sealed['outputs'][0],root/'live')
        with duckdb.connect(':memory:') as db:
            db.execute('SET threads=2')
            def totals(folder):
                return db.execute("""SELECT count(*),sum(Amount),
                    sum(Amount) FILTER(WHERE TransactionDate < DATE '2026-12-15')
                    FROM read_parquet(?)""",[str(folder/'*.parquet')]).fetchone()
            old=totals(baseline)
            safe=totals(root/result['run_id']/'output-0')
            live=totals(root/'live')
            fresh=sum(len(range(k,rows,365)) for k in (363,364))
            assert safe==(rows,old[1]+fresh,old[2]) and live==(rows,old[1]+fresh+1,old[2]+1)
        mark('verify_totals')
    stopped.set()
    thread.join()
    report=dict(rows=rows,delta=info['window_rows'],columns=len(schema['fields']),snapshot_mib=round(size/MIB,1),
                seconds=stages,peak_rss_mib=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,1),
                scratch_peak_mib=round(peak[0]/MIB,1),duckdb=duckdb.__version__)
    print('PASS',json.dumps(report),flush=True)


if __name__=='__main__':
    rows=int(sys.argv[1])
    assert 365<=rows<=10000000
    with tempfile.TemporaryDirectory() as root,tempfile.TemporaryDirectory() as disk:
        tempfile.tempdir=root
        measure(Path(root),rows,Path(disk))
