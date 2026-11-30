#!/usr/bin/env python3
"""E6-C non-secret SQL Server snapshot -> isolated PostgreSQL staging.

Requires pyodbc ONLY for export; import uses docker exec psql and no DB credentials.
NEVER exports encrypted_password/key_bytes/nonce/other secrets. Never enables PG provider.
"""
from __future__ import annotations
import argparse
import base64
from collections import Counter
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

EXPECTED = {'ownership':42,'sharing':3,'admin_groups':1,'connections':8,'datasets':13}
SELECTS = {
 'ownership': '''SELECT object_type, CONVERT(varchar(36),object_id) object_id,
 CONVERT(varchar(36),owner_user_id) owner_user_id, created_at_utc, updated_at_utc
 FROM studio.object_ownership''',
 'sharing': '''SELECT CONVERT(varchar(36),access_id) access_id,object_type,
 CONVERT(varchar(36),object_id) object_id,principal_type,
 CONVERT(varchar(36),principal_id) principal_id,access_role,
 CONVERT(varchar(36),granted_by_user_id) granted_by_user_id,granted_at_utc
 FROM studio.object_access''',
 'admin_groups': '''SELECT CONVERT(varchar(36),group_id) group_id,configured_at_utc
 FROM studio.object_access_admin_group''',
 'connections': '''SELECT CONVERT(varchar(36),connection_id) connection_id,
 connection_name,connection_type,server_host,server_port,database_name,
 auth_type,login_username,encryption_key_version,encrypt_transport,
 trust_server_certificate,connection_timeout_seconds,is_active,created_by,
 created_at,updated_by,updated_at,
 CASE WHEN encrypted_password IS NULL THEN CAST(0 AS int) ELSE CAST(1 AS int) END has_encrypted_password
 FROM studio.connection''',
 'datasets': '''SELECT CONVERT(varchar(36),dataset_id) dataset_id,dataset_name,
 description,CONVERT(varchar(36),connection_id) connection_id,source_schema,
 source_name,source_type,access_mode,storage_status,created_by,created_at,
 CONVERT(varchar(36),active_ingest_output_version_id) active_ingest_output_version_id
 FROM studio.dataset'''
}

def encode(value):
 if isinstance(value,(datetime,date)):
  return value.isoformat()
 if isinstance(value,uuid.UUID):
  return str(value)
 if isinstance(value,bytes):
  raise ValueError('Refusing to export binary data')
 raise TypeError(type(value).__name__)

def validate(doc, strict=True):
 if set(doc) != {'snapshot_id','source_name','collected_at_utc','rows'} or doc['source_name'] != 'CoreAnalytics':
  raise ValueError('Invalid snapshot envelope')
 uuid.UUID(doc['snapshot_id'])
 rows=doc['rows']
 if set(rows) != set(SELECTS) or not all(isinstance(x,list) for x in rows.values()):
  raise ValueError('Unexpected snapshot tables')
 if strict:
  for key, expected in EXPECTED.items():
   if len(rows[key]) != expected:
    raise ValueError(f'Source changed: {key} count {len(rows[key])} != {expected}; stop and reassess')
 def unique(kind, keys):
  identifiers=[tuple(str(row[k]).lower() for k in keys) for row in rows[kind]]
  if len(identifiers)!=len(set(identifiers)):
   raise ValueError(f'Duplicate {kind} identifiers')
 unique('ownership',['object_type','object_id'])
 unique('connections',['connection_id'])
 unique('datasets',['dataset_id'])
 unique('sharing',['access_id'])
 owners={(r['object_type'].upper(),r['object_id'].lower()) for r in rows['ownership']}
 for r in rows['sharing']:
  if (r['object_type'].upper(),r['object_id'].lower()) not in owners:
   raise ValueError('Orphan sharing entry')
 connections={r['connection_id'].lower() for r in rows['connections']}
 for d in rows['datasets']:
  if d['connection_id'].lower() not in connections:
   raise ValueError('Dataset has missing connection')
 for c in rows['connections']:
  if not str(c['created_by']):
   raise ValueError('Connection has empty creator')
  uuid.UUID(c['created_by'])
  if not c['has_encrypted_password']:
   raise ValueError('Connection without encrypted password: reassess')
 # Reject any accidental non-allowlisted column or secret.
 allowed={
 'ownership': {'object_type','object_id','owner_user_id','created_at_utc','updated_at_utc'},
 'sharing': {'access_id','object_type','object_id','principal_type','principal_id','access_role','granted_by_user_id','granted_at_utc'},
 'admin_groups': {'group_id','configured_at_utc'},
 'connections': {'connection_id','connection_name','connection_type','server_host','server_port','database_name','auth_type','login_username','encryption_key_version','encrypt_transport','trust_server_certificate','connection_timeout_seconds','is_active','created_by','created_at','updated_by','updated_at','has_encrypted_password'},
 'datasets': {'dataset_id','dataset_name','description','connection_id','source_schema','source_name','source_type','access_mode','storage_status','created_by','created_at','active_ingest_output_version_id'}}
 for key, values in rows.items():
  for item in values:
   if not isinstance(item,dict) or set(item)!=allowed[key]:
    raise ValueError(f'Unexpected columns in {key}; refusing to stage')
 return {k:len(v) for k,v in rows.items()}

