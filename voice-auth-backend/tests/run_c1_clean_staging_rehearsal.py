#!/usr/bin/env python3
"""Fresh BEAM -> EMPTY clean C1 staging rehearsal. ALWAYS ROLLBACK; NO COMMIT.

Only database: coreanalytics_c1_migration_test on local PostgreSQL :5433.
All identities are deliberately inactive; password hashes are never copied.
Only BEAM can_view is imported; all CRUD grants remain FALSE.
"""
from __future__ import annotations
import argparse
from getpass import getpass
import json
import sys
from tests import run_c1_beam_pg_reconciliation as base
from tests import run_c1_clean_staging_bootstrap as bootstrap

DB = bootstrap.TARGET
EXPECTED = {'users': 9, 'groups': 4, 'menus': 11, 'memberships': 4, 'grants': 19}
TABLES = ('user_account', 'user_group', 'menu', 'user_group_member', 'group_menu_access')

def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def unique_source(source):
    for entity, uid_field, key_field in (
        ('users','user_id','username'),('groups','group_id','group_code'),('menus','menu_id','menu_code')):
        rows = source[entity]
        require(len(rows) == EXPECTED[entity], 'unexpected_beam_count_'+entity)
        ids = [base.uuid_text(r.get(uid_field), uid_field) for r in rows]
        keys = [base.normalized(r.get(key_field)) for r in rows]
        require(len(set(ids)) == len(ids) and all(keys) and len(set(keys)) == len(keys), 'source_identity_duplicate_or_empty_'+entity)
        for r in rows:
            require(type(r.get('is_active')) is bool, 'source_active_status_invalid_'+entity)
    require(len(source['memberships']) == EXPECTED['memberships'], 'unexpected_membership_count')
    require(len(source['grants']) == EXPECTED['grants'], 'unexpected_view_grant_count')
    require(all(u in source['user_ids'] and g in source['group_ids'] for u,g in source['memberships']), 'orphan_source_membership')
    require(all(g in source['group_ids'] and m in source['menu_ids'] for g,m in source['grants']), 'orphan_source_grant')

def menu_order(menus):
    pending = {base.uuid_text(x['menu_id'], 'menu_id'): x for x in menus}
    output=[]
    while pending:
        ready=[]
        for mid, row in pending.items():
            parent=row.get('parent_menu_id')
            if parent is None or base.uuid_text(parent,'parent_menu_id') not in pending:
                if parent is not None:
                    require(base.uuid_text(parent,'parent_menu_id') in {
                        base.uuid_text(x['menu_id'],'menu_id') for x in output}, 'source_menu_parent_not_found')
                ready.append(mid)
        require(ready,'source_menu_hierarchy_cycle')
        for mid in sorted(ready):
            output.append(pending.pop(mid))
    return output

def counts(conn, table_names):
    out={}
    for table in table_names:
        require(table.replace('_','').isalnum(), 'table_identifier_invalid')
        out[table] = conn.execute('SELECT count(*) AS n FROM ca_identity."'+table+'"').fetchone()['n']
    return out

def insert_source(conn, source):
    # Guard xact lock required by native identity write-barrier trigger.
    conn.execute('SELECT pg_advisory_xact_lock(%s,%s)', (130014,1))
    for row in source['users']:
        require(bool(str(row.get('display_name') or '').strip()), 'source_display_name_missing')
        conn.execute('''INSERT INTO ca_identity.user_account
          (user_id,username,display_name,password_hash,is_active,email,email_normalized,failed_login_count,is_locked)
          VALUES (%s::uuid,%s,%s,NULL,FALSE,NULL,NULL,0,FALSE)''',
          (base.uuid_text(row['user_id'],'user_id'),row['username'],row['display_name']))
    for row in source['groups']:
        require(bool(str(row.get('group_name') or '').strip()), 'source_group_name_missing')
        conn.execute('''INSERT INTO ca_identity.user_group
          (group_id,group_code,group_name,description,is_active)
          VALUES (%s::uuid,%s,%s,%s,FALSE)''',
          (base.uuid_text(row['group_id'],'group_id'),row['group_code'],row['group_name'],row.get('description')))
    for row in menu_order(source['menus']):
        require(bool(str(row.get('menu_name') or '').strip()),'source_menu_name_missing')
        require(type(row.get('sort_order')) is int,'source_menu_sort_order_invalid')
        parent=row.get('parent_menu_id')
        conn.execute('''INSERT INTO ca_identity.menu
          (menu_id,menu_code,menu_name,parent_menu_id,route_key,icon_key,sort_order,is_active)
          VALUES (%s::uuid,%s,%s,%s::uuid,%s,%s,%s,FALSE)''',
          (base.uuid_text(row['menu_id'],'menu_id'),row['menu_code'],row['menu_name'],
           base.uuid_text(parent,'parent_menu_id') if parent is not None else None,
           row.get('route_key'),row.get('icon_key'),row['sort_order']))
    for uid,gid in sorted(source['memberships']):
        conn.execute('''INSERT INTO ca_identity.user_group_member (user_id,group_id)
                        VALUES (%s::uuid,%s::uuid)''',(uid,gid))
    for gid,mid in sorted(source['grants']):
        conn.execute('''INSERT INTO ca_identity.group_menu_access
          (group_id,menu_id,can_view,can_create,can_edit,can_delete)
          VALUES (%s::uuid,%s::uuid,TRUE,FALSE,FALSE,FALSE)''',(gid,mid))

