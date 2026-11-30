#!/usr/bin/env python3
"""C1 TEST ONLY: read-only post-COMMIT audit and private conflict/held-edge dossier.

Never updates either BEAM or PostgreSQL. The private CSV contains internal names
and UUIDs; do NOT upload it or print its contents in a public terminal.
"""
from __future__ import annotations
import argparse
from collections import Counter
from datetime import datetime, timezone
from getpass import getpass
import csv
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile

from tests import run_c1_beam_pg_reconciliation as base
from tests import run_c1_relationship_rehearsal as rehearsal

DB = 'coreanalytics_c1_test'
PRIVATE = Path('c1_private_review')
REL_RECEIPT = PRIVATE / 'c1_relationship_commit_receipt.json'
CSV_OUT = PRIVATE / 'c1_postcommit_conflict_dossier.csv'
JSON_OUT = PRIVATE / 'c1_postcommit_conflict_summary.json'
COLS = ('category', 'entity', 'record_id', 'related_id', 'field', 'beam_value',
        'postgres_value', 'recommendation', 'reason', 'safety_gate')


def ensure(ok, code):
    if not ok:
        raise RuntimeError(code)


def private_file(path):
    ensure(PRIVATE.is_dir() and not PRIVATE.is_symlink(), 'private_folder_missing')
    st = PRIVATE.stat()
    ensure(st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) & 0o077 == 0, 'private_folder_unsafe')
    ensure(path.is_file() and not path.is_symlink(), 'private_file_missing_' + path.name)
    st = path.stat()
    ensure(st.st_uid == os.getuid() and stat.S_ISREG(st.st_mode)
           and stat.S_IMODE(st.st_mode) & 0o077 == 0, 'private_file_unsafe_' + path.name)
    return path.read_bytes()


def identity_maps(src, dest, name, id_key):
    source = base.to_index(src, id_key, 'source_' + name)
    target = base.to_index(dest, id_key, 'target_' + name)
    ensure(set(source) == set(target), 'identity_set_changed_' + name)
    return source, target


def collect_conflicts(source, target):
    """Returns private case rows. Unresolved mismatches remain HOLD."""
    rows = []
    entities = (
        ('users', 'user_account', 'user_id', 'username', ('display_name', 'is_active')),
        ('groups', 'user_group', 'group_id', 'group_code', ('group_name', 'description', 'is_active')),
        ('menus', 'menu', 'menu_id', 'menu_code', ('menu_name', 'route_key', 'is_active', 'sort_order')),
    )
    maps = {}
    mismatch_ids = {'users': set(), 'groups': set(), 'menus': set()}
    status_ids = {'users': set(), 'groups': set(), 'menus': set()}
    for entity, table, uid, key, fields in entities:
        s_map, t_map = identity_maps(source[entity], target[table], entity, uid)
        maps[entity] = (s_map, t_map)
        for ident, a in s_map.items():
            b = t_map[ident]
            if base.normalized(a.get(key)) != base.normalized(b.get(key)):
                mismatch_ids[entity].add(ident)
                rows.append(dict(category='BUSINESS_KEY_MISMATCH', entity=entity, record_id=ident,
                                 related_id='', field=key, beam_value=str(a.get(key) or ''),
                                 postgres_value=str(b.get(key) or ''), recommendation='HOLD',
                                 reason='UUID sama tetapi kode berbeda; wajib konfirmasi pemilik identitas',
                                 safety_gate='NO_WRITE'))
            for f in fields:
                same = a.get(f) == b.get(f)
                if not same:
                    if f == 'is_active':
                        status_ids[entity].add(ident)
                        category = 'STATUS_MISMATCH'
                        recommendation = 'KEEP_TARGET_PENDING_REVIEW'
                        reason = 'Jangan aktifkan akun/group/menu otomatis'
                    else:
                        category = 'ATTRIBUTE_DIFFERENCE'
                        recommendation = 'TAKE_BEAM_AFTER_IDENTITY_VERIFIED'
                        reason = 'Periksa kecocokan identitas dan audit sebelum update non-security field'
                    rows.append(dict(category=category, entity=entity, record_id=ident,
                                     related_id='', field=f, beam_value=str(a.get(f) if a.get(f) is not None else ''),
                                     postgres_value=str(b.get(f) if b.get(f) is not None else ''),
                                     recommendation=recommendation, reason=reason, safety_gate='NO_WRITE'))
    return rows, maps, mismatch_ids, status_ids


