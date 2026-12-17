"""Build a review-safe artifact in the native Parquet reader format.

The caller controls both verified input directories and the private staging
root. This function does not register or publish the artifact in PostgreSQL.
"""
import json
import os
import shutil
import uuid
from pathlib import Path
import pyarrow.parquet as pq
from historical_diff import compare_historical
from parquet_reader import build_output_index


def build_review_artifact(old_dir,new_dir,keys,date_column,cutoff,root,schema,audit_path):
    root=Path(root)
    if not root.is_absolute() or not root.is_dir() or root.is_symlink():
        raise ValueError('VALIDATION_REVIEW_ROOT_INVALID')
    if not isinstance(schema,dict) or schema.get('type')!='struct' or not isinstance(schema.get('fields'),list):
        raise ValueError('VALIDATION_REVIEW_SCHEMA_INVALID')
    run_id=str(uuid.uuid4());run=root/run_id
    os.mkdir(run,0o700)
    try:
        output=run/'output-0'
        result=compare_historical(old_dir,new_dir,keys,date_column,cutoff,limit=1,audit_path=audit_path,
                                  review_path=output,include_items=False)
        if not sum(result['counts'].values()):
            # The candidate can be published directly. No hybrid is needed.
            shutil.rmtree(run)
            return {'run_id':run_id,'output_node_id':'output','row_count':0,'schema_json':schema,'counts':result['counts'],'materialized':False}
        parquet=pq.ParquetFile(output/'part-00000.parquet')
        count=parquet.metadata.num_rows
        manifest={'version':1,'run_id':run_id,'outputs':[{'id':'output','path':'output-0','row_count':count,'schema':schema}]}
        temp=run/'manifest.pending'
        with temp.open('x',encoding='utf-8') as stream:
            json.dump(manifest,stream,ensure_ascii=False,separators=(',',':'),allow_nan=False)
            stream.flush();os.fsync(stream.fileno())
        os.replace(temp,run/'manifest.json')
        directory_fd=os.open(run,os.O_RDONLY | getattr(os,'O_DIRECTORY',0))
        try: os.fsync(directory_fd)
        finally: os.close(directory_fd)
        # Re-read through the exact contract used by the dashboard/ETL reader.
        verified,_,rows=build_output_index(str(root.resolve()),run_id,'output')
        if verified!=schema or rows!=count: raise ValueError('VALIDATION_REVIEW_VERSION_MISMATCH')
        return {'run_id':run_id,'output_node_id':'output','row_count':count,'schema_json':schema,'counts':result['counts'],'materialized':True}
    except BaseException:
        shutil.rmtree(run)
        raise