def verify(conn, source, table_names):
    expected_rows = {'user_account':9,'user_group':4,'menu':11,'user_group_member':4,'group_menu_access':19}
    actual=counts(conn,table_names)
    require(all(actual[k] == v for k,v in expected_rows.items()), 'import_counts_not_expected')
    require(all(actual[k] == 0 for k in actual if k not in expected_rows),'unintended_table_mutation')
    for table, idcol, source_entity in (('user_account','user_id','users'),('user_group','group_id','groups'),('menu','menu_id','menus')):
        rows=conn.execute('SELECT '+idcol+',is_active FROM ca_identity.'+table).fetchall()
        expected_ids = {base.uuid_text(x[idcol],idcol) for x in source[source_entity]}
        require({base.uuid_text(r[idcol],idcol) for r in rows} == expected_ids and all(r['is_active'] is False for r in rows), 'incorrect_identity_or_active_'+table)
    got_members = {(base.uuid_text(r['user_id'],'user_id'),base.uuid_text(r['group_id'],'group_id'))
                   for r in conn.execute('SELECT user_id,group_id FROM ca_identity.user_group_member')}
    require(got_members == source['memberships'],'membership_set_mismatch')
    grant_rows = list(conn.execute('SELECT group_id,menu_id,can_view,can_create,can_edit,can_delete FROM ca_identity.group_menu_access'))
    got_grants = {(base.uuid_text(r['group_id'],'group_id'),base.uuid_text(r['menu_id'],'menu_id')) for r in grant_rows}
    require(got_grants == source['grants'],'grants_set_mismatch')
    require(all(r['can_view'] is True and r['can_create'] is False and r['can_edit'] is False and r['can_delete'] is False for r in grant_rows),'unsafe_grant_value')
    require(conn.execute('SELECT count(*) AS n FROM ca_identity.user_account WHERE password_hash IS NOT NULL').fetchone()['n'] == 0,'password_hash_copied')
    return actual

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--simulate-rollback',action='store_true',required=True)
    p.add_argument('--pg-host',default='127.0.0.1')
    p.add_argument('--pg-port',type=int,default=5433)
    p.add_argument('--pg-user',default='postgres')
    args=p.parse_args()
    try:
        require((args.pg_host,args.pg_port,args.pg_user) == ('127.0.0.1',5433,'postgres'),'local_test_only')
        from app.clients.core_api_client import CoreApiClient
        import psycopg
        from psycopg.rows import dict_row
        print('STEP 1/4: fresh BEAM read-only snapshot; values suppressed',flush=True)
        source=base.source_snapshot(CoreApiClient())
        unique_source(source)
        password=getpass('PostgreSQL CLEAN STAGING admin password: ')
        kw=dict(host=args.pg_host,port=args.pg_port,user=args.pg_user,password=password,
                connect_timeout=8,row_factory=dict_row)
        print('STEP 2/4: inspect schema parity and require every clean-staging table empty',flush=True)
        with psycopg.connect(dbname=bootstrap.SOURCE,**kw,options='-c default_transaction_read_only=on -c statement_timeout=30000') as src:
            src.execute('SET TRANSACTION READ ONLY')
            source_fp=bootstrap.fingerprint(src)
        with psycopg.connect(dbname=DB,**kw,options='-c statement_timeout=45000 -c lock_timeout=5000') as conn:
            try:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                current=conn.execute('SELECT current_database() AS db').fetchone()['db']
                require(current == DB,'target_db_mismatch')
                conn.execute('LOCK TABLE '+','.join('ca_identity."'+t+'"' for t in source_fp['tables'])+' IN SHARE ROW EXCLUSIVE MODE')
                before,_ = bootstrap.empty_and_safe(conn,source_fp)
                print('STEP 3/4: simulate all BEAM identities and view-only relationships; ROLLBACK mandatory',flush=True)
                insert_source(conn,source)
                verify(conn,source,source_fp['tables'])
            finally:
                conn.rollback()
        print('STEP 4/4: independently verify all 14 tables empty after ROLLBACK',flush=True)
        with psycopg.connect(dbname=DB,**kw,options='-c default_transaction_read_only=on -c statement_timeout=30000') as separate:
            separate.execute('SET TRANSACTION READ ONLY')
            actual=counts(separate,source_fp['tables'])
            require(actual == before and all(x==0 for x in actual.values()),'independent_rollback_failed')
        print(json.dumps({'status':'PASS_C1_CLEAN_STAGING_FULL_ROLLBACK_REHEARSAL','database':DB,
          'simulated_inactive_inserts':{'users':9,'groups':4,'menus':11},
          'simulated_relationships':{'memberships':4,'view_only_grants':19},
          'effective_new_access':False,'crud_permissions_added':0,
          'identity_business_key_collision':False,'schema_parity_verified':True,
          'independent_rollback_verified':True,'all_14_tables_empty_after_rollback':True,
          'no_migration_committed':True,'production_modified':False,'beam_modified':False,
          'cutover_allowed':False},indent=2))
        return 0
    except BaseException as e:
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(e).__name__,
          'reason':str(e) if isinstance(e,RuntimeError) else 'detail_suppressed',
          'no_commit_path':True,'production_modified':False},indent=2))
        return 1

if __name__=='__main__':
    sys.exit(main())