def parse_pairs(obj, name):
    ensure(isinstance(obj, list), 'receipt_' + name + '_not_list')
    pairs = set()
    for p in obj:
        ensure(isinstance(p, list) and len(p) == 2, 'receipt_' + name + '_invalid_pair')
        a = base.uuid_text(p[0], name)
        b = base.uuid_text(p[1], name)
        ensure((a, b) not in pairs, 'receipt_' + name + '_duplicate')
        pairs.add((a, b))
    return pairs


def examine_edges(source, target, receipt, maps, mismatch_ids, status_ids):
    committed_members = parse_pairs(receipt.get('committed_memberships'), 'memberships')
    committed_grants = parse_pairs(receipt.get('committed_menu_visibility'), 'grants')
    src_members, src_grants = set(source['memberships']), set(source['grants'])
    target_members = {(base.uuid_text(r['user_id'], 'user_id'), base.uuid_text(r['group_id'], 'group_id'))
                      for r in target['user_group_member']}
    target_grants = {(base.uuid_text(r['group_id'], 'group_id'), base.uuid_text(r['menu_id'], 'menu_id'))
                     for r in target['group_menu_access'] if r.get('can_view') is True}
    ensure(len(target['user_group_member']) == len(target_members), 'duplicate_membership_rows')
    ensure(len(target['group_menu_access']) == len(target_grants), 'duplicate_grant_rows_or_nonview_row')
    ensure(committed_members == target_members and committed_grants == target_grants,
           'database_differs_from_committed_receipt')
    ensure(committed_members <= src_members and committed_grants <= src_grants, 'receipt_edge_absent_in_beam')
    ensure(len(src_members) == 4 and len(src_grants) == 19, 'beam_relationship_count_changed')
    ensure(len(committed_members) == 2 and len(committed_grants) == 11, 'receipt_expected_counts_changed')
    ensure(all(r.get('can_view') is True and all(r.get(k) is False for k in ('can_create','can_edit','can_delete'))
               for r in target['group_menu_access']), 'crud_or_view_safety_violation')
    held_m = sorted(src_members - committed_members)
    held_v = sorted(src_grants - committed_grants)
    ensure((len(held_m), len(held_v)) == (2, 8), 'held_edge_counts_changed')
    details = []
    def reasons(entity, ident):
        out=[]
        if ident in mismatch_ids[entity]:
            out.append(entity + '_BUSINESS_KEY_MISMATCH')
        if ident in status_ids[entity]:
            out.append(entity + '_STATUS_MISMATCH')
        return out
    for u, g in held_m:
        r = reasons('users', u) + reasons('groups', g)
        usr, grp = maps['users'][1][u], maps['groups'][1][g]
        if bool(usr['is_active']) and bool(grp['is_active']):
            r.append('WOULD_CREATE_EFFECTIVE_ACCESS')
        ensure(r, 'held_membership_reason_missing')
        details.append(dict(category='HELD_MEMBERSHIP', entity='membership', record_id=u, related_id=g,
                            field='user_id/group_id', beam_value='ASSIGNED', postgres_value='MISSING',
                            recommendation='HOLD', reason=';'.join(r), safety_gate='NO_WRITE'))
    for g, m in held_v:
        r = reasons('groups', g) + reasons('menus', m)
        grp = maps['groups'][1][g]
        if bool(grp['is_active']):
            r.append('ACTIVE_GROUP_GRANT_BLOCKED')
        ensure(r, 'held_grant_reason_missing')
        details.append(dict(category='HELD_MENU_VISIBILITY', entity='menu_visibility', record_id=g, related_id=m,
                            field='group_id/menu_id', beam_value='CAN_VIEW_TRUE', postgres_value='MISSING',
                            recommendation='HOLD', reason=';'.join(r), safety_gate='NO_WRITE'))
    return details, held_m, held_v


