#!/usr/bin/env python3
"""C1 BEAM -> PostgreSQL identity/group reconciliation. STRICTLY READ-ONLY.

Run from voice-auth-backend root: python3 -m tests.run_c1_beam_pg_reconciliation
  --execute-read-only --pg-host 127.0.0.1 --pg-port 5432 --pg-user postgres
No row-level PII/UUIDs, raw payloads or credentials are written to the report.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from contextlib import redirect_stdout
from getpass import getpass
import io
import json
import os
from pathlib import Path
import sys
from uuid import UUID

TARGET_DB = 'coreanalytics_c1_test'
TABLES = ('user_account', 'user_group', 'user_group_member', 'menu', 'group_menu_access')
MAX_ENTITIES = 50000
PAGE_SIZE = 100

class ReconcileError(Exception):
    pass

def require(test, message):
    if not test:
        raise ReconcileError(message)

def uuid_text(value, field):
    try:
        return str(UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        raise ReconcileError('invalid_uuid_' + field) from None

def normalized(value):
    return str(value or '').strip().casefold()

def safe_api(fn):
    # Existing CoreApiClient prints request metadata and sometimes IDs.
    # Capture and discard, including if an API call raises.
    with redirect_stdout(io.StringIO()):
        return fn()

def data_of(response, mode):
    require(isinstance(response, dict), mode + '_envelope_invalid')
    rows = response.get('data')
    require(isinstance(rows, list), mode + '_data_not_array')
    require(len(rows) <= MAX_ENTITIES, mode + '_too_many_rows')
    for row in rows:
        require(isinstance(row, dict), mode + '_row_not_object')
        require(row.get('success') is not False, mode + '_row_failure')
    return rows

def collect_pages(client, mode, fn, id_field):
    result = []
    expected_total = None
    expected_pages = None
    page = 1
    while True:
        rows = data_of(safe_api(lambda: fn(page=page, page_size=PAGE_SIZE, search='', status='all')), mode)
        if not rows:
            require(page == 1, mode + '_unexpected_empty_page')
            require(expected_total is None, mode + '_unexpected_empty_page')
            return []
        first = rows[0]
        for field in ('page', 'page_size', 'total_items', 'total_pages'):
            require(type(first.get(field)) is int, mode + '_pagination_' + field + '_invalid')
        total, pages = first['total_items'], first['total_pages']
        require(first['page'] == page and first['page_size'] == PAGE_SIZE, mode + '_pagination_page_mismatch')
        require(total >= 0 and 1 <= pages <= MAX_ENTITIES, mode + '_pagination_bounds_invalid')
        require(pages == (total + PAGE_SIZE - 1) // PAGE_SIZE, mode + '_pagination_formula_mismatch')
        for row in rows:
            require(all(row.get(k) == first.get(k) for k in ('page','page_size','total_items','total_pages')), mode + '_pagination_row_mismatch')
            require(row.get(id_field), mode + '_missing_' + id_field)
        if expected_total is None:
            expected_total, expected_pages = total, pages
            require(total <= MAX_ENTITIES, mode + '_total_exceeds_safety_limit')
        require((total, pages) == (expected_total, expected_pages), mode + '_pagination_changed_during_read')
        require(len(rows) == min(PAGE_SIZE, total - (page-1)*PAGE_SIZE), mode + '_page_length_mismatch')
        result.extend(rows)
        if page == pages:
            break
        page += 1
    require(len(result) == expected_total, mode + '_incomplete_pagination')
    ids = [uuid_text(r[id_field], id_field) for r in result]
    require(len(ids) == len(set(ids)), mode + '_duplicate_uuid')
    return result

def list_menus(client):
    rows = data_of(safe_api(client.list_menus), 'CoreMenuList')
    require(rows, 'CoreMenuList_empty_aborts_migration')
    require(len(rows) == len({uuid_text(x.get('menu_id'), 'menu_id') for x in rows}), 'CoreMenuList_duplicate_uuid')
    return rows

def source_snapshot(client):
    users = collect_pages(client, 'CoreUserList', client.list_users, 'user_id')
    groups = collect_pages(client, 'CoreGroupList', client.list_groups, 'group_id')
    menus = list_menus(client)
    user_ids = {uuid_text(u['user_id'], 'user_id') for u in users}
    group_ids = {uuid_text(g['group_id'], 'group_id') for g in groups}
    menu_ids = {uuid_text(m['menu_id'], 'menu_id') for m in menus}
    memberships = set()
    grants = set()
    for user in users:
        uid = uuid_text(user['user_id'], 'user_id')
        rows = data_of(safe_api(lambda: client.get_user_groups(uid)), 'CoreUserGroupGet')
        require(len(rows) == len(group_ids), 'CoreUserGroupGet_incomplete_group_list')
        seen = set()
        for row in rows:
            require(type(row.get('is_assigned')) is bool, 'CoreUserGroupGet_missing_is_assigned')
            require(uuid_text(row.get('user_id'), 'user_id') == uid, 'CoreUserGroupGet_wrong_user')
            gid = uuid_text(row.get('group_id'), 'group_id')
            require(gid in group_ids and gid not in seen, 'CoreUserGroupGet_incomplete_or_duplicate_group')
            seen.add(gid)
            if row['is_assigned']:
                memberships.add((uid, gid))
    for group in groups:
        gid = uuid_text(group['group_id'], 'group_id')
        rows = data_of(safe_api(lambda: client.get_group_menus(gid)), 'CoreGroupMenuGet')
        require(len(rows) == len(menu_ids), 'CoreGroupMenuGet_incomplete_menu_list')
        seen = set()
        for row in rows:
            require(type(row.get('can_view')) is bool, 'CoreGroupMenuGet_missing_can_view')
            require(uuid_text(row.get('group_id'), 'group_id') == gid, 'CoreGroupMenuGet_wrong_group')
            mid = uuid_text(row.get('menu_id'), 'menu_id')
            require(mid in menu_ids and mid not in seen, 'CoreGroupMenuGet_incomplete_or_duplicate_menu')
            seen.add(mid)
            if row['can_view']:
                grants.add((gid,mid))
    return dict(users=users,groups=groups,menus=menus,memberships=memberships,grants=grants,
                user_ids=user_ids,group_ids=group_ids,menu_ids=menu_ids)

def target_snapshot(host, port, username, password):
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise ReconcileError('psycopg_missing_install_psycopg_binary') from exc
    # Explicit read-only transaction; a write accidentally added later would fail.
    with psycopg.connect(host=host,port=port,user=username,password=password,dbname=TARGET_DB,
                         connect_timeout=8,row_factory=dict_row,
                         options='-c default_transaction_read_only=on -c statement_timeout=20000') as conn:
        with conn.transaction():
            conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            check = conn.execute('SELECT current_database() AS db, current_setting(\'transaction_read_only\') AS ro').fetchone()
            require(check['db'] == TARGET_DB and check['ro'] == 'on', 'target_not_read_only_c1_test')
            output={}
            for table in TABLES:
                output[table] = list(conn.execute('SELECT * FROM ca_identity.' + table).fetchall())
                require(len(output[table]) <= MAX_ENTITIES, 'target_' + table + '_safety_limit')
            return output

def to_index(rows, id_col, name):
    output={}
    for row in rows:
        uid=uuid_text(row.get(id_col), id_col)
        require(uid not in output, 'target_' + name + '_duplicate_id')
        output[uid]=row
    return output

def compare_entities(source_rows, target_rows, id_col, code_col, attributes, name):
    target = to_index(target_rows, id_col, name)
    source_ids=set()
    source_codes=defaultdict(set)
    target_codes=defaultdict(set)
    for tid, row in target.items():
        target_codes[normalized(row.get(code_col))].add(tid)
    issues=Counter()
    matched=0
    missing=0
    for row in source_rows:
        sid=uuid_text(row.get(id_col), id_col)
        require(sid not in source_ids, name + '_duplicate_source_id')
        source_ids.add(sid)
        key=normalized(row.get(code_col))
        require(key, name + '_missing_business_key')
        source_codes[key].add(sid)
        if sid not in target:
            missing+=1
            if key in target_codes:
                issues['code_matches_different_uuid']+=1
            continue
        dest=target[sid]
        matched+=1
        if normalized(dest.get(code_col)) != key:
            issues['uuid_matches_different_code']+=1
        for field in attributes:
            v1=row.get(field)
            v2=dest.get(field)
            if field=='is_active':
                if type(v1) is not bool or type(v2) is not bool or v1 != v2:
                    issues['different_' + field]+=1
            elif (v1 or '') != (v2 or ''):
                issues['different_' + field]+=1
    issues['duplicate_business_keys_source'] = sum(len(v)-1 for v in source_codes.values() if len(v)>1)
    issues['duplicate_business_keys_target'] = sum(len(v)-1 for v in target_codes.values() if len(v)>1)
    return {'source':len(source_rows),'target':len(target),'matched_uuid':matched,'missing_uuid':missing,
            'target_only_uuid':len(target)-matched,'issues':dict(sorted((k,v) for k,v in issues.items() if v))}

def reconcile(source, target):
    users = compare_entities(source['users'],target['user_account'],'user_id','username',('display_name','is_active'), 'users')
    groups = compare_entities(source['groups'],target['user_group'],'group_id','group_code',('group_name','description','is_active'), 'groups')
    menus = compare_entities(source['menus'],target['menu'],'menu_id','menu_code',('menu_name','route_key','is_active','sort_order'), 'menus')
    source_menu_id = {uuid_text(m['menu_id'],'menu_id') for m in source['menus']}
    hierarchy_issues=0
    for m in source['menus']:
        parent=m.get('parent_menu_id')
        if parent is not None and uuid_text(parent,'parent_menu_id') not in source_menu_id:
            hierarchy_issues+=1
    if hierarchy_issues:
        menus['issues']['orphan_parent_in_source']=hierarchy_issues
    target_membership={(uuid_text(r['user_id'],'user_id'),uuid_text(r['group_id'],'group_id')) for r in target['user_group_member']}
    source_membership=source['memberships']
    membership={'source_assigned':len(source_membership), 'target':len(target_membership),
                'matched':len(source_membership & target_membership),
                'missing':len(source_membership-target_membership),
                'target_only':len(target_membership-source_membership)}
    target_grants = {(uuid_text(r['group_id'],'group_id'),uuid_text(r['menu_id'],'menu_id')) for r in target['group_menu_access'] if r['can_view'] is True}
    source_grants = source['grants']
    target_privileged=sum(1 for r in target['group_menu_access'] if any(r.get(k) is True for k in ('can_create','can_edit','can_delete')))
    grants={'source_can_view':len(source_grants),'target_can_view':len(target_grants),
            'matched_can_view':len(source_grants & target_grants),
            'missing_can_view':len(source_grants-target_grants),
            'target_only_can_view':len(target_grants-source_grants),
            'target_rows_with_extra_crud_privilege':target_privileged,
            'crud_mapping':'UNRESOLVED_SOURCE_HAS_NO_CREATE_EDIT_DELETE_FIELDS'}
    # Fail closed when identity IDs are missing in source or in target: no silent auto-grant.
    dangling={'source_memberships_missing_source_user':sum(u not in source['user_ids'] for u,g in source_membership),
              'source_memberships_missing_source_group':sum(g not in source['group_ids'] for u,g in source_membership),
              'source_grants_missing_source_group':sum(g not in source['group_ids'] for g,m in source_grants),
              'source_grants_missing_source_menu':sum(m not in source['menu_ids'] for g,m in source_grants)}
    conflicts=sum(sum(x['issues'].values()) for x in (users,groups,menus)) + sum(dangling.values())
    return {'mode':'C1_BEAM_PG_RECONCILIATION_READ_ONLY','database':TARGET_DB,
            'snapshot_consistency':'BEAM_SEQUENTIAL_READS_NOT_ATOMIC_WITH_PG',
            'entities':{'users':users,'groups':groups,'menus':menus,'memberships':membership,'menu_visibility':grants},
            'orphan_references':dangling,'conflict_count':conflicts,
            'migration_decision':'BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED',
            'values_exported':False}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-read-only',action='store_true',required=True)
    parser.add_argument('--pg-host',default='127.0.0.1')
    parser.add_argument('--pg-port',type=int,default=5432)
    parser.add_argument('--pg-user',default='postgres')
    parser.add_argument('--output',default=None,help='Optional private summary-only JSON output path')
    args=parser.parse_args()
    if args.pg_port<1 or args.pg_port>65535:
        parser.error('invalid port')
    try:
        from app.clients.core_api_client import CoreApiClient
        client=CoreApiClient()
        print('STEP 1/3: BEAM read-only paginated identity and relationship inventory')
        source=source_snapshot(client)
        print('STEP 2/3: PostgreSQL coreanalytics_c1_test read-only snapshot')
        pg_pw=getpass('PostgreSQL TEST read-only connection password: ')
        target=target_snapshot(args.pg_host,args.pg_port,args.pg_user,pg_pw)
        print('STEP 3/3: reconciliation counts (identities and values suppressed)')
        report=reconcile(source,target)
        payload=json.dumps(report,indent=2,sort_keys=True)
        print(payload)
        if args.output:
            path=Path(args.output)
            require(not path.is_symlink() and not path.exists(), 'output_path_exists_or_symlink')
            fd=os.open(str(path),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            with os.fdopen(fd,'w') as f:
                f.write(payload+'\n')
            print('PASS: private summary-only report written')
        print('PASS: BEAM / PG full read-only reconciliation completed; NO MIGRATION PERFORMED')
        return 0
    except Exception as exc:
        # Avoid leaking API URLs, DB credentials, personal data or raw response bodies.
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(exc).__name__,
                          'detail_suppressed':True,'no_migration_performed':True}))
        return 1

if __name__=='__main__':
    sys.exit(main())
