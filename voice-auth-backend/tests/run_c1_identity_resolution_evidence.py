#!/usr/bin/env python3
"""Generate PRIVATE, READ-ONLY per-case evidence from fresh BEAM and PostgreSQL snapshots.

Requires prior reconciliation + conflict-report scripts in tests/. No database
writes, permissions changes, approval, import, or exposure of credentials.
Run: python -m tests.run_c1_identity_resolution_evidence --execute-read-only \
  --pg-host 127.0.0.1 --pg-port 5433 --pg-user postgres

The local evidence file contains sensitive display names, usernames, IDs,
status values and relationships. NEVER share it; terminal output is aggregate.
"""
from __future__ import annotations
import argparse
from collections import Counter
import csv
from getpass import getpass
import json
import os
from pathlib import Path
import stat
import sys

from tests import run_c1_beam_pg_reconciliation as base
from tests import run_c1_migration_conflict_report as conflict

EXPECTED_DB = 'coreanalytics_c1_test'
EVIDENCE_FIELDS = ('case_id','entity','issue','source_uuid','target_uuid',
                   'field','beam_value','postgres_value','suggested_action',
                   'decision','reviewer_ref','evidence_ref','notes')
SENSITIVE = ('password','token','hash','email','voice','embedding','secret','credential')
FIELDS = {
 'users': {'UUID_MATCHES_DIFFERENT_CODE':'username', 'DIFFERENT_DISPLAY_NAME':'display_name', 'DIFFERENT_IS_ACTIVE':'is_active'},
 'groups': {'UUID_MATCHES_DIFFERENT_CODE':'group_code','DIFFERENT_GROUP_NAME':'group_name',
            'DIFFERENT_DESCRIPTION':'description','DIFFERENT_IS_ACTIVE':'is_active'},
 'menus': {'UUID_MATCHES_DIFFERENT_CODE':'menu_code','DIFFERENT_MENU_NAME':'menu_name',
           'DIFFERENT_ROUTE_KEY':'route_key','DIFFERENT_SORT_ORDER':'sort_order',
           'DIFFERENT_IS_ACTIVE':'is_active'},
}
TABLE_BY_ENTITY = {'users':'user_account','groups':'user_group','menus':'menu'}
ID_BY_ENTITY = {'users':'user_id','groups':'group_id','menus':'menu_id'}


def ensure_private(path: Path, is_dir=False):
    if path.is_symlink():
        raise RuntimeError('symlink_not_allowed')
    st = path.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise RuntimeError('owner_or_permissions_invalid')
    if is_dir and not stat.S_ISDIR(st.st_mode):
        raise RuntimeError('not_a_directory')
    if not is_dir and not stat.S_ISREG(st.st_mode):
        raise RuntimeError('not_a_regular_file')
    return path


