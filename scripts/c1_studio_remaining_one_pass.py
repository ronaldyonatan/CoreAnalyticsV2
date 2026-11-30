#!/usr/bin/env python3
"""C1 Data Studio: one-command guarded native metadata snapshot and parity.

Copies the *current* source definitions available through existing read APIs into
PostgreSQL shadow object_document rows; never activates executors or providers.
The source list isn't a proof of a complete global BEAM inventory.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import getpass
import hashlib
import importlib.util
import json
import os
import re
import secrets
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
MODULE = ROOT / 'scripts' / 'c1_studio_next_modules_shadow_import.py'
REPORT_DIR = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-studio-one-pass'
TYPES = ('DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD')
COUNTS = {'DATASET':13, 'PIPELINE':8, 'CHART':3, 'SCHEDULE':7, 'DASHBOARD':2}
CONSENT = 'IMPORT DATA STUDIO DEFINITIONS MAIN'
SECRET_NAMES = frozenset(('password','passwd','secret','token','apikey','accesstoken',
   'refreshtoken','privatekey','clientsecret','credential','credentials',
   'encryptedpassword','encryptedpasswordbase64','bearertoken','connectionstring'))
DATASET_KEYS = frozenset(('dataset_id','dataset_name','name','description','access_mode',
 'connection_id','connector_type','connection_type','source_schema','source_name',
 'source_type','schema_json','dataset_code','dataset_type','query_type','query_mode',
 'created_by','created_at','updated_at','version','status','tags','row_count',
 'storage_mode','storage_type','last_processed_at','owner_user_id'))
SCHEDULE_KEYS = frozenset(('schedule_id','schedule_name','name','target_type',
 'target_id','pipeline_version','frequency','interval_minutes','time_of_day',
 'week_day','month_day','enabled','week_days_mask','repeat_minutes','created_by',
 'created_at','updated_at','version','timezone','next_run_utc','last_run_utc'))

class Stop(RuntimeError):
    pass

def abort(code):
    raise Stop(code)

def say(message):
    print(message,flush=True)

def load_mod(path,name):
    if not path.is_file(): abort('REQUIRED_EXISTING_SCRIPT_MISSING')
    spec=importlib.util.spec_from_file_location(name,path)
    if spec is None or spec.loader is None: abort('EXISTING_SCRIPT_IMPORT_ERROR')
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def source_restricted(value,depth=0):
    if depth>30: abort('SOURCE_NESTING_TOO_DEEP')
    if isinstance(value,dict):
        for key,val in value.items():
            if not isinstance(key,str): abort('SOURCE_FIELD_INVALID')
            clean=re.sub(r'[^a-z0-9]','',key.lower())
            if clean in SECRET_NAMES: abort('SOURCE_DOCUMENT_CONTAINS_SECRET_FIELD')
            source_restricted(val,depth+1)
    elif isinstance(value,list):
        if len(value)>5000:abort('SOURCE_ARRAY_TOO_LARGE')
        for item in value: source_restricted(item,depth+1)
    elif not (value is None or isinstance(value,(str,int,float,bool))):
        abort('SOURCE_DOCUMENT_NON_JSON_VALUE')

def sanitized_list(row, allowed):
    if not isinstance(row,dict):abort('LIST_ROW_INVALID')
    out={k:v for k,v in row.items() if k in allowed}
    source_restricted(out)
    return out

def as_version(value,kind):
    if isinstance(value,bool):abort(kind+'_VERSION_INVALID')
    try:
        n=int(value)
        if str(n)!=str(value).strip() or not 1<=n<=2147483647:raise ValueError()
        return n
    except (ValueError,TypeError):
        abort(kind+'_VERSION_INVALID')

def uuid_str(value):
    try:return str(uuid.UUID(str(value)))
    except (ValueError,TypeError,AttributeError):abort('REFERENCE_UUID_INVALID')

def bounded(fn,label):
    for attempt in range(2):
        try:
            with open(os.devnull,'w') as silent,contextlib.redirect_stdout(silent),contextlib.redirect_stderr(silent):
                return fn()
        except Exception:
            if attempt==0:time.sleep(1)
    abort('BEAM_'+label+'_UNAVAILABLE')

def get_definitions(source,actor):
    from app.services.studio_pipelines import pipeline_store
    from app.services.studio_charts import get_chart
    from app.services.studio_dashboard_designer import get_dashboard
    out={};all_ids={kind:{uuid_str(rec[{ 'DATASET':'dataset_id','PIPELINE':'pipeline_id','CHART':'chart_id',
                               'SCHEDULE':'schedule_id','DASHBOARD':'dashboard_id'}[kind]])
                               for rec in source[kind]} for kind in TYPES}
    for kind in TYPES:
        items=[]
        for record in source[kind]:
            key={'DATASET':'dataset_id','PIPELINE':'pipeline_id','CHART':'chart_id',
                 'SCHEDULE':'schedule_id','DASHBOARD':'dashboard_id'}[kind]
            oid=uuid_str(record.get(key))
            if kind=='DATASET':
                doc=sanitized_list(record,DATASET_KEYS)
                if 'dataset_id' not in doc:abort('DATASET_ID_MISSING')
                # Dataset LIST does not prove complete SQL-script or storage definition.
                kind_state='CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'
                ver=as_version(record['version'],kind) if record.get('version') is not None else 1
                # Preserve optional connection reference as catalog evidence;
                # actual connection access is not activated in this phase.
            elif kind=='SCHEDULE':
                doc=sanitized_list(record,SCHEDULE_KEYS)
                if 'schedule_id' not in doc:abort('SCHEDULE_ID_MISSING')
                target_type=str(doc.get('target_type') or '').upper()
                if target_type in ('STORED','PIPELINE'):
                    expected_kind='DATASET' if target_type=='STORED' else 'PIPELINE'
                    if uuid_str(doc.get('target_id')) not in all_ids[expected_kind]:
                        abort('SCHEDULE_TARGET_NOT_IN_VISIBLE_CATALOG')
                else:abort('SCHEDULE_TARGET_TYPE_UNVERIFIED')
                kind_state='LIST_SNAPSHOT_EXECUTION_DISABLED'
                ver=as_version(record['version'],kind) if record.get('version') is not None else 1
            elif kind=='PIPELINE':
                data=bounded(lambda:pipeline_store.get(actor,oid),kind+'_GET')
                if uuid_str(data.get('pipeline_id'))!=oid:abort('PIPELINE_DETAIL_ID_MISMATCH')
                ver=as_version(data.get('version'),kind)
                doc=data.get('document')
                kind_state='CURRENT_DEFINITION_NOT_HISTORY'
            elif kind=='CHART':
                data=bounded(lambda:get_chart(actor,oid),kind+'_GET')
                if uuid_str(data.get('chart_id'))!=oid:abort('CHART_DETAIL_ID_MISMATCH')
                ver=as_version(data.get('version'),kind)
                doc=data.get('config')
                if not isinstance(doc,dict):abort('CHART_CONFIG_INVALID')
                if str(doc.get('dataset_kind','')).upper()=='DIRECT':
                    if uuid_str(doc.get('dataset_id')) not in all_ids['DATASET']:
                        abort('CHART_DIRECT_DATASET_NOT_IN_VISIBLE_CATALOG')
                kind_state='CURRENT_DEFINITION_NOT_HISTORY'
            else:
                data=bounded(lambda:get_dashboard(actor,oid),kind+'_GET')
                if uuid_str(data.get('dashboard_id'))!=oid:abort('DASHBOARD_DETAIL_ID_MISMATCH')
                ver=as_version(data.get('version'),kind)
                doc=data.get('document')
                if not isinstance(doc,dict):abort('DASHBOARD_DOCUMENT_INVALID')
                for chart in doc.get('cards',[]):
                    if uuid_str(chart.get('chart_id')) not in all_ids['CHART']:
                        abort('DASHBOARD_CHART_NOT_IN_VISIBLE_CATALOG')
                kind_state='CURRENT_DEFINITION_NOT_HISTORY'
            source_restricted(doc)
            packed={'source':'BEAM','scope':'ACTOR_VISIBLE_ONLY',
                    'definition_state':kind_state,'source_version':ver,'definition':doc}
            encoded=json.dumps(packed,ensure_ascii=False,allow_nan=False,separators=(',',':'),sort_keys=True)
            if len(encoded.encode('utf-8'))>6500000:abort(kind+'_DOCUMENT_TOO_LARGE')
            items.append({'type':kind,'id':oid,'version':ver,'document':packed,
                          'sha256':hashlib.sha256(encoded.encode('utf-8')).hexdigest()})
        out[kind]=sorted(items,key=lambda x:x['id'])
        say('SOURCE_'+kind+': PASS definitions/snapshots='+str(len(items)))
    return out

def verify_shadow(pg,mod,actor,users,groups,admins,source,normalized):
    # Reuse the existing exhaustive 13-table and permission preflight, enabling
    # its dedicated "existing shadow" mode without allowing nonempty documents.
    actor2,_,_,admin2=mod.preflight(pg,allow_existing=True)
    if actor2!=actor or admin2!=admins:abort('ADMIN_ACTOR_CHANGED')
    seen=0
    for kind in TYPES:
        rows=pg.execute('''SELECT c.object_id::text AS id,c.object_name AS name,
            c.object_status,c.current_version,o.owner_user_id::text AS owner
            FROM ca_studio.object_catalog c JOIN ca_studio.object_owner o
            ON o.object_id=c.object_id AND o.object_type=c.object_type
            WHERE c.object_type=%s''',(kind,)).fetchall()
        if len(rows)!=COUNTS[kind]:abort(kind+'_PG_SHADOW_COUNT_CHANGED')
        indexed={r['id']:r for r in rows}
        for item in normalized[kind]:
            saved=indexed.get(item['id'])
            if not saved or saved['name']!=item['name'] or saved['owner']!=item['owner']:
                abort(kind+'_PG_SHADOW_SOURCE_MISMATCH')
            if saved['object_status']!='SHADOW_CATALOG_ONLY' or saved['current_version']!=1:
                abort(kind+'_PG_SHADOW_STATUS_UNEXPECTED')
        allshares=pg.execute('''SELECT object_id::text AS id,principal_type,
            principal_id::text AS principal_id,access_role,granted_by::text AS granted_by
            FROM ca_studio.object_share WHERE object_type=%s''',(kind,)).fetchall()
        expected={(it['id'],s['principal_type'],s['principal_id'],s['access_role'],s['granted_by'])
                  for it in normalized[kind] for s in it['shares']}
        actual={(r['id'],r['principal_type'],r['principal_id'],r['access_role'],r['granted_by']) for r in allshares}
        if actual!=expected:abort(kind+'_PG_SHADOW_SHARING_MISMATCH')
        checkpoints=pg.execute('''SELECT object_count,validated FROM ca_studio.import_checkpoint
          WHERE object_type=%s AND source_system='BEAM' ''',(kind,)).fetchall()
        if len(checkpoints)!=1 or checkpoints[0]['object_count']!=COUNTS[kind] or checkpoints[0]['validated'] is not False:
            abort(kind+'_PG_CHECKPOINT_CHANGED')
        seen+=len(rows)
    if seen!=33:abort('EXPECTED_33_OBJECTS_MISSING')
    if pg.execute('SELECT count(*) AS n FROM ca_studio.object_catalog').fetchone()['n']!=41:
        abort('CATALOG_41_EXPECTED')
    if pg.execute('SELECT count(*) AS n FROM ca_studio.object_share WHERE object_type<>\'CONNECTION\'').fetchone()['n']!=3:
        abort('EXPECTED_3_SHARED_GRANTS_CHANGED')
    if pg.execute('SELECT count(*) AS n FROM ca_studio.connection_vault').fetchone()['n']!=0:
        abort('VAULT_SHOULD_BE_EMPTY')
    if pg.execute('SELECT count(*) AS n FROM ca_studio.object_document').fetchone()['n']!=0:
        abort('DOCUMENTS_ALREADY_EXIST_REFUSE_OVERWRITE')
    return seen

def write_report(result):
    REPORT_DIR.mkdir(parents=True,exist_ok=True,mode=0o700)
    os.chmod(REPORT_DIR,0o700)
    name=REPORT_DIR/('remaining_one_pass_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(3)+'.json')
    with name.open('x',encoding='utf-8') as file:
        os.fchmod(file.fileno(),0o600)
        json.dump(result,file,indent=2,sort_keys=True)
        file.write('\n')
    say('REPORT: '+str(name))

def selftest():
    assert len(TYPES)==5 and sum(COUNTS.values())==33
    assert as_version('3','CHART')==3
    assert sanitized_list({'dataset_id':'x','password':'not copied','access_mode':'DIRECT'},DATASET_KEYS)=={'dataset_id':'x','access_mode':'DIRECT'}
    try:source_restricted({'private_key':'not allowed'})
    except Stop:pass
    else:raise AssertionError('Secret-field scanning must stop')
    try:as_version('1.1','CHART')
    except Stop:pass
    else:raise AssertionError('Version must be integer')
    say('PASS_C1_STUDIO_REMAINING_ONE_PASS_SELFTEST')

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true',help='Explicit backup + single-transaction shadow document import')
    parser.add_argument('--selftest',action='store_true')
    args=parser.parse_args()
    if args.selftest:return selftest()
    mod=load_mod(MODULE,'c1_studio_existing_shadow_module')
    existing=mod.load_existing_importer()
    result={'status':'STARTED','target':'coreanalytics.ca_studio','scope':'ACTOR_VISIBLE_ONLY',
       'api_provider_switch':False,'app_role_grants_modified':False,
       'beam_write_operations':False,'live_scheduler_enabled':False,
       'source_credentials_migrated':False,'history_versions_migrated':False,
       'global_catalog_completeness_proven':False,'data_studio_write_fence_changed':False}
    try:
        password=getpass.getpass('Password PostgreSQL postgres (MAIN 127.0.0.1:5433): ')
        if not password:abort('PG_PASSWORD_EMPTY')
        with existing.pg_connect(password,read_only=True) as pg:
            actor,users,groups,admin=mod.preflight(pg,allow_existing=True)
        say('PASS_C1_ONE_PASS_MAIN_SHADOW_PREFLIGHT')
        mod.load_backend_env()
        say('BEAM: verifying five catalog lists and signed ownership (READ ONLY)...')
        source=mod.list_sources(actor)
        normalized=mod.normalize_source(source,actor,users,groups)
        say('PASS_C1_ONE_PASS_SIGNED_SOURCE_OWNERSHIP')
        say('BEAM: reading current definitions and safe snapshots...')
        documents=get_definitions(source,actor)
        with existing.pg_connect(password,read_only=True) as pg:
            verify_shadow(pg,mod,actor,users,groups,admin,source,normalized)
        say('PASS_C1_ONE_PASS_SOURCE_TO_PG_CATALOG_PARITY: objects=33, shares=3')
        counts={kind:len(documents[kind]) for kind in TYPES}
        digest=hashlib.sha256(''.join(x['sha256'] for kind in TYPES for x in documents[kind]).encode()).hexdigest()
        result.update(status='READY_FOR_APPROVAL',definitions=counts,manifest_sha256=digest,
                      full_current_definitions={'PIPELINE':8,'CHART':3,'DASHBOARD':2},
                      list_snapshots_only={'DATASET':13,'SCHEDULE':7})
        say('CURRENT DEFINITIONS: Pipeline=8, Chart=3, Dashboard=2')
        say('LIST SNAPSHOTS ONLY: Dataset=13, Scheduler=7 (not executable, not full definitions)')
        if not args.apply:
            result['status']='DRY_RUN_ONLY';write_report(result)
            say('NO WRITES. Run --apply for an approved import.');return
        if input('Type exactly '+CONSENT+' for private backup and atomic import: ').strip()!=CONSENT:
            result['status']='CANCELLED_NO_WRITES';write_report(result);say('CANCELLED — no writes');return
        # Backup before any DB changes; reuse proven and catalog-verified container pg_dump.
        backup=mod.backup_main(password)
        say('PASS_C1_ONE_PASS_BACKUP_VERIFIED (private, do not upload)')
        from psycopg.types.json import Jsonb
        with existing.pg_connect(password,read_only=False) as pg:
            with pg.transaction():
                pg.execute("SET LOCAL lock_timeout = '5s'")
                pg.execute('SELECT pg_advisory_xact_lock(%s,%s)',(15411,201128))
                verify_shadow(pg,mod,actor,users,groups,admin,source,normalized)
                for kind in TYPES:
                    for item in documents[kind]:
                        pg.execute('''INSERT INTO ca_studio.object_document
                          (object_type,object_id,version,document,created_by)
                          VALUES (%s,%s::uuid,%s,%s,%s::uuid)''',
                          (kind,item['id'],item['version'],Jsonb(item['document']),actor))
                stored=pg.execute('''SELECT object_type,COUNT(*)::integer AS n FROM ca_studio.object_document
                     GROUP BY object_type''').fetchall()
                got={r['object_type']:r['n'] for r in stored}
                if got!=COUNTS:abort('POST_IMPORT_DOCUMENT_COUNTS_MISMATCH')
                for kind in TYPES:
                    rows=pg.execute('''SELECT object_id::text AS id,version,document FROM ca_studio.object_document
                        WHERE object_type=%s''',(kind,)).fetchall()
                    expected={item['id']:item for item in documents[kind]}
                    for r in rows:
                        ref=expected.get(r['id'])
                        if not ref or r['version']!=ref['version'] or r['document']!=ref['document']:
                            abort('POST_IMPORT_DEFINITION_PARITY_FAILED_'+kind)
                if pg.execute('SELECT COUNT(*) AS n FROM ca_studio.scheduler_state').fetchone()['n']!=0:
                    abort('SCHEDULER_STATE_MUST_REMAIN_EMPTY')
                if pg.execute('SELECT COUNT(*) AS n FROM ca_studio.connection_vault').fetchone()['n']!=0:
                    abort('VAULT_MUST_REMAIN_EMPTY')
                if pg.execute('SELECT status FROM ca_studio.migration_control WHERE component=\'c1_studio_native\'').fetchone()['status']!='PREPARED':
                    abort('FOUNDATION_STATE_UNEXPECTED')
                for table in ('object_catalog','object_owner','object_share','object_document','connection_vault','scheduler_state'):
                    for action in ('SELECT','INSERT','UPDATE','DELETE'):
                        if pg.execute('SELECT has_table_privilege(\'coreanalytics_app\',%s,%s)',
                                 ('ca_studio.'+table,action)).fetchone()['has_table_privilege']:
                            abort('APP_RUNTIME_PRIVILEGES_OPENED')
        say('PASS_C1_ONE_PASS_CURRENT_DEFINITIONS_SHADOW_IMPORTED: records=33')
        say('PASS_C1_ONE_PASS_PG_DOCUMENT_READBACK_PARITY')
        say('PASS_C1_ONE_PASS_RUNTIME_STILL_FAIL_CLOSED')
        result['status']='CURRENT_SOURCE_SNAPSHOTS_IMPORTED_INACTIVE'
        result['private_backup_created']=True
        write_report(result)
        say('BEAM stays live. NO provider switch, scheduler activation or WRITE fence change.')
        say('Remaining external blockers: complete Dataset definitions/SQL scripts, scheduler history and configuration, source credentials/rekey, full historical versions, and native API runtime parity.')
    except Stop as exc:
        result['status']='BLOCKED_NO_NEW_IMPORT'
        result['stop_code']=str(exc)
        write_report(result)
        say('STOP_C1_ONE_PASS: '+str(exc));raise SystemExit(2) from None
    except KeyboardInterrupt:
        result['status']='INTERRUPTED'
        write_report(result)
        say('INTERRUPTED — existing committed data remains; no partial transaction.');raise SystemExit(130) from None
    except Exception as exc:
        result['status']='BLOCKED_EXCEPTION_NO_SUCCESS_CLAIM'
        result['exception_class']=type(exc).__name__
        write_report(result)
        say('STOP_C1_ONE_PASS: '+type(exc).__name__+' (details suppressed)')
        raise SystemExit(2) from None

if __name__=='__main__':main()
