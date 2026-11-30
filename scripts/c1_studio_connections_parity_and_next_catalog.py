#!/usr/bin/env python3
"""C1 Data Studio read-only PG integrity, bounded BEAM parity and module inventory.

The PG shadow check is independent from live BEAM availability. The live source
comparison is never marked PASS on cached data, HTTP 500, or API failures.
No table writes, no provider switch, no role grants, no runtime activation.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import getpass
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
IMPORTER = ROOT / 'scripts/c1_studio_connections_shadow_import.py'
REPORT = Path.home() / 'CoreAnalyticsV2-private-backups/c1-studio-native-connections'
EXPECTED_TABLES = {
    'migration_control','object_catalog','object_owner','object_share',
    'object_admin_group','connection_metadata','connection_vault',
    'object_document','job_run','scheduler_state','row_access_policy',
    'import_checkpoint','change_audit',
}
MODULES = ('DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD')
MAX_ROWS = 25000

class Stop(RuntimeError):
    pass


def abort(code):
    raise Stop(code)


def message(s):
    print(s, flush=True)


def gid(v):
    try: return str(uuid.UUID(str(v)))
    except (TypeError, ValueError, AttributeError): abort('INVALID_SOURCE_UUID')


def safe_keys(rows):
    # Keys only, NOT metadata values. Secret-looking key names are excluded.
    forbidden = ('PASSWORD','SECRET','TOKEN','CIPHER','HASH','PRIVATE','APIKEY','API_KEY',
                 'SIGNATURE','CREDENTIAL','ENCRYPTED','BEARER','KEY_MATERIAL')
    keys = set()
    for row in rows[:min(len(rows), 20)]:
        if not isinstance(row, dict): abort('INVALID_SOURCE_ROW_TYPE')
        for key in row:
            if (isinstance(key, str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,70}', key)
                    and not any(t in key.upper() for t in forbidden)):
                keys.add(key)
    return sorted(keys)[:100]


def write_private(data):
    REPORT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(REPORT, 0o700)
    file = REPORT / ('connections_parity_next_catalog_' +
                     dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '_' +
                     secrets.token_hex(3) + '.json')
    with file.open('x', encoding='utf-8') as out:
        os.fchmod(out.fileno(), 0o600)
        json.dump(data, out, indent=2, sort_keys=True)
        out.write('\n')
    message('REPORT: ' + str(file))


def load_existing_importer():
    if not IMPORTER.is_file(): abort('IMPORTER_NOT_INSTALLED')
    spec = importlib.util.spec_from_file_location('c1_shadow_readonly_helpers', IMPORTER)
    if spec is None or spec.loader is None: abort('IMPORTER_LOAD_FAILED')
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    for name in ('import_source','make_connection','safe_fingerprint'):
        if not callable(getattr(obj,name,None)): abort('IMPORTER_CONTRACT_CHANGED')
    return obj


def connect(password):
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(host='127.0.0.1', port=5433, dbname='coreanalytics',
        user='postgres', password=password, connect_timeout=8, row_factory=dict_row,
        application_name='c1_studio_shadow_readonly_parity',
        options='-c default_transaction_read_only=on -c statement_timeout=20000')


def get_actor_users(conn):
    if conn.execute('select current_database()').fetchone()['current_database'] != 'coreanalytics':
        abort('WRONG_DATABASE')
    rows = conn.execute('''SELECT user_id::text AS id FROM ca_identity.user_account
                           WHERE lower(username)='ronald' AND is_active AND NOT is_locked''').fetchall()
    if len(rows) != 1: abort('ACTOR_NOT_ACTIVE_UNIQUE')
    actor = rows[0]['id']
    admin = conn.execute('''SELECT COUNT(*)::integer AS n FROM ca_identity.user_group_member m
         JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
         WHERE m.user_id=%s::uuid AND g.group_code='ADMIN' ''', (actor,)).fetchone()['n']
    if admin != 1: abort('ACTOR_ADMIN_NOT_PROVEN')
    users = {r['id'] for r in conn.execute('SELECT user_id::text AS id FROM ca_identity.user_account')}
    groups = {r['id'] for r in conn.execute('SELECT group_id::text AS id FROM ca_identity.user_group')}
    return actor, users, groups


def read_pg_shadow(conn):
    tables = {r['tablename'] for r in conn.execute("SELECT tablename FROM pg_tables WHERE schemaname='ca_studio'")}
    if tables != EXPECTED_TABLES: abort('FOUNDATION_TABLE_SET_CHANGED')
    status = conn.execute("SELECT status FROM ca_studio.migration_control WHERE component='c1_studio_native'").fetchone()
    if not status or status['status'] != 'PREPARED': abort('FOUNDATION_STATUS_NOT_PREPARED')
    rows = conn.execute('''SELECT c.object_id::text AS connection_id,c.object_name AS connection_name,
      c.object_status,c.current_version,c.created_by::text AS created_by,
      c.created_at,c.updated_at,
      m.connector_type,m.server_host,m.server_port,m.database_name,m.login_username,m.auth_type,
      m.encrypt_transport,m.trust_server_certificate,m.connection_timeout_seconds,
      m.is_active,m.credential_state,
      o.owner_user_id::text AS owner_user_id
      FROM ca_studio.object_catalog c
      JOIN ca_studio.connection_metadata m ON m.connection_id=c.object_id
      JOIN ca_studio.object_owner o ON o.object_type='CONNECTION' AND o.object_id=c.object_id
      WHERE c.object_type='CONNECTION' ORDER BY c.object_id''').fetchall()
    if len(rows) > MAX_ROWS: abort('PG_CONNECTIONS_TOO_LARGE')
    other = conn.execute('''SELECT
      (SELECT count(*) FROM ca_studio.object_catalog WHERE object_type='CONNECTION')::integer AS catalog,
      (SELECT count(*) FROM ca_studio.object_owner WHERE object_type='CONNECTION')::integer AS owners,
      (SELECT count(*) FROM ca_studio.connection_metadata)::integer AS metadata,
      (SELECT count(*) FROM ca_studio.connection_vault)::integer AS vault,
      (SELECT count(*) FROM ca_studio.object_share WHERE object_type='CONNECTION')::integer AS shares,
      (SELECT count(*) FROM ca_studio.object_catalog WHERE object_type<>'CONNECTION')::integer AS other_catalog''').fetchone()
    checkpoints = conn.execute('''SELECT object_count, manifest_sha256, validated
      FROM ca_studio.import_checkpoint WHERE object_type='CONNECTION' AND source_system='BEAM'
      ORDER BY imported_at DESC''').fetchall()
    app_grants = conn.execute('''SELECT
      has_table_privilege('coreanalytics_app','ca_studio.object_catalog','SELECT') AS catalog_read,
      has_table_privilege('coreanalytics_app','ca_studio.connection_metadata','SELECT') AS connection_read,
      has_table_privilege('coreanalytics_app','ca_studio.connection_vault','SELECT') AS vault_read,
      has_table_privilege('coreanalytics_app','ca_studio.object_owner','SELECT') AS owner_read,
      has_table_privilege('coreanalytics_app','ca_studio.object_catalog','INSERT') AS catalog_write,
      has_table_privilege('coreanalytics_app','ca_studio.object_document','INSERT') AS document_write''').fetchone()
    shares = conn.execute('''SELECT object_id::text AS connection_id,principal_type,
      principal_id::text AS principal_id,access_role,granted_by::text AS granted_by
      FROM ca_studio.object_share WHERE object_type='CONNECTION'
      ORDER BY object_id,principal_type,principal_id''').fetchall()
    # additional detection of stray connection IDs and missing typed owners is in count equality
    return rows, other, checkpoints, app_grants, shares



def verify_pg_shadow_integrity(rows, other, checkpoints, app_grants, shares, known_users, known_groups):
    """PG-only integrity; deliberately NOT a BEAM source-parity claim."""
    if len(checkpoints) != 1:
        abort('PG_CHECKPOINT_NOT_UNIQUE')
    cp = checkpoints[0]
    if cp['validated'] is not False:
        abort('PG_CHECKPOINT_MUST_REMAIN_UNVALIDATED')
    if not isinstance(cp['manifest_sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', cp['manifest_sha256']):
        abort('PG_CHECKPOINT_FINGERPRINT_INVALID')
    n = cp['object_count']
    if type(n) is not int or not 1 <= n <= MAX_ROWS:
        abort('PG_CHECKPOINT_COUNT_INVALID')
    if len(rows) != n or other['catalog'] != n or other['owners'] != n or other['metadata'] != n:
        abort('PG_SHADOW_COUNT_INCONSISTENT')
    if other['vault'] != 0 or other['other_catalog'] != 0:
        abort('PG_SHADOW_UNEXPECTED_VAULT_OR_OTHER_CATALOG')
    if other['shares'] != len(shares):
        abort('PG_SHADOW_SHARES_COUNT_INCONSISTENT')
    if any(app_grants.values()):
        abort('PG_APP_RUNTIME_PERMISSIONS_NOT_FAIL_CLOSED')
    ids = [r['connection_id'] for r in rows]
    if len(set(ids)) != n:
        abort('PG_SHADOW_DUPLICATE_CONNECTION_ID')
    for row in rows:
        if (row['is_active'] is not False or row['credential_state'] != 'REKEY_REQUIRED'
                or row['object_status'] != 'REKEY_REQUIRED' or row['current_version'] != 1):
            abort('PG_SHADOW_CONNECTION_NOT_DORMANT')
        if row['owner_user_id'] not in known_users:
            abort('PG_SHADOW_OWNER_MISSING_IN_MAIN')
        if row['created_by'] is not None and row['created_by'] not in known_users:
            abort('PG_SHADOW_CREATOR_MISSING_IN_MAIN')
    for share in shares:
        if share['connection_id'] not in set(ids):
            abort('PG_SHADOW_SHARE_ORPHAN')
        principal_ids = known_users if share['principal_type'] == 'USER' else known_groups if share['principal_type'] == 'GROUP' else set()
        if share['principal_id'] not in principal_ids:
            abort('PG_SHADOW_SHARE_PRINCIPAL_MISSING_IN_MAIN')
        if share['access_role'] not in {'EDITOR','VIEWER'}:
            abort('PG_SHADOW_SHARE_ROLE_INVALID')
        if share['granted_by'] is not None and share['granted_by'] not in known_users:
            abort('PG_SHADOW_SHARE_GRANTER_MISSING_IN_MAIN')
    return {'status':'PASS_PG_SHADOW_INTEGRITY_ONLY',
            'connection_count':n,'owner_count':other['owners'],'share_count':len(shares),
            'vault_rows':other['vault'],'active_shadow_connections':0,
            'checkpoint_validated':False,'runtime_permissions':'FAIL_CLOSED',
            'live_beam_parity_proven':False,'global_catalog_completeness_proven':False}


_SOURCE_READ_CODES = frozenset({
    'BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT',
    'BEAM_CONNECTION_LIST_UNAVAILABLE',
    'BEAM_OWNERSHIP_GET_FAILED_NO_IMPORT',
    'BEAM_OWNERSHIP_READ_DISABLED_IN_ENV',
    'BEAM_OWNERSHIP_SIGNING_KEY_NOT_CONFIGURED',
    'OWNERSHIP_PROVIDER_NOT_BEAM_DO_NOT_CHANGE_ENV_BLINDLY',
    'BEAM_SOURCE_ZERO_CONNECTIONS_REVIEW_REQUIRED',
})
_RETRYABLE_CODES = frozenset({
    'BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT',
    'BEAM_CONNECTION_LIST_UNAVAILABLE',
})


def safe_read_code(exc):
    """Never print driver/server exception strings, even in JSON reports."""
    if type(exc).__name__ != 'Stop':
        return 'SOURCE_' + ('COREAPI_ERROR' if type(exc).__name__ == 'CoreApiError' else 'UNAVAILABLE')
    code = str(exc)
    return code if code in _SOURCE_READ_CODES else 'SOURCE_CONTRACT_OR_ACCESS_BLOCKED'


def read_beam_with_bounded_retry(reader, actor, users, groups, *, sleep_fn=time.sleep, attempts=2):
    """Only actor-visible BEAM LIST / Ownership GET. Never mutation or import.

    The importer may run one extra READ-only diagnostic request on a failed LIST.
    We retry at most once; persistent HTTP 500 is not hidden by a cached PASS.
    """
    for turn in range(attempts):
        try:
            return reader.import_source(actor, users, groups), None
        except Exception as exc:
            code = safe_read_code(exc)
            message('BEAM_CONNECTION_SOURCE: ' + ('RETRYABLE_READ_FAILURE' if code in _RETRYABLE_CODES else 'BLOCKED') +
                    ' | attempt=' + str(turn+1) + '/' + str(attempts) + ' | code=' + code)
            if code not in _RETRYABLE_CODES or turn+1 == attempts:
                return None, code
            sleep_fn(1)
    return None, 'SOURCE_UNAVAILABLE'


def compare(source, rows, other, checkpoints, app_grants, shares, fingerprint):
    if len(checkpoints) != 1: abort('CONNECTION_CHECKPOINT_NOT_UNIQUE')
    if checkpoints[0]['validated']: abort('CHECKPOINT_PREMATURELY_VALIDATED')
    if checkpoints[0]['object_count'] != len(source): abort('CHECKPOINT_SOURCE_COUNT_MISMATCH')
    if checkpoints[0]['manifest_sha256'] != fingerprint: abort('SOURCE_DRIFT_SINCE_IMPORT')
    if any(app_grants.values()): abort('APP_ROLE_FAIL_CLOSED_CHANGED')
    if other['catalog'] != len(source) or other['owners'] != len(source) or other['metadata'] != len(source):
        abort('PG_SHADOW_COUNT_MISMATCH')
    if other['vault'] != 0: abort('SHADOW_VAULT_NONEMPTY')
    if other['other_catalog'] != 0: abort('UNEXPECTED_NON_CONNECTION_SHADOW_RECORDS')
    exp_shares = sum(len(r['shares']) for r in source)
    if other['shares'] != exp_shares: abort('SHADOW_SHARE_COUNT_MISMATCH')
    actual = {r['connection_id']: r for r in rows}
    if len(actual) != len(source): abort('SHADOW_ID_COUNT_MISMATCH')
    actual_share = sorted((r['connection_id'], r['principal_type'], r['principal_id'],
                            r['access_role'], r['granted_by']) for r in shares)
    expected_share = sorted((row['connection_id'], sh['principal_type'], sh['principal_id'],
                              sh['access_role'], sh['granted_by']) for row in source for sh in row['shares'])
    if actual_share != expected_share: abort('SHADOW_SHARING_CONTENT_MISMATCH')
    keys = ('connection_name','connector_type','server_host','server_port','database_name',
            'login_username','auth_type','encrypt_transport','trust_server_certificate',
            'connection_timeout_seconds','created_by','owner_user_id')
    for expected in source:
        actual_row = actual.get(expected['connection_id'])
        if actual_row is None: abort('SHADOW_MISSING_CONNECTION_UUID')
        for key in keys:
            if actual_row[key] != expected[key]:
                abort('SHADOW_FIELD_PARITY_' + key.upper())
        for stamp in ('created_at','updated_at'):
            if expected[stamp] is not None and actual_row[stamp] != expected[stamp]:
                abort('SHADOW_TIMESTAMP_PARITY_' + stamp.upper())
        if (actual_row['is_active'] or actual_row['credential_state'] != 'REKEY_REQUIRED'
                or actual_row['object_status'] != 'REKEY_REQUIRED' or actual_row['current_version'] != 1):
            abort('SHADOW_NOT_DORMANT_REKEY_REQUIRED')
    return {'result':'PASS_ACTOR_VISIBLE_PARITY','connections':len(source),
            'ownership':len(source),'shares':exp_shares,'source_enabled':sum(row['source_was_active'] for row in source),
            'postgres_enabled':0,'postgres_vault_records':0,'source_manifest_matches_checkpoint':True,
            'global_catalog_completeness_proven':False,'checkpoint_validated':False,
            'app_role_fail_closed':True}


def source_catalog_inventory(actor):
    """READ-only list methods. No GET/download/worker calls, no SQL execution.

    Errors are reported as class+fixed status, not backend/SQL/message contents.
    """
    from app.clients.core_api_client import core_api
    from app.services.studio_connections import _rows
    from app.services.studio_pipelines import pipeline_store
    from app.services.studio_charts import list_charts
    from app.services.studio_scheduler import list_schedules
    from app.services.studio_dashboard_designer import list_dashboards

    def dataset_list():
        response = core_api._post_mode('CoreStudioDatasetList', {'UserID': actor})
        rows = _rows(response)
        if len(rows) == 1 and rows[0].get('code')=='DATASET_LIST_EMPTY' and rows[0].get('success') in (True,1):
            return []
        if rows and rows[0].get('success') in (False, 0): abort('DATASET_LIST_SOURCE_FAILURE')
        from app.services.studio_object_access import visible_rows
        return visible_rows(actor,'DATASET',rows,'dataset_id')

    handlers = {
       'DATASET':dataset_list,
       'PIPELINE':lambda: pipeline_store.list(actor),
       'CHART':lambda: list_charts(actor),
       'SCHEDULE':lambda: list_schedules(actor),
       'DASHBOARD':lambda: list_dashboards(actor),
    }
    result = {}
    for kind, task in handlers.items():
        try:
            # Suppress legacy CoreApiClient debug logs that can expose catalog values.
            with open(os.devnull,'w',encoding='utf-8') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                rows = task()
            if not isinstance(rows,list) or len(rows)>MAX_ROWS: abort('INVALID_' + kind + '_LIST_SHAPE')
            if any(not isinstance(r,dict) for r in rows): abort('INVALID_' + kind + '_ROW_SHAPE')
            id_key = {'DATASET':'dataset_id','PIPELINE':'pipeline_id','CHART':'chart_id',
                      'SCHEDULE':'schedule_id','DASHBOARD':'dashboard_id'}[kind]
            ids = [gid(r.get(id_key)) for r in rows]
            if len(set(ids)) != len(ids): abort('DUPLICATE_' + kind + '_IDS')
            result[kind]={'status':'PASS_ACTOR_VISIBLE_LIST','count':len(rows),
                          'field_names_only':safe_keys(rows),
                          'global_completeness_proven':False}
            message('SOURCE_' + kind + ': PASS list count=' + str(len(rows)))
        except Exception as exc:
            # Only local class name from exception, no string/error message/server data.
            result[kind]={'status':'BLOCKED_SOURCE_LIST','error_class':type(exc).__name__,
                          'global_completeness_proven':False}
            message('SOURCE_' + kind + ': BLOCKED (response suppressed; ' + type(exc).__name__ + ')')
    return result


def selftest():
    assert safe_keys([{'dataset_id':'x','password_base64':'s','owner_user_id':'a'}]) == ['dataset_id','owner_user_id']
    assert gid('397ebb69-2aab-4bb0-89b6-731c1b95ab13')=='397ebb69-2aab-4bb0-89b6-731c1b95ab13'
    src = [{'connection_id':str(uuid.uuid4()),'connection_name':'Example','shares':[]}]
    assert len(src)==1 and safe_keys(src)==['connection_id','connection_name','shares']
    assert MODULES==('DATASET','PIPELINE','CHART','SCHEDULE','DASHBOARD')
    message('PASS_C1_STUDIO_CONNECTIONS_PARITY_NEXT_MODULES_SELFTEST')



def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--selftest', action='store_true', help='Offline only')
    args = p.parse_args()
    if args.selftest:
        selftest()
        test_integrity = verify_pg_shadow_integrity(
            [{'connection_id':str(uuid.UUID(int=1)), 'is_active':False,
              'credential_state':'REKEY_REQUIRED','object_status':'REKEY_REQUIRED',
              'current_version':1,'owner_user_id':str(uuid.UUID(int=2)), 'created_by':None}],
            {'catalog':1,'owners':1,'metadata':1,'vault':0,'shares':0,'other_catalog':0},
            [{'object_count':1,'manifest_sha256':'a'*64,'validated':False}],
            {'catalog_read':False}, [], {str(uuid.UUID(int=2))}, set())
        assert test_integrity['live_beam_parity_proven'] is False
        class MockReader:
            def __init__(self): self.count=0
            def import_source(self, *_args):
                self.count+=1
                if self.count==1: raise Stop('BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT')
                return []
        mock=MockReader()
        result, err=read_beam_with_bounded_retry(mock, 'actor',set(),set(),sleep_fn=lambda _:None)
        assert result==[] and err is None and mock.count==2
        class Broken:
            def import_source(self,*_): raise Stop('BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT')
        result,err=read_beam_with_bounded_retry(Broken(),'actor',set(),set(),sleep_fn=lambda _:None)
        assert result is None and err == 'BEAM_CONNECTION_LIST_GATEWAY_FAILED_NO_IMPORT'
        message('PASS_C1_STUDIO_PARITY_RESILIENCE_SELFTEST')
        return
    if not (BACKEND/'app/services/studio_connections.py').is_file():
        abort('BACKEND_SOURCE_NOT_FOUND')
    reader = load_existing_importer()
    password = getpass.getpass('PostgreSQL postgres password for READ-ONLY verification (localhost:5433): ')
    if not password: abort('POSTGRES_PASSWORD_EMPTY')
    with connect(password) as pg:
        actor, users, groups = get_actor_users(pg)
        pg_rows, counts, checkpoints, grants, shares = read_pg_shadow(pg)
    pg_integrity = verify_pg_shadow_integrity(pg_rows, counts, checkpoints, grants, shares, users, groups)
    message('PASS_C1_STUDIO_PG_SHADOW_INTEGRITY: records=' + str(pg_integrity['connection_count']) +
            ', ownership=' + str(pg_integrity['owner_count']) +
            ', shares=' + str(pg_integrity['share_count']) +
            ', vault=0, runtime=FAIL_CLOSED')
    message('Refreshing BEAM actor-visible Connections (READ ONLY; bounded retry)...')
    source, source_error = read_beam_with_bounded_retry(reader, actor, users, groups)
    summary = {'status':'BLOCKED_LIVE_SOURCE_READ',
               'error_code': source_error or 'SOURCE_UNAVAILABLE',
               'connection_count_pg': pg_integrity['connection_count'],
               'live_beam_parity_proven':False,
               'global_catalog_completeness_proven':False,
               'checkpoint_validated':False}
    if source is not None:
        try:
            fingerprint = reader.safe_fingerprint(source)
            summary = compare(source,pg_rows,counts,checkpoints,grants,shares,fingerprint)
            summary['status'] = 'PASS_ACTOR_VISIBLE_PARITY'
            summary['live_beam_parity_proven'] = True
            message('PASS_C1_STUDIO_CONNECTIONS_ACTOR_VISIBLE_PARITY: count=' + str(summary['connections']) +
                    ', ownership=' + str(summary['ownership']) + ', shares=' + str(summary['shares']))
        except Stop as exc:
            # A source drift or DB mismatch is a real BLOCKER; do not claim parity.
            code = str(exc)
            allowed = {'SOURCE_DRIFT_SINCE_IMPORT','CHECKPOINT_SOURCE_COUNT_MISMATCH',
                       'SHADOW_FIELD_PARITY_CONNECTION_NAME','SHADOW_ID_COUNT_MISMATCH',
                       'SHADOW_SHARING_CONTENT_MISMATCH','SHADOW_TIMESTAMP_PARITY_CREATED_AT',
                       'SHADOW_TIMESTAMP_PARITY_UPDATED_AT','SHADOW_NOT_DORMANT_REKEY_REQUIRED'}
            summary = {'status':'BLOCKED_LIVE_PARITY_MISMATCH',
                       'error_code':code if code in allowed else 'PARITY_CONTENT_MISMATCH',
                       'live_beam_parity_proven':False,
                       'global_catalog_completeness_proven':False,
                       'checkpoint_validated':False}
            message('BLOCKED_C1_STUDIO_CONNECTIONS_PARITY_MISMATCH: '+summary['error_code'])
    else:
        message('PARTIAL_C1_STUDIO_CONNECTIONS_PARITY: BEAM source unavailable; PG integrity verified only.')
    message('Inspecting next-module BEAM LIST contracts independently (READ ONLY)...')
    try:
        inventory = source_catalog_inventory(actor)
    except Exception as exc:
        # Imports or shared client setup can fail; still write the PG-only report.
        inventory = {kind:{'status':'BLOCKED_CLIENT_INITIALIZATION',
                           'error_class':type(exc).__name__,
                           'global_completeness_proven':False}
                     for kind in MODULES}
        message('NEXT_MODULES: BLOCKED_CLIENT_INITIALIZATION ('+type(exc).__name__+')')
    output = {'audit':'C1_SHADOW_PARITY_NEXT_MODULE_LIST_READ_ONLY_RESILIENT',
       'timestamp_utc':dt.datetime.now(dt.timezone.utc).isoformat(),
       'postgres_database':'coreanalytics','source':'BEAM',
       'postgres_shadow_integrity':pg_integrity,
       'connections_parity':summary,'next_module_actor_visible_lists':inventory,
       'database_write':False,'beam_write':False,'provider_cutover':False,
       'secret_values_in_report':False,'file_paths_in_report':False,
       'source_record_ids_in_report':False}
    write_private(output)
    message('NO WRITES. Checkpoint UNVALIDATED. BEAM provider and WRITE fence unchanged.')
    if summary.get('live_beam_parity_proven') and all(v['status']=='PASS_ACTOR_VISIBLE_LIST' for v in inventory.values()):
        message('PASS_C1_STUDIO_CONNECTIONS_PARITY_AND_NEXT_MODULE_LISTS')
    else:
        message('PARTIAL_C1_STUDIO_NEXT_STAGE: see report; never treat PG-only verification as BEAM parity.')

if __name__ == '__main__':
    try: main()
    except Stop as exc:
        message('STOP_C1_STUDIO_NEXT_STAGE: ' + str(exc))
        raise SystemExit(2) from None
    except KeyboardInterrupt:
        message('INTERRUPTED: no writes were attempted.')
        raise SystemExit(130) from None
    except Exception as exc:
        message('STOP_C1_STUDIO_NEXT_STAGE: ' + type(exc).__name__ +
                ' (BEAM/PG errors suppressed; no writes attempted)')
        raise SystemExit(2) from None