def write_new(path, data):
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
    if hasattr(os, 'O_NOFOLLOW'): flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    try:
        with os.fdopen(fd, 'w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(f, fieldnames=EVIDENCE_FIELDS)
            writer.writeheader(); writer.writerows(data)
    except BaseException:
        try: path.unlink()
        except OSError: pass
        raise


def compare_current(src, dest, historical):
    live = conflict.create_cases(src,dest)
    # Case numbers are positional. Verify full case identity and issue and
    # exact UUID tuple BEFORE associating local case numbers with live values.
    required = ('case_id','entity','source_uuid','target_uuid','issue')
    if len(live) != len(historical):
        raise RuntimeError('snapshot_drift_case_count')
    for now, old in zip(live,historical):
        if any(now[k] != old[k] for k in required):
            raise RuntimeError('snapshot_drift_case_mapping')
    return live


def source_indexes(src, dest):
    source_by = {}; target_by={}
    for entity in TABLE_BY_ENTITY:
        idkey=ID_BY_ENTITY[entity]
        source_by[entity] = {base.uuid_text(r[idkey],idkey):r for r in src[entity]}
        target_by[entity] = {base.uuid_text(r[idkey],idkey):r for r in dest[TABLE_BY_ENTITY[entity]]}
    return source_by,target_by


def render(v):
    # Prevent spreadsheet formulas, control characters and huge cells.
    if v is None: return '<NULL>'
    if isinstance(v,bool): return 'true' if v else 'false'
    if not isinstance(v,(str,int,float)):
        return '<UNSUPPORTED_TYPE>'
    s=str(v).replace('\r',' ').replace('\n',' ').replace('\t',' ')
    if len(s)>240: s=s[:240]+' [TRUNCATED]'
    if s and s[0] in ('=','+','-','@'): s="'"+s
    return s


def evidence_rows(cases,src,dest):
    sidx,tidx=source_indexes(src,dest)
    items=[]
    for c in cases:
        entity=c['entity']; issue=c['issue']
        sid=c['source_uuid']; tid=c['target_uuid']
        field=FIELDS.get(entity,{}).get(issue,'')
        if any(x in field.lower() for x in SENSITIVE):
            raise RuntimeError('sensitive_field_blocked')
        sv=''; tv=''; advice='HOLD_AND_INVESTIGATE'
        if field:
            base.require(sid in sidx[entity] and tid in tidx[entity], 'missing_case_row')
            sv=render(sidx[entity][sid].get(field))
            tv=render(tidx[entity][tid].get(field))
            advice = 'INVESTIGATE_IDENTITY_NO_AUTOMATIC_CHANGE' if issue=='UUID_MATCHES_DIFFERENT_CODE' else (
                'VERIFY_ACCOUNT_STATUS_NO_AUTO_ACTIVATION' if issue=='DIFFERENT_IS_ACTIVE' else 'REVIEW_AUTHORITATIVE_VALUE')
        elif entity in TABLE_BY_ENTITY and issue=='MISSING_IN_TARGET':
            base.require(sid in sidx[entity] and not tid, 'missing_source_row')
            field='identity_and_dependencies'
            key={'users':'username','groups':'group_code','menus':'menu_code'}[entity]
            sv=render(sidx[entity][sid].get(key))
            tv='<MISSING>'
            advice='VERIFY_INSERT_IDENTITY_DEPENDENCIES_NO_AUTOMATIC_IMPORT'
        elif entity=='memberships':
            field='assigned_membership'; sv='true';tv='false'
            advice='VERIFY_USER_AND_GROUP_EXIST_NO_AUTO_ASSIGNMENT'
        elif entity=='menu_visibility':
            field='can_view';sv='true';tv='false'
            advice='REQUIRES_RBAC_APPROVAL_NO_AUTO_CREATE_EDIT_DELETE'
        else:
            raise RuntimeError('unhandled_issue')
        items.append({
            'case_id':c['case_id'], 'entity':entity, 'issue':issue,
            'source_uuid':sid,'target_uuid':tid,'field':field,
            'beam_value':sv,'postgres_value':tv,
            'suggested_action':advice,'decision':'HOLD',
            'reviewer_ref':'','evidence_ref':'','notes':''})
    return items


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--execute-read-only',action='store_true',required=True)
    p.add_argument('--pg-host',default='127.0.0.1')
    p.add_argument('--pg-port',type=int,default=5433)
    p.add_argument('--pg-user',default='postgres')
    p.add_argument('--input-dir',default='c1_private_review')
    p.add_argument('--output-name',default='c1_identity_resolution_evidence.csv')
    a=p.parse_args()
    try:
        base.require(1<=a.pg_port<=65535,'invalid_port')
        base.require(a.output_name == 'c1_identity_resolution_evidence.csv', 'unsafe_output_name')
        directory=ensure_private(Path(a.input_dir),True)
        case_path=ensure_private(directory/'c1_manual_review_cases.csv')
        summary_path=ensure_private(directory/'c1_conflict_summary.json')
        with summary_path.open(encoding='utf-8') as f: summ=json.load(f)
        base.require(summ.get('database')==EXPECTED_DB,'wrong_database')
        base.require(summ.get('migration_decision')=='BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED','approval_status_unexpected')
        with case_path.open(newline='',encoding='utf-8') as f:
            historical=list(csv.DictReader(f))
        base.require(len(historical)>0,'empty_historical_cases')
        from app.clients.core_api_client import CoreApiClient
        print('STEP 1/3: fresh BEAM READ snapshot (values suppressed)')
        src=base.source_snapshot(CoreApiClient())
        print('STEP 2/3: fresh PostgreSQL C1 TEST READ-ONLY snapshot')
        pw=getpass('PostgreSQL TEST read-only connection password: ')
        try:
            dest=base.target_snapshot(a.pg_host,a.pg_port,a.pg_user,pw)
        finally:
            del pw
        now=compare_current(src,dest,historical)
        report=base.reconcile(src,dest)
        base.require(report['conflict_count']==summ['conflict_count'],'snapshot_drift_count')
        rows=evidence_rows(now,src,dest)
        print('STEP 3/3: write local PRIVATE case evidence (terminal aggregate only)')
        output=directory/a.output_name
        write_new(output,rows)
        print(json.dumps({'status':'PASS_READ_ONLY_EVIDENCE_CREATED',
           'database':EXPECTED_DB,'cases':len(rows),
           'by_entity':dict(sorted(Counter(r['entity'] for r in rows).items())),
           'approval_gate':'DENY_ALL_WRITES','default_decision':'HOLD',
           'private_output':str(output), 'file_permissions':'0600',
           'contains_local_sensitive_identifiers_and_names':True,
           'no_migration_performed':True},indent=2))
        return 0
    except Exception as exc:
        # No leaking UUIDs, names, BEAM responses, SQL connection details.
        print(json.dumps({'status':'FAILED_CLOSED','error_type':type(exc).__name__,
                          'detail_suppressed':True,'no_migration_performed':True}))
        return 1

if __name__=='__main__': sys.exit(main())
