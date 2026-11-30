#!/usr/bin/env python3
"""C1: one-pass BEAM actor-visible catalog -> PostgreSQL MAIN shadow only.

Five object types: DATASET, PIPELINE, CHART, SCHEDULE, DASHBOARD.
Imports only source UUID, name, signed ownership, grants and optional creator.
NO source documents, SQL scripts, row data, runs, active schedules, vault secrets,
credential material or provider changes. NOT a cutover or global inventory proof.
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
import subprocess
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / 'voice-auth-backend'
REPORT_DIR = Path.home() / 'CoreAnalyticsV2-private-backups' / 'c1-studio-native-next-modules'
EXISTING_IMPORTER = ROOT / 'scripts' / 'c1_studio_connections_shadow_import.py'
EXPECTED_TABLES = {
    'migration_control','object_catalog','object_owner','object_share',
    'object_admin_group','connection_metadata','connection_vault','object_document',
    'job_run','scheduler_state','row_access_policy','import_checkpoint','change_audit'
}
EXPECTED = {'DATASET':13, 'PIPELINE':8, 'CHART':3, 'SCHEDULE':7, 'DASHBOARD':2}
ID_FIELDS = {'DATASET':'dataset_id','PIPELINE':'pipeline_id','CHART':'chart_id',
             'SCHEDULE':'schedule_id','DASHBOARD':'dashboard_id'}
NAME_FIELDS = {'DATASET':('dataset_name','name','display_name'),
               'PIPELINE':('pipeline_name','name','display_name'),
               'CHART':('chart_name','name','display_name'),
               'SCHEDULE':('schedule_name','name','display_name'),
               'DASHBOARD':('dashboard_name','name','display_name')}
CONSENT = 'IMPORT FIVE MODULES SHADOW MAIN'

class Stop(RuntimeError):
    pass

def abort(code):
    raise Stop(code)

def say(msg):
    print(msg,flush=True)

def gid(value):
    try: return str(uuid.UUID(str(value)))
    except (ValueError,TypeError,AttributeError): abort('SOURCE_UUID_INVALID')

def text(value, length=150):
    if not isinstance(value,str) or not (1<=len(value.strip())<=length):
        abort('SOURCE_NAME_INVALID')
    return value.strip()

def safe_field_names(row):
    banned=('PASSWORD','TOKEN','SECRET','PRIVATE','KEY','AUTH','CREDENTIAL','HASH','CIPHER','BEARER')
    return sorted(k for k in row if isinstance(k,str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,70}',k)
                  and not any(t in k.upper() for t in banned))[:60]

def load_existing_importer():
    if not EXISTING_IMPORTER.is_file():abort('CONNECTION_IMPORTER_MISSING')
    spec=importlib.util.spec_from_file_location('c1_prev_connections_shadow',EXISTING_IMPORTER)
    if spec is None or spec.loader is None:abort('IMPORTER_MODULE_UNAVAILABLE')
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not callable(getattr(mod,'pg_connect',None)):abort('IMPORTER_INTERFACE_CHANGED')
    return mod

def private_dir():
    REPORT_DIR.mkdir(parents=True,exist_ok=True,mode=0o700)
    os.chmod(REPORT_DIR,0o700)

def write_report(data):
    private_dir()
    name=REPORT_DIR/('next_modules_shadow_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(3)+'.json')
    with name.open('x',encoding='utf-8') as out:
        os.fchmod(out.fileno(),0o600)
        json.dump(data,out,indent=2,sort_keys=True)
        out.write('\n')
    say('REPORT: '+str(name))

def backup_main(password):
    """Full custom-format pg_dump, proven via PGDMP header + pg_restore catalog."""
    private_dir()
    if subprocess.run(['docker','inspect','postgres-db'],stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL,check=False).returncode:
        abort('POSTGRES_CONTAINER_UNAVAILABLE')
    path=REPORT_DIR/('coreanalytics_before_five_modules_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'_'+secrets.token_hex(3)+'.dump')
    shell=('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_dump -h 127.0.0.1 -p 5432 -U postgres -d coreanalytics --format=custom')
    try:
        with path.open('xb') as out:
            os.fchmod(out.fileno(),0o600)
            done=subprocess.run(['docker','exec','-i','postgres-db','sh','-c',shell],
                                input=(password+'\n').encode(),stdout=out,
                                stderr=subprocess.PIPE,timeout=1500,check=False)
    except (OSError,subprocess.TimeoutExpired):
        path.unlink(missing_ok=True)
        abort('PG_DUMP_IO_ERROR')
    if done.returncode!=0 or path.stat().st_size<128:
        path.unlink(missing_ok=True)
        abort('PG_DUMP_FAILED')
    with path.open('rb') as src:
        if src.read(5)!=b'PGDMP':
            path.unlink(missing_ok=True);abort('PG_DUMP_INVALID_FORMAT')
    with path.open('rb') as src:
        checked=subprocess.run(['docker','exec','-i','postgres-db','pg_restore','-l'],
                               stdin=src,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,
                               timeout=75,check=False)
    if checked.returncode:
        path.unlink(missing_ok=True);abort('PG_DUMP_CATALOG_VERIFICATION_FAILED')
    say('PASS_C1_STUDIO_NEXT_MODULES_MAIN_BACKUP: '+str(path))
    say('PRIVATE BACKUP — do not upload this .dump file.')
    return path

def sql_scalar(pg,query,params=None):
    row=pg.execute(query,params).fetchone() if params is not None else pg.execute(query).fetchone()
    return next(iter(row.values()))

def preflight(pg,*, allow_existing=False):
    if sql_scalar(pg,'SELECT current_database()')!='coreanalytics':abort('WRONG_DATABASE')
    if {r['tablename'] for r in pg.execute("SELECT tablename FROM pg_tables WHERE schemaname='ca_studio'")} != EXPECTED_TABLES:
        abort('FOUNDATION_TABLE_SET_MISMATCH')
    if sql_scalar(pg,"SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'")!='PREPARED':
        abort('FOUNDATION_MARKER_NOT_PREPARED')
    actor_rows=pg.execute("""SELECT user_id::text AS id FROM ca_identity.user_account
                              WHERE lower(username)='ronald' AND is_active AND NOT is_locked""").fetchall()
    if len(actor_rows)!=1:abort('ACTOR_MAIN_NOT_UNIQUE_ACTIVE')
    actor=actor_rows[0]['id']
    admins=pg.execute("""SELECT g.group_id::text AS id FROM ca_identity.user_group g
                          JOIN ca_identity.user_group_member m ON m.group_id=g.group_id
                          WHERE g.group_code='ADMIN' AND g.is_active AND m.user_id=%s::uuid""",(actor,)).fetchall()
    if len(admins)!=1:abort('ACTOR_ACTIVE_ADMIN_MEMBERSHIP_MISSING')
    can_view=sql_scalar(pg,"""SELECT EXISTS(SELECT 1 FROM ca_identity.user_group_member m
          JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
          JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id AND a.can_view
          JOIN ca_identity.menu menu ON menu.menu_id=a.menu_id AND menu.is_active
          WHERE m.user_id=%s::uuid AND menu.menu_code='DATA_STUDIO')""",(actor,))
    if not can_view:abort('ACTOR_DATA_STUDIO_MENU_MISSING')
    users={r['id'] for r in pg.execute('SELECT user_id::text AS id FROM ca_identity.user_account')}
    groups={r['id'] for r in pg.execute('SELECT group_id::text AS id FROM ca_identity.user_group')}
    if sql_scalar(pg,"SELECT count(*) FROM ca_studio.object_catalog WHERE object_type='CONNECTION'")!=8:
        abort('PREVIOUS_CONNECTION_PARITY_COUNT_CHANGED')
    if sql_scalar(pg,"SELECT count(*) FROM ca_studio.connection_vault")!=0:abort('VAULT_NOT_EMPTY')
    if sql_scalar(pg,"SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION'")!=8:
        abort('CONNECTION_OWNER_COUNT_CHANGED')
    cp=pg.execute("""SELECT object_count,validated FROM ca_studio.import_checkpoint
                     WHERE source_system='BEAM' AND object_type='CONNECTION'""").fetchall()
    if len(cp)!=1 or cp[0]['object_count']!=8 or cp[0]['validated'] is not False:
        abort('CONNECTION_CHECKPOINT_CHANGED')
    if sql_scalar(pg,'SELECT count(*) FROM ca_studio.object_admin_group WHERE group_id=%s::uuid',(admins[0]['id'],))!=1:
        abort('ADMIN_GROUP_NOT_REGISTERED')
    extra=sql_scalar(pg,"SELECT count(*) FROM ca_studio.object_catalog WHERE object_type <> 'CONNECTION'")
    if (not allow_existing and extra!=0):abort('NON_CONNECTION_SHADOW_ALREADY_PRESENT')
    if sql_scalar(pg,'SELECT count(*) FROM ca_studio.object_document') != 0:abort('DOCUMENTS_PRESENT_NOT_EXPECTED')
    if sql_scalar(pg,'SELECT count(*) FROM ca_studio.scheduler_state') != 0:abort('SCHEDULER_STATE_PRESENT_NOT_EXPECTED')
    if sql_scalar(pg,'SELECT count(*) FROM ca_studio.job_run') != 0:abort('RUNS_PRESENT_NOT_EXPECTED')
    if sql_scalar(pg,'SELECT count(*) FROM ca_studio.row_access_policy') != 0:abort('POLICIES_PRESENT_NOT_EXPECTED')
    for name in ('object_catalog','object_owner','object_share','object_document','connection_metadata',
                 'connection_vault','import_checkpoint','scheduler_state','job_run','row_access_policy'):
        for permission in ('SELECT','INSERT','UPDATE','DELETE'):
            if sql_scalar(pg,"SELECT has_table_privilege('coreanalytics_app',%s,%s)",(f'ca_studio.{name}',permission)):
                abort('APP_ROLE_FAIL_CLOSED_CHANGED')
    return actor,users,groups,admins[0]['id']

def load_backend_env():
    try:
        from dotenv import load_dotenv
        load_dotenv(BACKEND/'.env',override=False)
    except ImportError:
        pass
    if os.getenv('STUDIO_OBJECT_ACCESS_PROVIDER','beam').strip().lower()!='beam':
        abort('BEAM_OWNERSHIP_PROVIDER_NOT_ACTIVE')
    if os.getenv('STUDIO_OBJECT_ACCESS_BEAM_ENABLED','false').strip().lower()!='true':
        abort('BEAM_SIGNED_OWNERSHIP_DISABLED')
    key=os.getenv('STUDIO_OBJECT_ACCESS_BEAM_HMAC_KEY_HEX','').strip()
    if not re.fullmatch('[a-fA-F0-9]{64}',key):
        abort('BEAM_SIGNING_KEY_MISSING')
    sys.path.insert(0,str(BACKEND))

def list_sources(actor):
    from app.clients.core_api_client import core_api
    from app.services.studio_connections import _rows
    from app.services.studio_object_access import visible_rows
    from app.services.studio_pipelines import pipeline_store
    from app.services.studio_charts import list_charts
    from app.services.studio_scheduler import list_schedules
    from app.services.studio_dashboard_designer import list_dashboards
    def dataset_list():
        response=core_api._post_mode('CoreStudioDatasetList',{'UserID':actor})
        if not isinstance(response,dict) or response.get('success') is False:
            abort('DATASET_SOURCE_ENVELOPE_INVALID')
        rows=_rows(response)
        if len(rows)==1 and rows[0].get('code')=='DATASET_LIST_EMPTY' and rows[0].get('success') in (True,1):
            return []
        if rows and rows[0].get('success') in (False,0):abort('DATASET_SOURCE_ERROR')
        return visible_rows(actor,'DATASET',rows,'dataset_id')
    handlers={'DATASET':dataset_list,'PIPELINE':lambda:pipeline_store.list(actor),
              'CHART':lambda:list_charts(actor),'SCHEDULE':lambda:list_schedules(actor),
              'DASHBOARD':lambda:list_dashboards(actor)}
    result={}
    for kind,read in handlers.items():
        last=None
        for attempt in range(2):
            try:
                # Prevent CoreApiClient debug payload output (private metadata).
                with open(os.devnull,'w',encoding='utf-8') as sink, contextlib.redirect_stdout(sink),contextlib.redirect_stderr(sink):
                    rows=read()
                break
            except Exception as err:
                last=type(err).__name__
                if attempt==0:time.sleep(1)
        else:
            say('SOURCE_'+kind+': BLOCKED ('+(last or 'source error')+')')
            abort('BEAM_SOURCE_LIST_UNAVAILABLE_'+kind)
        if not isinstance(rows,list) or len(rows)!=EXPECTED[kind]:
            say('SOURCE_'+kind+': count='+str(len(rows) if isinstance(rows,list) else -1)+
                ', expected='+str(EXPECTED[kind]))
            abort('SOURCE_COUNT_CHANGED_'+kind)
        if any(not isinstance(row,dict) for row in rows):abort('SOURCE_ROW_SHAPE_INVALID_'+kind)
        result[kind]=rows
        say('SOURCE_'+kind+': PASS count='+str(len(rows)))
    return result

def normalize_access(access,known_users,known_groups):
    if not isinstance(access,dict) or access.get('is_admin') is not True:
        abort('ACTOR_SIGNED_ADMIN_NOT_CONFIRMED')
    owner=gid(access.get('owner_user_id'))
    if owner not in known_users:abort('SIGNED_OWNER_MISSING_IN_MAIN_IDENTITY')
    raw=access.get('shares')
    if not isinstance(raw,list):abort('SIGNED_SHARES_INCOMPLETE')
    sharing=[];seen=set()
    for item in raw:
        if not isinstance(item,dict):abort('SIGNED_SHARE_INVALID')
        principal_type=str(item.get('principal_type') or '').upper()
        role=str(item.get('access_role') or '').upper()
        if principal_type not in ('USER','GROUP') or role not in ('VIEWER','EDITOR'):
            abort('SIGNED_SHARE_ROLE_INVALID')
        pid=gid(item.get('principal_id'))
        if pid not in (known_users if principal_type=='USER' else known_groups):
            abort('SIGNED_SHARE_PRINCIPAL_MISSING_IN_MAIN')
        key=(principal_type,pid)
        if key in seen:abort('SIGNED_SHARE_DUPLICATE')
        seen.add(key)
        granted=item.get('granted_by_user_id') or item.get('granted_by')
        by=gid(granted) if granted else None
        if by and by not in known_users:abort('SIGNED_SHARE_GRANTER_MISSING_IN_MAIN')
        sharing.append({'principal_type':principal_type,'principal_id':pid,
                        'access_role':role,'granted_by':by})
    return owner,sorted(sharing,key=lambda x:(x['principal_type'],x['principal_id']))

def normalize_source(source,actor,known_users,known_groups):
    from app.services.studio_object_access import execute
    items={}
    for kind,rows in source.items():
        seen=set();prepared=[]
        for idx,row in enumerate(rows):
            oid=gid(row.get(ID_FIELDS[kind]))
            if oid in seen:abort('SOURCE_DUPLICATE_UUID_'+kind)
            seen.add(oid)
            name=next((row[key] for key in NAME_FIELDS[kind] if key in row and isinstance(row[key],str) and row[key].strip()),None)
            if name is None:
                say('SOURCE_'+kind+': naming fields available (keys only): '+','.join(safe_field_names(row)))
                abort('SOURCE_NAME_FIELD_NOT_FOUND_'+kind)
            name=text(name)
            creator_value=row.get('created_by') or row.get('created_by_user_id')
            creator=gid(creator_value) if creator_value else None
            if creator and creator not in known_users:abort('CREATOR_MISSING_IN_MAIN_IDENTITY_'+kind)
            # Retry only transient, *read-only* signed GET failures. Never retry
            # a 403/404 denial or an invalid/missing owner as if access were granted.
            for attempt in range(2):
                try:
                    with open(os.devnull,'w',encoding='utf-8') as sink,contextlib.redirect_stdout(sink),contextlib.redirect_stderr(sink):
                        access=execute(actor,'GET',kind,oid)
                    break
                except Exception as err:
                    transient=(type(err).__name__=='AccessError' and getattr(err,'status',None)==503
                               and str(err) in {'BEAM_OWNERSHIP_UNAVAILABLE','BEAM_OWNERSHIP_OPERATION_FAILED'})
                    if transient and attempt==0:
                        time.sleep(1)
                        continue
                    say('SOURCE_'+kind+': signed Ownership GET blocked at '+str(idx+1)+'/'+str(len(rows))+
                        ' ('+type(err).__name__+')')
                    abort('SOURCE_SIGNED_OWNERSHIP_UNAVAILABLE_'+kind)
            owner,sharing=normalize_access(access,known_users,known_groups)
            prepared.append({'type':kind,'id':oid,'name':name,'created_by':creator,
                             'owner':owner,'shares':sharing})
        items[kind]=sorted(prepared,key=lambda x:x['id'])
        say('OWNERSHIP_'+kind+': PASS count='+str(len(prepared))+
            ', shares='+str(sum(len(x['shares']) for x in prepared)))
    return items

def fingerprint(items):
    body=[{'type':it['type'],'id':it['id'],'name':it['name'],
           'creator':it['created_by'],'owner':it['owner'],'shares':it['shares']}
          for k in EXPECTED for it in items[k]]
    payload=json.dumps(body,sort_keys=True,ensure_ascii=False,separators=(',',':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()

def apply(pg,items,actor,admins):
    batch_ids={};total_shares=sum(len(it['shares']) for k in EXPECTED for it in items[k])
    with pg.transaction():
        pg.execute("SET LOCAL lock_timeout = '5s'")
        pg.execute('SELECT pg_advisory_xact_lock(%s,%s)',(15411,201127))
        reread_actor,_,_,reread_admin=preflight(pg)
        if actor!=reread_actor or admins!=reread_admin:
            abort('ACTOR_CHANGED_DURING_IMPORT')
        for kind in EXPECTED:
            batch=uuid.uuid4()
            batch_ids[kind]=str(batch)
            for item in items[kind]:
                pg.execute('''INSERT INTO ca_studio.object_catalog
                    (object_type,object_id,object_name,object_status,current_version,created_by)
                    VALUES (%s,%s::uuid,%s,'SHADOW_CATALOG_ONLY',1,%s::uuid)''',
                    (kind,item['id'],item['name'],item['created_by']))
                pg.execute('''INSERT INTO ca_studio.object_owner
                    (object_type,object_id,owner_user_id) VALUES (%s,%s::uuid,%s::uuid)''',
                    (kind,item['id'],item['owner']))
                for sh in item['shares']:
                    pg.execute('''INSERT INTO ca_studio.object_share
                        (object_type,object_id,principal_type,principal_id,access_role,granted_by)
                        VALUES (%s,%s::uuid,%s,%s::uuid,%s,%s::uuid)''',
                        (kind,item['id'],sh['principal_type'],sh['principal_id'],sh['access_role'],sh['granted_by']))
            # Scoped manifest for individual module, not a global source proof.
            part=json.dumps(items[kind],sort_keys=True,ensure_ascii=False,separators=(',',':'))
            part_hash=hashlib.sha256(part.encode('utf-8')).hexdigest()
            pg.execute('''INSERT INTO ca_studio.import_checkpoint
                 (batch_id,source_system,source_snapshot_utc,object_type,object_count,manifest_sha256,validated)
                 VALUES (%s::uuid,'BEAM',now(),%s,%s,%s,false)''',
                 (str(batch),kind,len(items[kind]),part_hash))
        for kind in EXPECTED:
            got=sql_scalar(pg,'SELECT count(*) FROM ca_studio.object_catalog WHERE object_type=%s',(kind,))
            owners=sql_scalar(pg,'SELECT count(*) FROM ca_studio.object_owner WHERE object_type=%s',(kind,))
            cpts=sql_scalar(pg,"SELECT count(*) FROM ca_studio.import_checkpoint WHERE object_type=%s AND source_system='BEAM' AND NOT validated",(kind,))
            if got!=EXPECTED[kind] or owners!=EXPECTED[kind] or cpts!=1:
                abort('POST_IMPORT_PARITY_COUNT_FAILED_'+kind)
        actual_shares=sql_scalar(pg,"SELECT count(*) FROM ca_studio.object_share WHERE object_type <> 'CONNECTION'")
        if actual_shares!=total_shares:abort('POST_IMPORT_SHARE_COUNT_FAILED')
        if sql_scalar(pg,'SELECT count(*) FROM ca_studio.object_document'):
            abort('POST_IMPORT_DOCUMENT_UNEXPECTED')
        if sql_scalar(pg,'SELECT count(*) FROM ca_studio.scheduler_state'):
            abort('POST_IMPORT_SCHEDULE_UNEXPECTED')
        if sql_scalar(pg,'SELECT count(*) FROM ca_studio.connection_vault'):
            abort('POST_IMPORT_VAULT_UNEXPECTED')
        if sql_scalar(pg,"SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'")!='PREPARED':
            abort('POST_IMPORT_FOUNDATION_STATUS_CHANGED')
        for name in ('object_catalog','object_owner','object_share','object_document','connection_metadata','connection_vault','import_checkpoint'):
            if sql_scalar(pg,"SELECT has_table_privilege('coreanalytics_app',%s,'SELECT')",(f'ca_studio.{name}',)):
                abort('POST_IMPORT_APP_READ_OPENED')
    return batch_ids

def selftest():
    user=str(uuid.UUID(int=2));group=str(uuid.UUID(int=3))
    owner,sharing=normalize_access({'is_admin':True,'owner_user_id':user,'shares':[
        {'principal_type':'USER','principal_id':user,'access_role':'EDITOR','granted_by':user},
        {'principal_type':'GROUP','principal_id':group,'access_role':'VIEWER','granted_by':user}]},
        {user},{group})
    assert owner==user and len(sharing)==2
    sample={k:[{'type':k,'id':str(uuid.UUID(int=i+10)),'name':k,'created_by':None,
                'owner':user,'shares':[]} for i in range(v)] for k,v in EXPECTED.items()}
    assert len(fingerprint(sample))==64
    assert sum(EXPECTED.values())==33
    try:normalize_access({'is_admin':True,'owner_user_id':user,'shares':None},{user},{group})
    except Stop as exc:assert str(exc)=='SIGNED_SHARES_INCOMPLETE'
    else:raise AssertionError('Ownership incomplete must fail closed')
    assert 'password' not in safe_field_names({'password':'x','dataset_id':'y'})
    say('PASS_C1_STUDIO_NEXT_MODULES_SHADOW_SELFTEST')

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--apply',action='store_true',help='Explicit backup + transactional import after typed consent')
    ap.add_argument('--selftest',action='store_true',help='Offline tests only')
    args=ap.parse_args()
    if args.selftest:
        selftest();return
    existing=load_existing_importer()
    if not (BACKEND/'app/services/studio_object_access.py').is_file():
        abort('BACKEND_SOURCE_NOT_FOUND')
    password=getpass.getpass('Password PostgreSQL postgres (MAIN 127.0.0.1:5433): ')
    if not password:abort('POSTGRES_PASSWORD_EMPTY')
    with existing.pg_connect(password,read_only=True) as pg:
        actor,users,groups,admins=preflight(pg)
    say('PASS_C1_STUDIO_NEXT_MODULES_MAIN_PREFLIGHT: Connections=8, runtime=FAIL_CLOSED')
    load_backend_env()
    say('Reading five actor-visible BEAM lists (READ ONLY, retries limited)...')
    source=list_sources(actor)
    say('Verifying signed Ownership GET for each record (fail-closed)...')
    normalized=normalize_source(source,actor,users,groups)
    digest=fingerprint(normalized)
    shares=sum(len(row['shares']) for k in EXPECTED for row in normalized[k])
    say('PASS_C1_STUDIO_NEXT_MODULES_SIGNED_OWNERSHIP: objects=33, shares='+str(shares))
    say('SCOPE: actor-visible catalogs ONLY; global completeness not established.')
    say('SHADOW ONLY: no source documents, active schedules, job history, query scripts or credentials imported.')
    say('BEAM remains live, PostgreSQL app role remains FAIL_CLOSED, WRITE fence unchanged.')
    result={'status':'DRY_RUN','source':'BEAM','scope':'ACTOR_VISIBLE_ONLY','target':'coreanalytics.ca_studio',
            'counts':EXPECTED,'total_objects':sum(EXPECTED.values()),'shares':shares,
            'manifest_sha256':digest,'full_documents_imported':False,'source_versions_imported':False,
            'source_credential_imported':False,'all_import_checkpoints_validated':False,
            'global_source_completeness_proven':False,'provider_cutover':False,'app_role':'FAIL_CLOSED'}
    if not args.apply:
        write_report(result)
        say('DRY_RUN_ONLY — no database writes; use --apply for guarded import.')
        return
    typed=input('Type exactly '+CONSENT+' to back up MAIN and import: ').strip()
    if typed!=CONSENT:
        say('CANCELLED — no database writes.');return
    backup_main(password)
    with existing.pg_connect(password,read_only=False) as pg:
        batch=apply(pg,normalized,actor,admins)
    say('PASS_C1_STUDIO_NEXT_MODULES_SHADOW_IMPORTED: 33 objects')
    result.update(status='IMPORTED_SHADOW_CATALOG_ONLY',batch_ids=batch)
    write_report(result)
    say('PASS_C1_STUDIO_NEXT_MODULES_OWNERSHIP_SHARES')
    say('PASS_C1_STUDIO_NEXT_MODULES_FAIL_CLOSED')
    say('No provider switch; do not enable Data Studio WRITE or native provider.')

if __name__=='__main__':
    try:main()
    except Stop as err:
        say('STOP_C1_STUDIO_NEXT_MODULES_SHADOW: '+str(err))
        raise SystemExit(2) from None
    except KeyboardInterrupt:
        say('INTERRUPTED — no partial DB transaction committed without PASS.');raise SystemExit(130) from None
    except Exception as err:
        # No raw network/DB error text in console. It can contain source details.
        say('STOP_C1_STUDIO_NEXT_MODULES_SHADOW: '+type(err).__name__+' (raw details suppressed)')
        raise SystemExit(2) from None
