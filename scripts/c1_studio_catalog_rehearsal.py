"""Run a rollback-only catalog handoff against an isolated PostgreSQL clone."""

import base64
from collections import Counter
import json

import c1_studio_final_native_one_pass as preview

HANDOFF_SQL = preview.BACKEND/'migrations'/'093_c1_catalog_provider_handoff.sql'
HANDOFF_TYPES = {kind:preview.TYPES[kind] for kind in ('DATASET','PIPELINE','CHART','SCHEDULE')}
SESSION_LOCK = 1264110


def catalog_provider_active(conn):
    if not preview.scalar(conn, "SELECT to_regclass('ca_studio.catalog_provider_handoff') IS NOT NULL"):
        return False
    return preview.scalar(conn, 'SELECT EXISTS (SELECT 1 FROM ca_studio.catalog_provider_handoff WHERE singleton)')


def promoted_catalog_counts(conn):
    counts = {row['object_type']:row['objects'] for row in conn.execute("""
        SELECT original.object_type,count(*) AS objects
        FROM ca_studio.catalog_provider_handoff handoff
        CROSS JOIN LATERAL jsonb_to_recordset(handoff.old_catalog) original(object_type text,object_id uuid)
        JOIN ca_studio.object_catalog live ON (live.object_type,live.object_id)=(original.object_type,original.object_id)
        WHERE live.object_status<>'SHADOW_CATALOG_ONLY'
        GROUP BY original.object_type
    """)}
    if counts != HANDOFF_TYPES:
        preview.halt('CATALOG_HANDOFF_ACTIVE_SCOPE_CHANGED')
    return counts


def _json_sql(rows):
    encoded = base64.b64encode(json.dumps(rows,allow_nan=False).encode()).decode('ascii')
    return f"convert_from(decode('{encoded}','base64'),'UTF8')::jsonb"


def catalog_handoff_plan(conn):
    plan = conn.execute("""
            SELECT object_type,object_id::text,source_version,target_status,revisions,NULL::jsonb AS schedule_definition
            FROM ca_studio.beam_native_cutover_candidate
            UNION ALL
            SELECT 'CHART',object_id::text,source_version,'NATIVE_CHART',
                jsonb_build_object((source_version+1)::text,native_document),NULL
            FROM ca_studio.beam_chart_native_candidate
            UNION ALL
            SELECT 'SCHEDULE',object_id::text,current_version,'NATIVE_SCHEDULE',
                jsonb_build_object((current_version+1)::text,jsonb_build_object(
                    'source','POSTGRES_NATIVE','definition_state','NATIVE_SCHEDULE_DRAFT','definition',native_definition)),
                native_definition
            FROM ca_studio.beam_native_schedule_candidate
            ORDER BY 1,2
    """).fetchall()
    if Counter(row['object_type'] for row in plan) != HANDOFF_TYPES:
        preview.halt('CATALOG_HANDOFF_SCOPE_INCOMPLETE')
    return plan


def catalog_rehearsal(password, run_isolated):
    with preview.connect('postgres',password) as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        plan = catalog_handoff_plan(conn)
        users = [row['user_id'] for row in conn.execute("""
            SELECT created_by::text AS user_id FROM ca_studio.object_catalog WHERE created_by IS NOT NULL
            UNION SELECT created_by::text FROM ca_studio.object_document WHERE created_by IS NOT NULL
            UNION SELECT owner_user_id::text FROM ca_studio.object_owner
            UNION SELECT granted_by::text FROM ca_studio.object_share WHERE granted_by IS NOT NULL
        """)]
        tables = ('object_catalog','connection_metadata','object_owner','object_share',
                  'object_document','dataset_source_binding','scheduler_state')
        rows = {}
        for table in tables:
            representation = 'to_jsonb(t)'
            if table=='connection_metadata':
                representation += " || '{\"server_host\":\"rehearsal.invalid\",\"database_name\":\"rehearsal\",\"login_username\":null}'::jsonb"
            rows[table] = preview.scalar(conn,f"""
                SELECT coalesce(jsonb_agg({representation}),'[]') FROM ca_studio.{table} t
            """)
    migrations = preview.BACKEND/'migrations'
    setup = [
        "CREATE ROLE coreanalytics_app NOLOGIN;",
        "CREATE ROLE coreanalytics_pipeline_worker NOLOGIN;",
        "CREATE EXTENSION pgcrypto;",
        "CREATE SCHEMA ca_identity;",
        "CREATE TABLE ca_identity.user_account(user_id uuid PRIMARY KEY);",
        "CREATE TABLE ca_identity.user_group(group_id uuid PRIMARY KEY);",
        f"INSERT INTO ca_identity.user_account SELECT value::uuid FROM jsonb_array_elements_text({_json_sql(users)});",
        (migrations/'036_c1_studio_native_foundation.sql').read_text(),
        (migrations/'042_c1_studio_dataset_source_binding.sql').read_text(),
    ]
    setup.extend(f"""INSERT INTO ca_studio.{table}
        SELECT * FROM jsonb_populate_recordset(NULL::ca_studio.{table},{_json_sql(rows[table])});""" for table in tables)
    # These auxiliary relations only participate in the cutback fingerprint in
    # this rehearsal. Their full runtimes have separate isolated fixtures.
    setup.extend(f"CREATE TABLE ca_studio.{name}(fixture integer);" for name in (
        'dataset_query_definition','schedule_dispatch','pipeline_output','pipeline_source_snapshot',
        'native_dataset_archive','dashboard_publication',
    ))
    setup.extend([
        HANDOFF_SQL.read_text(),
        f"CREATE TEMP TABLE rehearsal_input AS SELECT {_json_sql(plan)} AS plan;",
        (preview.ROOT/'scripts'/'c1_studio_catalog_rehearsal.sql').read_text(),
    ])
    run_isolated('\n'.join(setup), suppress_output=True)
    print(f'PASS ISOLATED_CATALOG_HANDOFF {HANDOFF_TYPES} rollback_and_cutback_verified=true',flush=True)
    return plan
