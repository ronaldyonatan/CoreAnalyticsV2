"""Private upload resources. Pipeline documents persist only opaque references/schema."""
import hashlib
import json
import os
import shutil
import tempfile
import time
import uuid
from pathlib import Path

from app.integration_runtime.files import inspect, options, FileSourceError

ALLOWED_MIME={'csv':{'text/csv','application/csv','text/plain','application/octet-stream'},
              'xlsx':{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/octet-stream'}}

def root():
    path=Path(os.environ.get('STUDIO_FILE_SOURCE_ROOT',str(Path(__file__).resolve().parents[2]/'storage/file-sources')))
    if not path.is_absolute(): raise FileSourceError('FILE_STORAGE_INVALID')
    path.mkdir(parents=True,exist_ok=True,mode=0o700)
    return path.resolve()

def guid(value):
    try: return str(uuid.UUID(str(value)))
    except (ValueError,TypeError): raise FileSourceError('FILE_ID_INVALID') from None

def directory(actor,source_id):
    path=root()/guid(actor)/guid(source_id)
    if path.is_symlink() or not path.resolve().is_relative_to(root()): raise FileSourceError('FILE_STORAGE_INVALID')
    return path

def get(actor,source_id):
    path=directory(actor,source_id)
    try:
        with (path/'metadata.json').open() as stream: meta=json.load(stream)
    except FileNotFoundError: raise FileSourceError('FILE_SOURCE_NOT_FOUND') from None
    if meta['owner']!=guid(actor) or meta.get('expires_at') and meta['expires_at']<=time.time():
        raise FileSourceError('FILE_SOURCE_EXPIRED')
    return meta

def upload(actor,file,config,reusable=False,replace_id=None):
    config=options(config);kind=Path(file.filename or '').suffix.lower().lstrip('.')
    if kind not in ALLOWED_MIME or file.mimetype not in ALLOWED_MIME[kind]: raise FileSourceError('FILE_FORMAT_INVALID')
    actor=guid(actor);source_id=guid(replace_id) if replace_id else str(uuid.uuid4())
    old=get(actor,source_id) if replace_id else None
    if old and not old['reusable']: raise FileSourceError('FILE_SOURCE_NOT_REUSABLE')
    parent=root()/actor
    if parent.is_symlink():raise FileSourceError('FILE_STORAGE_INVALID')
    parent.mkdir(mode=0o700,exist_ok=True)
    temp=Path(tempfile.mkdtemp(prefix='.upload-',dir=parent))
    try:
        path=temp/'content';size=0;digest=hashlib.sha256()
        limit=int(os.getenv('STUDIO_FILE_UPLOAD_MAX_BYTES',str(20*1024*1024)))
        with path.open('xb') as target:
            os.chmod(path,0o600)
            while chunk:=file.stream.read(65536):
                size+=len(chunk)
                if size>limit: raise FileSourceError('FILE_UPLOAD_TOO_LARGE')
                target.write(chunk);digest.update(chunk)
        if not size: raise FileSourceError('FILE_FORMAT_INVALID')
        preview=inspect(path,kind,config)
        if old and old['columns']!=preview['columns']: raise FileSourceError('FILE_SCHEMA_CHANGED')
        # Immutable generations make replacement safe for already bound runs.
        generation=uuid.uuid4().hex
        meta={'source_id':source_id,'owner':actor,'kind':kind,'name':Path(file.filename).name[:150],
              'options':config,'columns':preview['columns'],'row_count':preview['row_count'],
              'reusable':bool(reusable or old),'expires_at':None if reusable or old else time.time()+86400,
              'created_at':time.time(),'generation':generation,'sha256':digest.hexdigest()}
        target=directory(actor,source_id);target.mkdir(mode=0o700,exist_ok=True)
        path.rename(target/generation)
        (temp/'metadata.json').write_text(json.dumps(meta));os.chmod(temp/'metadata.json',0o600)
        # Local API runs as root. Only the worker's read-only mount needs group access.
        if os.getenv('STUDIO_FILE_WORKER_GROUP') == '185' and os.geteuid() == 0:
            for entry in (parent, target, target/generation, temp/'metadata.json'):
                os.chown(entry, -1, 185)
                entry.chmod(0o750 if entry.is_dir() else 0o640)
        (temp/'metadata.json').replace(target/'metadata.json')
        return {**public(meta),'preview':preview}
    finally: shutil.rmtree(temp,ignore_errors=True)

def public(meta):
    return {k:meta[k] for k in ('source_id','name','kind','options','columns','row_count','reusable','expires_at')}

def bind(actor,source):
    meta=get(actor,source['file_source_id'])
    if source['schema']!=meta['columns']: raise FileSourceError('FILE_SCHEMA_CHANGED')
    return {'id':source['id'],'kind':'file','path':str(directory(actor,meta['source_id'])/meta['generation']),
            'format':meta['kind'],'options':meta['options'],'columns':meta['columns'],'sha256':meta['sha256']}

def cleanup(now=None):
    now=time.time() if now is None else now;removed=0
    for actor in root().iterdir():
        if actor.is_symlink() or not actor.is_dir(): continue
        for source in actor.iterdir():
            if source.is_symlink() or not source.is_dir(): continue
            try:
                metadata=json.loads((source/'metadata.json').read_text())
                expired=metadata.get('expires_at') is not None and metadata['expires_at']<now-3600
            except (OSError,ValueError):
                if not source.name.startswith('.upload-'):continue
                expired=source.stat().st_mtime<now-86400
            if expired: shutil.rmtree(source);removed+=1
            elif not source.name.startswith('.upload-'):
                for generation in source.iterdir():
                    if generation.name not in ('metadata.json',metadata.get('generation')) and not generation.is_symlink() and generation.is_file() and generation.stat().st_mtime<now-86400:
                        generation.unlink();removed+=1
    return removed