def write_private_atomic(path, data):
    # Avoid following symlinks or silently overwriting a pre-existing dossier.
    ensure(not path.exists() and not path.is_symlink(), 'private_report_already_exists_' + path.name)
    fd, temp = tempfile.mkstemp(prefix='.c1_audit_', dir=PRIVATE)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def report_csv(rows):
    import io
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=COLS)
    writer.writeheader()
    for row in rows:
        writer.writerow(row)
    return out.getvalue().encode('utf-8')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--execute-read-only', action='store_true', required=True)
    p.add_argument('--pg-host', default='127.0.0.1')
    p.add_argument('--pg-port', type=int, default=5433)
    p.add_argument('--pg-user', default='postgres')
    args=p.parse_args()
    try:
        ensure((args.pg_host,args.pg_port,args.pg_user) == ('127.0.0.1',5433,'postgres'), 'only_local_c1_test_allowed')
        ensure(not CSV_OUT.exists() and not CSV_OUT.is_symlink() and
               not JSON_OUT.exists() and not JSON_OUT.is_symlink(), 'report_already_exists_no_overwrite')
        base_receipt=rehearsal.check_receipt()
        receipt_bytes=private_file(REL_RECEIPT)
        receipt=json.loads(receipt_bytes)
        ensure(receipt.get('kind') == 'C1_TEST_SAFE_RELATIONSHIP_IMPORT' and
               receipt.get('status') == 'COMMITTED_AND_INDEPENDENTLY_VERIFIED' and
               receipt.get('database') == DB and
               receipt.get('crud_permissions_added') == 0 and
               receipt.get('existing_records_updated') == 0 and
               receipt.get('user_or_group_activated') is False and
               receipt.get('held_counts') == {'memberships': 2, 'menu_visibility': 8},
               'relationship_receipt_invalid')
        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/3: fresh BEAM snapshot READ-ONLY; values suppressed', flush=True)
        source=base.source_snapshot(CoreApiClient())
        import psycopg
        from psycopg.rows import dict_row
        pw=getpass('PostgreSQL C1 TEST READ-ONLY password: ')
        opts=dict(host=args.pg_host,port=args.pg_port,user=args.pg_user,password=pw,
                  dbname=DB,connect_timeout=8,row_factory=dict_row,
                  options='-c default_transaction_read_only=on -c statement_timeout=30000')
        print('STEP 2/3: PostgreSQL READ-ONLY snapshot and receipt verification', flush=True)
        with psycopg.connect(**opts) as conn:
            conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            check=conn.execute("SELECT current_database() AS db, current_setting('transaction_read_only') AS ro").fetchone()
            ensure(check['db'] == DB and check['ro'] == 'on', 'not_c1_read_only')
            target=rehearsal.snapshot(conn)
        for entity, table in (('users','user_account'),('groups','user_group'),('menus','menu')):
            expected={'users':9,'groups':4,'menus':11}[entity]
            ensure(len(source[entity]) == expected and len(target[table]) == expected,
                   'unexpected_entity_count_' + entity)
        for entity, table, key in (('users','user_account','user_id'),('groups','user_group','group_id'),('menus','menu','menu_id')):
            ids={base.uuid_text(r[key], key):r for r in target[table]}
            for u in base_receipt['imported_uuids'][entity]:
                ensure(ids[base.uuid_text(u, key)]['is_active'] is False, 'base_import_activated_' + entity)
        rows, maps, mismatch_ids, status_ids=collect_conflicts(source, target)
        edges, held_m, held_v=examine_edges(source,target,receipt,maps,mismatch_ids,status_ids)
        rows+=edges
        count=Counter(x['category'] for x in rows)
        ensure(count['BUSINESS_KEY_MISMATCH'] == 3 and
               count['HELD_MEMBERSHIP'] == 2 and count['HELD_MENU_VISIBILITY'] == 8,
               'identity_or_held_profile_changed_manual_review_required')
        summary={
            'status':'PASS_C1_POSTCOMMIT_READ_ONLY_AUDIT', 'database':DB,
            'generated_utc':datetime.now(timezone.utc).isoformat(),
            'counts':dict(sorted(count.items())),
            'committed_base':base_receipt['counts'],
            'committed_relationships':{'memberships':2,'menu_visibility':11},
            'remaining_held':{'memberships':len(held_m),'menu_visibility':len(held_v)},
            'effective_permission_write_granted':False,
            'business_key_mismatch_not_auto_resolved':True,
            'status_mismatch_count_may_include_deliberately_disabled_imports':True,
            'cutover_allowed':False, 'approval_gate':'DENY_ALL_WRITES',
            'source_snapshot_consistency':'BEAM_SEQUENTIAL_READS_NOT_ATOMIC_WITH_PG',
            'base_receipt_sha256':hashlib.sha256(private_file(rehearsal.RECEIPT)).hexdigest(),
            'relationship_receipt_sha256':hashlib.sha256(receipt_bytes).hexdigest(),
            'private_report':str(CSV_OUT), 'no_database_writes':True,
        }
        print('STEP 3/3: write private local dossier and summary (no row data printed)',flush=True)
        write_private_atomic(CSV_OUT,report_csv(rows))
        write_private_atomic(JSON_OUT,(json.dumps(summary,indent=2,sort_keys=True)+'\n').encode())
        print(json.dumps(summary,indent=2))
        return 0
    except Exception as exc:
        print(json.dumps({'status':'FAILED_CLOSED_READ_ONLY','error_type':type(exc).__name__,
                          'detail_suppressed':True,'no_database_writes':True}))
        return 1

if __name__=='__main__':
    sys.exit(main())
