"""Local-only queue consumer. No Flask sessions or native Studio catalog access."""
import os
import tempfile
import time
from pathlib import Path
from uuid import UUID, uuid4

import pyarrow.parquet as pq
from psycopg.types.json import Jsonb
from app.routes.local_organizations import Problem
from app.routes.local_organization_studio import ROOT, checked, query, read_parquet, transform
from app.services.core_pg_pool import connect
from app.services.studio_native_pipeline_worker_main import configuration


def forensic(current, previous, keys, revision):
    names = current.column_names
    if previous is not None and not previous.schema.equals(current.schema):
        raise Problem('COLUMNS')
    if not all(k in names for k in keys):
        raise Problem('KEYS')
    positions = [names.index(k) for k in keys]
    examples = []
    def index(table):
        unique = {}
        duplicates = missing = 0
        if table is None:
            return unique,0,0
        for i,row in enumerate(zip(*(c.to_pylist() for c in table.columns))):
            key = tuple(row[pos] for pos in positions)
            if any(v is None or not str(v).strip() for v in key):
                missing+=1
            elif key in unique:
                duplicates+=1
            else:
                unique[key]=i
                continue
            if len(examples)<10:
                examples.append(dict(issue='missing' if key not in unique else 'duplicate',
                                     row=i+1,first=unique.get(key,-1)+1,version=revision if table is current else revision-1,
                                     key=[str(v)[:80] for v in key]))
        return unique,duplicates,missing

    new,dup,nulls=index(current)
    old,old_dup,old_nulls=index(previous)
    info=dict(revision=revision,rows=current.num_rows,duplicates=dup,missing=nulls,
              oldDuplicates=old_dup,oldMissing=old_nulls,examples=examples)
    if dup or nulls or old_dup or old_nulls:
        return dict(info,state='invalid')
    if previous is None:
        return dict(info,state='baseline')
    added,removed=new.keys()-old.keys(),old.keys()-new.keys()
    changed=0
    # Compare typed values instead of concatenating composite keys.
    for key in new:
        if key not in old:
            continue
        diffs=[]
        for col,name in enumerate(names):
            a=previous.column(col)[old[key]].as_py()
            b=current.column(col)[new[key]].as_py()
            if a!=b:
                diffs.append(dict(field=name,before=str(a)[:120],after=str(b)[:120]))
                if len(examples)>=10 or len(diffs)>=5:
                    break
        if diffs:
            changed+=1
            if len(examples)<10:
                examples.append(dict(issue='changed',key=[str(v)[:80] for v in key],values=diffs))
    for label,group in [('added',added),('removed',removed)]:
        for key in group:
            if len(examples)>=10:
                break
            examples.append(dict(issue=label,key=[str(v)[:80] for v in key]))
    return dict(info,state='changes' if added or removed or changed else 'clean',
                added=len(added),removed=len(removed),changed=changed)


def spark_table(folder, source, cfg):
    from pyspark.sql import SparkSession, functions as F
    path=folder/(UUID(source).hex+'.parquet')
    if path.is_symlink() or not path.is_file():
        raise Problem('STORAGE')
    session=(SparkSession.builder.master('local[2]').appName('Organization Studio')
             .config('spark.ui.enabled','false').config('spark.ui.showConsoleProgress','false')
             .config('spark.driver.bindAddress','127.0.0.1').config('spark.driver.memory','640m')
             .config('spark.sql.shuffle.partitions','2').config('spark.sql.ansi.enabled','true')
             .config('spark.sql.warehouse.dir','/tmp/tenant-spark').getOrCreate().newSession())
    df=session.read.parquet(str(path))
    cols={name:'c'+str(i) for i,name in enumerate(df.columns)}
    df=df.toDF(*cols.values())
    if cfg.get('filter'):
        df=df.where(F.col(cols[cfg['filter']]).cast('string')==F.lit(cfg['value']))
    group=cols[cfg['group']]
    method=cfg['method']
    if method=='count':
        agg=F.count(F.lit(1))
        label='count_all'
    else:
        value=F.col(cols[cfg['metric']])
        agg={'sum':F.sum,'avg':F.avg,'min':F.min,'max':F.max}[method](value)
        label=cfg['metric']+'_'+method
    with tempfile.TemporaryDirectory() as tmp:
        out=Path(tmp)/'output'
        df.groupBy(group).agg(agg.alias('value')).orderBy(group).coalesce(1).write.parquet(str(out))
        result=pq.read_table(next(out.glob('part-*.parquet'))).rename_columns([cfg['group'],label])
        if not result.num_rows:
            raise Problem('EMPTY')
        return checked(result)


def run(job, finish):
    org=UUID(job['org'])
    folder=ROOT/org.hex
    if folder.is_symlink() or not folder.is_dir():
        raise Problem('STORAGE')
    plan=job['plan'] or {}
    if plan.get('task')=='check':
        new=read_parquet(folder,job['current'])
        old=read_parquet(folder,job['source']) if job['source'] else None
        finish(forensic(new,old,plan['keys'],job['revision']))
        return
    cfg=job['config']
    if job['kind']=='dataset':
        connection=job['connection']
        table=query(org, connection['config'],connection['credential'],cfg)
        if not table.schema.equals(read_parquet(folder,job['current']).schema):
            raise Problem('COLUMNS')
    elif cfg.get('engine')=='spark':
        table=spark_table(folder,job['source'],cfg)
    else:
        table=transform(read_parquet(folder,job['source']),cfg)
    version=uuid4()
    tmp=folder/(version.hex+'.tmp')
    path=folder/(version.hex+'.parquet')
    try:
        with tmp.open('xb') as stream:
            pq.write_table(table,stream,compression='snappy')
            stream.flush()
            os.fsync(stream.fileno())
        os.link(tmp,path)
        result=finish(dict(snapshot=str(version),bytes=path.stat().st_size,rows=table.num_rows,
                           fields=[dict(name=f.name,type=str(f.type)) for f in table.schema]))
        # A stale revision or expired lease never becomes visible. If commit is
        # ambiguous, leave the unique output intact for reconciliation.
        if not result or result.get('error'):
            path.unlink(missing_ok=True)
    finally:
        tmp.unlink(missing_ok=True)


def main():
    options,root=configuration(os.environ)
    if root!=ROOT or options['host']!='postgres-db' or os.getenv('CORE_LOCAL_ORGANIZATIONS')!='YES_LOCAL_ONLY':
        raise RuntimeError('Local worker disabled')

    def rpc(op, **args):
        with connect(**options) as db:
            return db.execute('SELECT ca_saas.local_studio_work(%s,%s)',(op,Jsonb(args))).fetchone()[0]

    print('Organization Studio worker ready',flush=True)
    while True:
        try:
            job=rpc('claim')
            if not job:
                time.sleep(5)
                continue
            def finish(result):
                return rpc('finish',result=result,**{k:job[k] for k in ('job','lease','org','current','source')})
            try:
                run(job,finish)
            except Exception as exc:
                print('Organization job failed',type(exc).__name__,getattr(exc,'sqlstate',''),flush=True)
                finish(dict(error=exc.code if isinstance(exc,Problem) else 'EXECUTION'))
        except Exception as exc:
            print('Organization queue failed',type(exc).__name__,getattr(exc,'sqlstate',''),flush=True)
            time.sleep(10)


if __name__=='__main__':
    main()