def do_export(path):
 try: import pyodbc
 except ImportError as exc: raise RuntimeError('Install pyodbc for source export (pip install pyodbc)') from exc
 cn=os.environ.get('E6C_SQLSERVER_ODBC_CONNECTION_STRING')
 if not cn: raise RuntimeError('Set E6C_SQLSERVER_ODBC_CONNECTION_STRING in your local shell; never upload it')
 # ODBC read-only request; SQL SELECTs only, no executable stored procedures.
 rows={}
 with pyodbc.connect(cn,timeout=10,autocommit=False) as db:
  cur=db.cursor()
  cur.execute('SET TRANSACTION ISOLATION LEVEL SNAPSHOT') if os.environ.get('E6C_SOURCE_SNAPSHOT_ISOLATION')=='1' else None
  for name,sql in SELECTS.items():
   cur.execute(sql)
   columns=[d[0] for d in cur.description]
   rows[name]=[dict(zip(columns,r)) for r in cur.fetchall()]
  db.rollback()
 doc={'snapshot_id':str(uuid.uuid4()), 'source_name':'CoreAnalytics',
      'collected_at_utc':datetime.now(timezone.utc).isoformat(), 'rows':rows}
 # Normalize date/timestamp, then validate the actual serialized document.
 doc=json.loads(json.dumps(doc,default=encode,ensure_ascii=False))
 counts=validate(doc)
 if path.exists(): raise FileExistsError(f'Refusing to overwrite: {path}')
 flags=os.O_WRONLY|os.O_CREAT|os.O_EXCL
 fd=os.open(path,flags,0o600)
 with os.fdopen(fd,'w',encoding='utf-8') as f:
  json.dump(doc,f,ensure_ascii=False,indent=2)
 print('PASS: Source snapshot exported locally; no encrypted passwords or tokens')
 print('COUNTS:',counts)
 print('PRIVATE FILE:',path)

def do_import(path):
 doc=json.loads(path.read_text(encoding='utf-8'))
 counts=validate(doc)
 data=base64.b64encode(json.dumps(doc,ensure_ascii=False).encode()).decode()
 # Protect against DB mis-targeting: hardcoded database, SQL guard and no app role access.
 sql=f'''\\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'Refusing wrong database %', current_database();
 END IF;
 IF to_regclass('ca_studio.e6c_snapshot') IS NULL THEN
  RAISE EXCEPTION 'Run migration 026 first';
 END IF;
END $$;
INSERT INTO ca_studio.e6c_snapshot (snapshot_id,collected_at_utc,source_name,payload)
SELECT (j->>'snapshot_id')::uuid,(j->>'collected_at_utc')::timestamptz,
       j->>'source_name',j->'rows'
FROM (SELECT convert_from(decode('{data}','base64'),'UTF8')::jsonb AS j) q;
COMMIT;
'''
 p=subprocess.run(['docker','exec','-i','postgres-db','psql','-U','postgres',
 '-d','coreanalytics_c1_test','-v','ON_ERROR_STOP=1'],input=sql,text=True,capture_output=True)
 if p.returncode:
  raise RuntimeError('Stage import failed: '+p.stderr[-1200:])
 print('PASS: Isolated staging committed (NOT active metadata tables)')
 print('COUNTS:',counts)
 print('SNAPSHOT ID:',doc['snapshot_id'])

if __name__=='__main__':
 ap=argparse.ArgumentParser()
 group=ap.add_mutually_exclusive_group(required=True)
 group.add_argument('--export',type=Path)
 group.add_argument('--import-snapshot',dest='import_snapshot',type=Path)
 ns=ap.parse_args()
 try:
  if ns.export: do_export(ns.export)
  else: do_import(ns.import_snapshot)
 except Exception as exc:
  print('STOP:',exc,file=sys.stderr)
  sys.exit(1)
