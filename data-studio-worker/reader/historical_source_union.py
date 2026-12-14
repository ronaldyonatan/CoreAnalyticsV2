"""Build an immutable local union with a source discriminator.

Callers must authorize and pin all complete inputs. This module does not
publish a dataset or change the active snapshot.
"""
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
import duckdb

SOURCE_COLUMN='__ca_source_id'


def build_union(sources, destination):
    if not isinstance(sources,list) or not 2 <= len(sources) <= 100:
        raise ValueError('VALIDATION_SOURCES_INVALID')
    ids=[]; files=[]
    for item in sources:
        if not isinstance(item,dict) or set(item)!={'source_id','directory'}:
            raise ValueError('VALIDATION_SOURCES_INVALID')
        source=item['source_id']
        if not isinstance(source,str) or not source.strip() or len(source)>128 or '\x00' in source or source != source.strip():
            raise ValueError('VALIDATION_SOURCE_ID_INVALID')
        ids.append(source)
        directory=Path(item['directory']).resolve()
        paths=sorted(directory.glob('part-*.parquet'))
        if not directory.is_dir() or not (directory/'_SUCCESS').is_file() or not paths or any(p.is_symlink() or not p.is_file() for p in paths):
            raise ValueError('VALIDATION_SNAPSHOT_INCOMPLETE')
        files.append([str(p) for p in paths])
    if len(ids)!=len(set(ids)):
        raise ValueError('VALIDATION_DUPLICATE_SOURCE')
    dest=Path(destination)
    if not dest.is_absolute() or not dest.parent.is_dir() or dest.exists() or dest.is_symlink():
        raise ValueError('VALIDATION_UNION_DESTINATION_INVALID')
    with TemporaryDirectory(prefix='.union-',dir=dest.parent) as stage:
        stage_path=Path(stage)
        with TemporaryDirectory(prefix='coreanalytics-union-') as scratch:
            con=duckdb.connect(':memory:')
            try:
                con.execute('SET temp_directory = ?', [scratch])
                con.execute("SET threads=1; SET memory_limit='768MB'; SET max_temp_directory_size='4GB'")
                baseline=None
                for index,partitions in enumerate(files):
                    view='source_'+str(index)
                    con.from_parquet(partitions).create_view(view)
                    schema=con.execute('DESCRIBE '+view).fetchall()
                    columns=[(row[0],row[1]) for row in schema]
                    if len({name.casefold() for name,_ in columns})!=len(columns) or any(name.casefold()==SOURCE_COLUMN for name,_ in columns):
                        raise ValueError('VALIDATION_SOURCE_COLUMN_CONFLICT')
                    if baseline is None: baseline=columns
                    elif columns!=baseline: raise ValueError('VALIDATION_SOURCE_SCHEMA_MISMATCH')
                sql=' UNION ALL '.join(f'SELECT ? AS "{SOURCE_COLUMN}", * FROM source_{i}' for i in range(len(ids)))
                con.execute('COPY ('+sql+') TO ? (FORMAT PARQUET, COMPRESSION ZSTD)',[*ids,str(stage_path/'part-00000.parquet')])
            finally:
                con.close()
        # mkdir is exclusive: never replace an existing output. Readers must
        # require _SUCCESS, which is created only after the data file is linked.
        os.mkdir(dest,0o700)
        try:
            os.link(stage_path/'part-00000.parquet',dest/'part-00000.parquet')
            (dest/'_SUCCESS').touch(mode=0o600,exist_ok=False)
        except BaseException:
            shutil.rmtree(dest)
            raise
