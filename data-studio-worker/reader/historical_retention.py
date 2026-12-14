"""Retire only SQL-authorized superseded candidates; keep audit and metadata."""
import json
import os
import shutil
import uuid
from pathlib import Path
from historical_artifact_lock import artifact_lock


def remove_superseded(root,lock_root,run_id,output_id):
    run_id=str(uuid.UUID(str(run_id)));output_id=str(uuid.UUID(str(output_id)))
    root=Path(root).resolve();run=root/run_id
    if not root.is_dir() or run.is_symlink() or not run.is_dir() or run.resolve()!=run:
        raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
    with artifact_lock(lock_root,output_id,exclusive=True):
        manifest=run/'manifest.json'
        if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size>1024*1024:
            raise ValueError('VALIDATION_RETIRE_MANIFEST_INVALID')
        doc=json.loads(manifest.read_text('utf-8'))
        if doc.get('version')!=1 or doc.get('run_id')!=run_id or not isinstance(doc.get('outputs'),list):
            raise ValueError('VALIDATION_RETIRE_MANIFEST_INVALID')
        outputs=[x for x in doc['outputs'] if isinstance(x,dict) and x.get('id')=='output']
        if len(outputs)!=1 or outputs[0].get('path')!='output-0':
            raise ValueError('VALIDATION_RETIRE_MANIFEST_INVALID')
        target=run/'output-0';quarantine=run/('.retired-'+output_id)
        if target.is_symlink() or quarantine.is_symlink() or (target.exists() and quarantine.exists()):
            raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
        if target.exists():
            if not target.is_dir() or not (target/'_SUCCESS').is_file(): raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
            for directory,dirs,files in os.walk(target,followlinks=False):
                if any((Path(directory)/name).is_symlink() for name in dirs+files): raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
            os.rename(target,quarantine)
        if quarantine.exists():
            if not quarantine.is_dir(): raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
            for directory,dirs,files in os.walk(quarantine,followlinks=False):
                if any((Path(directory)/name).is_symlink() for name in dirs+files): raise ValueError('VALIDATION_RETIRE_PATH_INVALID')
            shutil.rmtree(quarantine)
