#!/usr/bin/env python3
"""C1 BEAM -> PostgreSQL review queue: strictly READ ONLY; private local output.

Uses the previously tested tests.run_c1_beam_pg_reconciliation module. Requires
its original file to remain installed. Never prints source values or identifiers.
Private CSV contains UUID relationship keys; keep the output directory private.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from getpass import getpass
import csv
import io
import json
import os
from pathlib import Path
import stat
import sys
from uuid import UUID

from tests import run_c1_beam_pg_reconciliation as base

FIELDS = {
    'users': ('display_name', 'is_active'),
    'groups': ('group_name', 'description', 'is_active'),
    'menus': ('menu_name', 'route_key', 'is_active', 'sort_order'),
}
ENTITY = (
    ('users', 'users', 'user_account', 'user_id', 'username'),
    ('groups', 'groups', 'user_group', 'group_id', 'group_code'),
    ('menus', 'menus', 'menu', 'menu_id', 'menu_code'),
)
COLUMNS = ['case_id', 'entity', 'source_uuid', 'target_uuid', 'issue', 'review_action', 'decision']


def idstr(v):
    return base.uuid_text(v, 'reference')


def check(cond, msg):
    base.require(cond, msg)


def compare_local(a, b, field):
    if field == 'is_active':
        return type(a) is bool and type(b) is bool and a == b
    if field == 'sort_order':
        return type(a) is int and type(b) is int and a == b
    return (a or '') == (b or '')


def create_cases(source, target):
    cases=[]

    def add(entity, source_id, target_id, issue, action):
        cases.append(dict(case_id='', entity=entity, source_uuid=source_id or '',
                          target_uuid=target_id or '', issue=issue,
                          review_action=action, decision='PENDING_MANUAL_REVIEW'))

    for entity, srckey, dstkey, idcol, codecol in ENTITY:
        src=source[srckey]
        dst=target[dstkey]
        by_id={idstr(r[idcol]):r for r in dst}
        by_code=defaultdict(list)
        for r in dst:
            by_code[base.normalized(r.get(codecol))].append(idstr(r[idcol]))
        src_ids=set()
        for r in src:
            sid=idstr(r[idcol]); src_ids.add(sid)
            code=base.normalized(r.get(codecol))
            if sid not in by_id:
                collisions=[other for other in by_code.get(code,[]) if other!=sid]
                if collisions:
                    for other in collisions:
                        add(entity,sid,other,'CODE_MATCHES_DIFFERENT_UUID','BLOCK_REVIEW_IDENTIFIER_COLLISION')
                else:
                    add(entity,sid,'','MISSING_IN_TARGET','REVIEW_INSERT_WITH_SAME_UUID')
                continue
            d=by_id[sid]
            if base.normalized(d.get(codecol)) != code:
                add(entity,sid,sid,'UUID_MATCHES_DIFFERENT_CODE','REVIEW_BUSINESS_KEY')
            for field in FIELDS[entity]:
                if not compare_local(r.get(field), d.get(field), field):
                    add(entity,sid,sid,'DIFFERENT_'+field.upper(),'REVIEW_FIELD_NO_AUTOMATIC_OVERWRITE')
        for tid in by_id:
            if tid not in src_ids:
                add(entity,'',tid,'TARGET_ONLY','PRESERVE_AND_REVIEW_ORIGIN')

    dst_members={(idstr(r['user_id']),idstr(r['group_id'])) for r in target['user_group_member']}
    for uid,gid in sorted(source['memberships']-dst_members):
        add('memberships',uid,gid,'MISSING_IN_TARGET','REVIEW_USER_GROUP_RELATION')
    for uid,gid in sorted(dst_members-source['memberships']):
        add('memberships',uid,gid,'TARGET_ONLY','PRESERVE_AND_REVIEW_RELATION')

    dst_visible={(idstr(r['group_id']),idstr(r['menu_id'])) for r in target['group_menu_access'] if r['can_view'] is True}
    for gid,mid in sorted(source['grants']-dst_visible):
        add('menu_visibility',gid,mid,'MISSING_CAN_VIEW','BLOCK_PENDING_CRUD_POLICY')
    for gid,mid in sorted(dst_visible-source['grants']):
        add('menu_visibility',gid,mid,'TARGET_ONLY_CAN_VIEW','PRESERVE_AND_REVIEW_PERMISSION')
    for row in target['group_menu_access']:
        if any(row.get(field) is True for field in ('can_create','can_edit','can_delete')):
            add('menu_visibility',idstr(row['group_id']),idstr(row['menu_id']),
                'TARGET_HAS_EXTRA_CRUD','BLOCK_REVIEW_PRIVILEGE_ESCALATION')

    for i,case in enumerate(cases, 1):
        case['case_id']=f'C1-{i:04d}'
    return cases


def secure_directory(path):
    if path.is_symlink():
        raise base.ReconcileError('unsafe_report_directory_symlink')
    if not path.exists():
        path.mkdir(mode=0o700,parents=False)
    info=path.stat()
    check(stat.S_ISDIR(info.st_mode), 'report_path_not_directory')
    check(info.st_uid == os.getuid(), 'report_directory_not_owned_by_current_user')
    check(not (info.st_mode & 0o077), 'report_directory_must_be_chmod_700')


def exclusive_file(path, write):
    # Private file; fail closed on collision and symlink.
    flags=os.O_WRONLY|os.O_CREAT|os.O_EXCL
    if hasattr(os,'O_NOFOLLOW'):
        flags |= os.O_NOFOLLOW
    fd=os.open(str(path),flags,0o600)
    with os.fdopen(fd,'w',encoding='utf-8',newline='') as f:
        write(f)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-read-only', action='store_true',required=True)
    parser.add_argument('--pg-host',default='127.0.0.1')
    parser.add_argument('--pg-port',type=int,default=5433)
    parser.add_argument('--pg-user',default='postgres')
    parser.add_argument('--output-dir',default='c1_private_review',help='Private local directory (0700)')
    args=parser.parse_args()
    if not 1<=args.pg_port<=65535:
        parser.error('invalid PostgreSQL port')
    try:
        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/4: read BEAM via existing READ-only methods')
        source=base.source_snapshot(CoreApiClient())
        print('STEP 2/4: PostgreSQL C1 test read-only snapshot')
        pw=getpass('PostgreSQL TEST read-only connection password: ')
        target=base.target_snapshot(args.pg_host,args.pg_port,args.pg_user,pw)
        del pw
        print('STEP 3/4: compare and prepare manual review queue')
        summary=base.reconcile(source,target)
        cases=create_cases(source,target)
        counts=dict(sorted(Counter((c['entity'],c['issue']) for c in cases).items()))
        summary['review_queue']={'total_cases':len(cases),
                                 'by_entity':dict(sorted(Counter(c['entity'] for c in cases).items())),
                                 'all_decisions':'PENDING_MANUAL_REVIEW',
                                 'notes':['One entity can generate multiple field cases',
                                          'UUID keys are in the PRIVATE CSV only',
                                          'CRUD source policy unavailable; no privilege inference']}
        summary['generated_utc']=datetime.now(timezone.utc).isoformat()
        summary['migration_decision']='BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED'
        directory=Path(args.output_dir)
        secure_directory(directory)
        path_summary=directory/'c1_conflict_summary.json'
        path_cases=directory/'c1_manual_review_cases.csv'
        check(not path_summary.exists() and not path_cases.exists(), 'report_already_exists_use_new_output_directory')
        print('STEP 4/4: write private local reports (no raw field values)')
        exclusive_file(path_summary,lambda f: f.write(json.dumps(summary,indent=2,sort_keys=True)+'\n'))
        def write_csv(f):
            w=csv.DictWriter(f,fieldnames=COLUMNS)
            w.writeheader(); w.writerows(cases)
        exclusive_file(path_cases,write_csv)
        print(json.dumps({'status':'PASS_READ_ONLY','database':base.TARGET_DB,
                          'field_difference_count':summary['conflict_count'],
                          'review_cases':len(cases),
                          'cases_by_entity':summary['review_queue']['by_entity'],
                          'migration_decision':summary['migration_decision'],
                          'private_report_directory':str(directory),
                          'file_permissions':'directory 0700 / files 0600',
                          'no_migration_performed':True},indent=2))
        return 0
    except Exception as exc:
        # Do not disclose connection strings, user identifiers or BEAM raw response.
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(exc).__name__,
                          'detail_suppressed':True,'no_migration_performed':True}))
        return 1

if __name__=='__main__':
    sys.exit(main())
