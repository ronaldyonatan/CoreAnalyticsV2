#!/usr/bin/env python3
"""Verify and stage the local PostgreSQL Data Studio migration."""
import argparse
import getpass
import hashlib
import ipaddress
import json
import os
import re
import secrets
import ssl
import subprocess
import sys

import c1_studio_final_native_one_pass as preview
from c1_studio_env import load_private_local_env, LocalEnvError
from c1_studio_catalog_rehearsal import (
    HANDOFF_SQL, HANDOFF_TYPES, SESSION_LOCK, catalog_handoff_plan, catalog_provider_active,
    catalog_rehearsal, promoted_catalog_counts,
)
from psycopg import Error as PostgresError, OperationalError
from psycopg.types.json import Jsonb

SQL = preview.BACKEND / "migrations/040_c1_studio_native_access.sql"
VERSION_SQL = SQL.with_name("041_c1_studio_reconcile_import_versions.sql")
BINDINGS_SQL = SQL.with_name("042_c1_studio_dataset_source_binding.sql")
QUERY_SQL = SQL.with_name("043_c1_studio_dataset_query_definition.sql")
PIPELINE_RUNTIME_COMPONENT = "c1_studio_pipeline_runtime"
PIPELINE_RUNTIME_FUNCTION = "ca_studio.c1_native_pipeline_submit(uuid,uuid,integer,uuid,bigint,uuid,text)"
PIPELINE_DRAFT_SQL = SQL.with_name("049_c1_native_pipeline_draft.sql")
PIPELINE_DRAFT_FUNCTION = "ca_studio.c1_native_pipeline_draft(uuid,uuid,bigint,uuid,text,text)"
PIPELINE_DRAFT_COMPONENT = "c1_studio_pipeline_drafts"
CONNECTIONS_SQL = SQL.with_name("044_c1_studio_native_connections.sql")
CONNECTION_SAVE_SQL = SQL.with_name("045_c1_studio_connection_save_without_login.sql")
CONNECTION_RUNTIME_SQL = SQL.with_name("046_c1_studio_connection_runtime.sql")
DIRECT_DATASET_SQL = SQL.with_name("047_c1_studio_direct_dataset_pilot.sql")
DIRECT_CATALOG_SQL = SQL.with_name("048_c1_studio_native_dataset_catalog.sql")
DIRECT_CATALOG_FUNCTION = "ca_studio.c1_native_direct_catalog(uuid,bigint,uuid,text)"
DIRECT_DATASET_FUNCTION = "ca_studio.c1_native_direct_dataset(uuid,uuid,uuid,bigint,uuid,text,text)"
CONNECTION_RUNTIME_FUNCTION = "ca_studio.c1_native_connection_runtime(uuid,uuid,bigint,uuid,text,integer,text)"
CONNECTIONS_FUNCTION = "ca_studio.c1_native_connections(uuid,uuid,bigint,uuid,text,text)"
CONNECTIONS_COMPONENT = "c1_studio_native_connections"
FUNCTION = "ca_studio.c1_native_change_access(uuid,text,uuid,bigint,uuid,text,text)"
HISTORY_FUNCTION = "ca_studio.c1_native_object_history(uuid,text,uuid,bigint,uuid,text)"
COMPONENT = "c1_studio_native_access"
IMPORTED_CHART_COMPONENT = 'c1_studio_imported_chart_parquet'
IMPORTED_CHART_FUNCTION = 'ca_studio.c1_imported_chart_parquet(uuid,uuid,bigint,uuid,text)'
CUTOVER_SQL = SQL.with_name("088_c1_native_cutover_preflight.sql")
IMPORTED_STORED_SQL = SQL.with_name("089_c1_imported_stored_snapshot.sql")
IMPORTED_PARQUET_SQL = SQL.with_name("090_c1_imported_parquet_handoff.sql")
SCHEDULE_HANDOFF_GUARD_SQL = SQL.with_name("091_c1_imported_schedule_handoff_guard.sql")


def preflight(conn):
    scalar = preview.scalar
    if scalar(conn, "SELECT current_database()") != preview.DBNAME:
        preview.halt("WRONG_DATABASE")
    counts = {
        row["object_type"]: row["total"]
        for row in conn.execute("""
            SELECT object_type,count(*) AS total FROM ca_studio.object_catalog
            WHERE (object_type='CONNECTION' AND object_status='NATIVE_CONNECTION') IS NOT TRUE
              AND (object_type='DATASET' AND object_status IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET')) IS NOT TRUE
              AND (object_type='PIPELINE' AND object_status='NATIVE_DRAFT') IS NOT TRUE
              AND (object_type='SCHEDULE' AND object_status='NATIVE_SCHEDULE') IS NOT TRUE
              AND (object_type='CHART' AND object_status IN ('NATIVE_CHART','NATIVE_CHART_ARCHIVED')) IS NOT TRUE
              AND (object_type='DASHBOARD' AND object_status IN ('NATIVE_DASHBOARD','NATIVE_DASH_ARCHIVED')) IS NOT TRUE
            GROUP BY object_type
        """)
    }
    if catalog_provider_active(conn):
        for kind, total in promoted_catalog_counts(conn).items():
            counts[kind] = counts.get(kind, 0) + total
    if counts != preview.TYPES:
        preview.halt("CATALOG_COUNTS_CHANGED")
    if scalar(conn, """
        SELECT count(*) FROM ca_studio.object_catalog c
        LEFT JOIN ca_studio.object_owner o USING (object_type,object_id)
        LEFT JOIN ca_studio.connection_metadata m
            ON c.object_type='CONNECTION' AND c.object_id=m.connection_id
        WHERE o.owner_user_id IS NULL
           OR (c.object_type='CONNECTION' AND m.connection_id IS NULL)
           OR (c.object_type<>'CONNECTION' AND NOT EXISTS (
               SELECT 1 FROM ca_studio.object_document d
               WHERE (d.object_type,d.object_id)=(c.object_type,c.object_id)))
    """):
        preview.halt("CATALOG_REFERENCE_INTEGRITY")
    if scalar(conn, """
        SELECT EXISTS (
            SELECT 1 FROM pg_catalog.pg_tables t
            CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p(privilege)
            WHERE t.schemaname IN ('ca_studio','ca_studio_preview')
              AND has_table_privilege('coreanalytics_app',
                  format('%I.%I',t.schemaname,t.tablename), p.privilege)
        )
    """):
        preview.halt("UNEXPECTED_APP_TABLE_PRIVILEGES")
    if not preview.check_existing(conn, preview.key_read()):
        preview.halt("PREVIEW_PREREQUISITE_MISSING")
    marker = scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
            WHERE component=%s AND version=1 AND status='PREPARED')
    """, (COMPONENT,))
    function = scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (FUNCTION,))
    nonce_table = scalar(conn, "SELECT to_regclass('ca_studio.access_request_nonce') IS NOT NULL")
    history = scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (HISTORY_FUNCTION,))
    if marker != function or marker != nonce_table or marker != history:
        preview.halt("ACCESS_INSTALL_STATE_MISMATCH")
    if marker:
        for procedure in (FUNCTION, HISTORY_FUNCTION):
            if not scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (procedure,)):
                preview.halt("ACCESS_EXECUTE_GRANT_MISSING")
    return marker


def version_mismatches(conn):
    return preview.scalar(conn, """
        SELECT count(*) FROM ca_studio.object_catalog c
        WHERE c.object_type<>'CONNECTION' AND NOT EXISTS (
            SELECT 1 FROM ca_studio.object_document d
            WHERE (d.object_type,d.object_id,d.version)=(c.object_type,c.object_id,c.current_version))
    """)

def dataset_bindings(conn):
    scalar = preview.scalar
    if not scalar(conn, "SELECT to_regclass('ca_studio.dataset_source_binding') IS NOT NULL"):
        return None
    result = {row["source_kind"]: row["total"] for row in conn.execute("""
        SELECT source_kind,count(*) AS total FROM ca_studio.dataset_source_binding GROUP BY source_kind
    """)}
    if scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.object_catalog c
        LEFT JOIN ca_studio.dataset_source_binding b
            ON b.dataset_id=c.object_id AND b.source_document_version=c.current_version
        WHERE c.object_type='DATASET' AND b.dataset_id IS NULL)
    """):
        preview.halt("DATASET_SOURCE_BINDING_INCOMPLETE")
    return result


def query_binding_rows(conn, *, staged=True):
    if not staged:
        return conn.execute("""
            SELECT c.object_id::text AS dataset_id, m.connection_id::text, m.connector_type,
                   d.version AS source_document_version
            FROM ca_studio.object_catalog c
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
                = (c.object_type,c.object_id,c.current_version)
            JOIN ca_studio.connection_metadata m ON m.connection_id::text=lower(d.document#>>'{definition,connection_id}')
            WHERE c.object_type='DATASET'
              AND lower(d.document#>>'{definition,source_schema}')='__coreanalytics_query__'
            ORDER BY c.object_id
        """).fetchall()
    return conn.execute("""
        SELECT b.dataset_id::text,b.connection_id::text,m.connector_type,b.source_document_version
        FROM ca_studio.dataset_source_binding b
        JOIN ca_studio.connection_metadata m USING (connection_id)
        WHERE b.source_kind='QUERY' ORDER BY b.dataset_id
    """).fetchall()


def query_definitions(conn):
    if not preview.scalar(conn, "SELECT to_regclass('ca_studio.dataset_query_definition') IS NOT NULL"):
        return None
    count = preview.scalar(conn, """
        SELECT count(*) FROM ca_studio.dataset_query_definition q
        JOIN ca_studio.dataset_source_binding b USING (dataset_id)
        JOIN ca_studio.connection_metadata m USING (connection_id)
        WHERE b.source_kind='QUERY' AND q.dialect=m.connector_type
    """)
    if count != len(query_binding_rows(conn)) or count != preview.scalar(
        conn, "SELECT count(*) FROM ca_studio.dataset_query_definition"
    ):
        preview.halt("DATASET_QUERY_DEFINITION_INTEGRITY")
    return count


def extract_queries(conn, bindings):
    actor = conn.execute("""
        SELECT u.user_id::text FROM ca_identity.user_account u
        WHERE lower(u.username)='ronald' AND u.is_active AND NOT u.is_locked
          AND EXISTS (SELECT 1 FROM ca_identity.user_group_member m
              JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
              JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id
              WHERE m.user_id=u.user_id)
    """).fetchall()
    if len(actor) != 1:
        preview.halt("BEAM_IMPORT_ACTOR_UNVERIFIED")
    env = {**os.environ, "STUDIO_DATASET_QUERY_METADATA_ENABLED": "true", "CORE_API_TIMEOUT": "10"}
    env.pop("C1_STUDIO_MAIN_ADMIN_PASSWORD", None)
    env.pop("CORE_IDENTITY_PG_PASSWORD", None)
    result = subprocess.run(
        [str(preview.PYTHON), "-m", "app.services.studio_native_dataset_import"],
        cwd=preview.BACKEND, env=env, input=json.dumps({"actor": actor[0]["user_id"], "bindings": bindings}),
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=60,
    )
    if result.returncode:
        preview.halt("BEAM_QUERY_DEFINITION_UNAVAILABLE_OR_UNSAFE")
    return json.loads(result.stdout)


def connections_version(conn):
    marker = conn.execute("""
        SELECT version,status FROM ca_studio.migration_control WHERE component=%s
    """, (CONNECTIONS_COMPONENT,)).fetchone()
    function = preview.scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (CONNECTIONS_FUNCTION,))
    if (marker is not None) != function:
        preview.halt("NATIVE_CONNECTION_INSTALL_STATE_MISMATCH")
    if marker is None:
        return 0
    if marker["status"] != "PREPARED" or marker["version"] not in (1, 2, 3, 4, 5):
        preview.halt("NATIVE_CONNECTION_INSTALL_VERSION_UNKNOWN")
    if not preview.scalar(conn, """
        SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')
    """, (CONNECTIONS_FUNCTION,)):
        preview.halt("NATIVE_CONNECTION_EXECUTE_GRANT_MISSING")
    for version, function_name in ((3, CONNECTION_RUNTIME_FUNCTION), (4, DIRECT_DATASET_FUNCTION),
                                   (5, DIRECT_CATALOG_FUNCTION)):
        if marker["version"] >= version and not preview.scalar(conn, """
            SELECT to_regprocedure(%s) IS NOT NULL
                   AND has_function_privilege('coreanalytics_app',to_regprocedure(%s),'EXECUTE')
        """, (function_name, function_name)):
            preview.halt("NATIVE_CONNECTION_RUNTIME_MISSING")
    return marker["version"]


def pipeline_drafts_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component=%s AND version=1 AND status='PREPARED')
    """, (PIPELINE_DRAFT_COMPONENT,))
    function = preview.scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (PIPELINE_DRAFT_FUNCTION,))
    if marker != function:
        preview.halt("PIPELINE_DRAFT_INSTALL_STATE_MISMATCH")
    if marker and not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",
                                     (PIPELINE_DRAFT_FUNCTION,)):
        preview.halt("PIPELINE_DRAFT_EXECUTE_GRANT_MISSING")
    return marker


def pipeline_runtime_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component=%s AND version=1 AND status='PREPARED')
    """, (PIPELINE_RUNTIME_COMPONENT,))
    function = preview.scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (PIPELINE_RUNTIME_FUNCTION,))
    output = preview.scalar(conn, "SELECT to_regclass('ca_studio.pipeline_output') IS NOT NULL")
    if marker != function or marker != output:
        preview.halt("PIPELINE_RUNTIME_INSTALL_STATE_MISMATCH")
    if marker and not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",
                                     (PIPELINE_RUNTIME_FUNCTION,)):
        preview.halt("PIPELINE_RUNTIME_EXECUTE_GRANT_MISSING")
    return marker


def pipeline_worker_authorization_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_worker_authorization' AND version=1 AND status='PREPARED')
    """)
    function = preview.scalar(conn, "SELECT to_regprocedure('ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)') IS NOT NULL")
    if marker != function:
        preview.halt("PIPELINE_WORKER_AUTHORIZATION_INSTALL_STATE_MISMATCH")
    if marker and preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)','EXECUTE')"):
        preview.halt("PIPELINE_WORKER_AUTHORIZATION_APP_GRANT_UNEXPECTED")
    return marker


def pipeline_job_read_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_job_read' AND version=1 AND status='PREPARED')
    """)
    signature = 'ca_studio.c1_native_pipeline_jobs(uuid,uuid,bigint,uuid,text)'
    function = preview.scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (signature,))
    if marker != function:
        preview.halt("PIPELINE_JOB_READ_INSTALL_STATE_MISMATCH")
    if marker and not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,)):
        preview.halt("PIPELINE_JOB_READ_EXECUTE_GRANT_MISSING")
    return marker


def pipeline_job_cancel_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_job_cancel' AND version=1 AND status='PREPARED')
    """)
    signature = 'ca_studio.c1_native_pipeline_cancel(uuid,uuid,bigint,uuid,text)'
    function = preview.scalar(conn, "SELECT to_regprocedure(%s) IS NOT NULL", (signature,))
    if marker != function:
        preview.halt("PIPELINE_JOB_CANCEL_INSTALL_STATE_MISMATCH")
    if marker and not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,)):
        preview.halt("PIPELINE_JOB_CANCEL_EXECUTE_GRANT_MISSING")
    return marker


def pipeline_direct_source_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_direct_source' AND version=1 AND status='PREPARED')
    """)
    signatures = ('ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid)',
                  'ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer)')
    worker_exists = preview.scalar(conn, "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='coreanalytics_pipeline_worker')")
    runtime = preview.scalar(conn, "SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_pipeline_direct_runtime' AND version=1 AND status='PREPARED')")
    for signature in signatures:
        present = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
        if marker != present:
            preview.halt('PIPELINE_DIRECT_SOURCE_INSTALL_STATE_MISMATCH')
        if marker and preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,)):
            preview.halt('PIPELINE_DIRECT_SOURCE_APP_GRANT_UNEXPECTED')
        if marker and worker_exists and preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_pipeline_worker',%s,'EXECUTE')", (signature,)) != runtime:
            preview.halt('PIPELINE_DIRECT_SOURCE_WORKER_GRANT_MISMATCH')
    return marker


def pipeline_direct_runtime_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_direct_runtime' AND version=1 AND status='PREPARED')
    """)
    signature = 'ca_studio.c1_pipeline_direct_sources_ready(uuid,jsonb)'
    present = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
    if marker != present:
        preview.halt('PIPELINE_DIRECT_RUNTIME_INSTALL_STATE_MISMATCH')
    if marker and preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,)):
        preview.halt('PIPELINE_DIRECT_RUNTIME_APP_GRANT_UNEXPECTED')
    if marker and not pipeline_direct_source_installed(conn):
        preview.halt('PIPELINE_DIRECT_RUNTIME_SOURCE_MISSING')
    return marker


def pipeline_pdp_installed(conn):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_pipeline_pdp' AND version=1 AND status='PREPARED')""")
    table = preview.scalar(conn, "SELECT to_regclass('ca_studio.pipeline_source_snapshot') IS NOT NULL")
    if marker != table:
        preview.halt("PIPELINE_PDP_INSTALL_STATE_MISMATCH")
    if marker:
        for role in ('coreanalytics_app', 'coreanalytics_pipeline_worker'):
            if preview.scalar(conn, "SELECT has_table_privilege(%s,'ca_studio.pipeline_source_snapshot','SELECT,INSERT,UPDATE,DELETE')", (role,)):
                preview.halt("PIPELINE_PDP_TABLE_GRANT_UNEXPECTED")
            for function in ('c1_pipeline_input_context(uuid,uuid)', 'c1_pipeline_bound_inputs_current(uuid,bigint)'):
                if preview.scalar(conn, "SELECT has_function_privilege(%s,%s,'EXECUTE')",
                                  (role, f'ca_studio.{function}')):
                    preview.halt("PIPELINE_PDP_INTERNAL_GRANT_UNEXPECTED")
    return marker


def schedule_draft_installed(conn):
    marker = preview.scalar(conn, """
        SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_schedule_drafts' AND version=1 AND status='PREPARED')
    """)
    signature='ca_studio.c1_native_schedule_draft(uuid,uuid,bigint,uuid,text,text)'
    present=preview.scalar(conn,'SELECT to_regprocedure(%s) IS NOT NULL',(signature,))
    if marker != present:
        preview.halt('SCHEDULE_DRAFT_INSTALL_STATE_MISMATCH')
    if marker and not preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",(signature,)):
        preview.halt('SCHEDULE_DRAFT_EXECUTE_GRANT_MISSING')
    return marker


def schedule_runtime_installed(conn):
    marker=preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_schedule_runtime' AND version=1 AND status='PREPARED')")
    required=('ca_studio.c1_native_schedule_next_fire(jsonb,timestamptz)',
              'ca_studio.c1_native_schedule_target_authorized(uuid,uuid,integer)',
              'ca_studio.c1_native_schedule_toggle(uuid,uuid,boolean,bigint,uuid,text)',
              'ca_studio.c1_native_schedule_tick()',
              'ca_studio.c1_native_schedule_history(uuid,bigint,uuid,text)')
    for signature in required:
        present=preview.scalar(conn,'SELECT to_regprocedure(%s) IS NOT NULL',(signature,))
        if marker != present:preview.halt('SCHEDULE_RUNTIME_INSTALL_STATE_MISMATCH')
        if marker:
            app=preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",(signature,))
            expected=('schedule_toggle(' in signature or 'schedule_history(' in signature)
            if app != expected:preview.halt('SCHEDULE_RUNTIME_APP_GRANT_MISMATCH')
    table=preview.scalar(conn,"SELECT to_regclass('ca_studio.schedule_dispatch') IS NOT NULL")
    if marker != table:preview.halt('SCHEDULE_RUNTIME_INSTALL_STATE_MISMATCH')
    if marker and not preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.c1_native_schedule_tick()','EXECUTE')"):
        preview.halt('SCHEDULE_RUNTIME_WORKER_GRANT_MISSING')
    return marker


def schedule_guard_installed(conn):
    marker=preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_schedule_next_guard' AND version=1 AND status='PREPARED')")
    if marker:
        valid=preview.scalar(conn,"""SELECT coalesce((SELECT position('v_monthday IS NULL' in p.prosrc)>0 AND position('v_frequency IS NULL' in p.prosrc)>0
                   FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('ca_studio.c1_native_schedule_next_fire(jsonb,timestamp with time zone)')),false)""")
        if not valid:preview.halt('SCHEDULE_NEXT_GUARD_INSTALL_STATE_MISMATCH')
    return marker


def chart_draft_installed(conn):
    marker=preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_chart_drafts' AND version=1 AND status='PREPARED')")
    for signature in ('ca_studio.c1_native_chart_source_visible(uuid,jsonb,bigint,uuid)',
                      'ca_studio.c1_native_chart_draft(uuid,uuid,bigint,uuid,text,text)'):
        present=preview.scalar(conn,'SELECT to_regprocedure(%s) IS NOT NULL',(signature,))
        if marker != present:
            preview.halt('CHART_DRAFT_INSTALL_STATE_MISMATCH')
        if marker:
            granted=preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",(signature,))
            if granted != ('chart_draft(' in signature):
                preview.halt('CHART_DRAFT_GRANT_MISMATCH')
    return marker


def typesense_chart_installed(conn):
    marker=preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_typesense_chart' AND version=1 AND status='PREPARED')")
    if marker:
        valid=preview.scalar(conn,"""SELECT coalesce((SELECT position('b.source_kind=''COLLECTION''' in p.prosrc)>0
                       AND position('m.connector_type=''typesense''' in p.prosrc)>0
                       FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('ca_studio.c1_native_chart_source_visible(uuid,jsonb,bigint,uuid)')),false)""")
        if not valid:preview.halt('TYPESENSE_CHART_INSTALL_STATE_MISMATCH')
    return marker


def dashboard_draft_installed(conn):
    marker=preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control WHERE component='c1_studio_dashboard_drafts' AND version=1 AND status='PREPARED')")
    for signature in ('ca_studio.c1_native_dashboard_charts_visible(uuid,jsonb,bigint,uuid)',
                      'ca_studio.c1_native_dashboard_draft(uuid,uuid,bigint,uuid,text,text)'):
        present=preview.scalar(conn,'SELECT to_regprocedure(%s) IS NOT NULL',(signature,))
        if marker != present:preview.halt('DASHBOARD_DRAFT_INSTALL_STATE_MISMATCH')
        if marker:
            granted=preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",(signature,))
            if granted != ('dashboard_draft(' in signature):preview.halt('DASHBOARD_DRAFT_GRANT_MISMATCH')
    return marker


def dashboard_publication_installed(conn):
    signature = 'ca_studio.c1_native_dashboard_publication(uuid,uuid,bigint,uuid,text,text)'
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_dashboard_publication' AND version=1 AND status='PREPARED')""")
    exists = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
    table = preview.scalar(conn, "SELECT to_regclass('ca_studio.dashboard_publication') IS NOT NULL")
    if marker != exists or marker != table:
        preview.halt('DASHBOARD_PUBLICATION_INSTALL_STATE_MISMATCH')
    if marker and (not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,))
                   or preview.scalar(conn, """SELECT has_table_privilege(
                       'coreanalytics_app','ca_studio.dashboard_publication','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')""")):
        preview.halt('DASHBOARD_PUBLICATION_GRANT_MISMATCH')
    return marker


def snapshot_installed(conn, kind):
    signature = {
        'schedule': 'ca_studio.c1_native_schedule_snapshot_read(uuid,bigint,uuid,text)',
        'pipeline': 'ca_studio.c1_native_pipeline_snapshot_read(uuid,uuid,bigint,uuid,text)',
        'dataset': 'ca_studio.c1_native_dataset_snapshot_read(uuid,bigint,uuid,text)',
    }[kind]
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component=%s AND version=1 AND status='PREPARED')""", (f'c1_studio_{kind}_snapshot',))
    exists = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
    if marker != exists or (marker and not preview.scalar(
            conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,))):
        preview.halt(f'{kind.upper()}_SNAPSHOT_INSTALL_STATE_MISMATCH')
    return marker


def dataset_management_installed(conn):
    signature = 'ca_studio.c1_native_dataset_management(uuid,uuid,bigint,uuid,text,text)'
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_dataset_management' AND version=1 AND status='PREPARED')""")
    procedure = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
    table = preview.scalar(conn, "SELECT to_regclass('ca_studio.native_dataset_archive') IS NOT NULL")
    if marker != procedure or marker != table:
        preview.halt('DATASET_MANAGEMENT_INSTALL_STATE_MISMATCH')
    if marker and not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,)):
        preview.halt('DATASET_MANAGEMENT_EXECUTE_GRANT_MISSING')
    if marker and preview.scalar(conn, """SELECT has_table_privilege('coreanalytics_app',
        'ca_studio.native_dataset_archive','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"""):
        preview.halt('DATASET_MANAGEMENT_TABLE_GRANT_UNEXPECTED')
    return marker


def dataset_gateway_installed(conn, component, signature):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component=%s AND version=1 AND status='PREPARED')""", (component,))
    exists = preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
    if marker != exists or (marker and not preview.scalar(
            conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (signature,))):
        preview.halt(f'{component.upper()}_INSTALL_STATE_MISMATCH')
    return marker


DATASET_GATEWAYS = {
    'c1_studio_dataset_pdp': ('077_c1_native_dataset_pdp.sql',
        'ca_studio.c1_native_dataset_pdp(uuid,uuid,bigint,uuid,text,text)'),
    'c1_studio_source_sharing': ('078_c1_native_dataset_connection_sharing.sql',
        'ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'),
    'c1_studio_stored_job_history': ('092_c1_native_stored_job_history.sql',
        'ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text)'),
}


def beam_checkpoint_installed(conn):
    marker = preview.scalar(conn,"""SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_beam_verified_metadata' AND version=1 AND status='PREPARED')""")
    table = preview.scalar(conn,"SELECT to_regclass('ca_studio.beam_verified_object') IS NOT NULL")
    if marker != table:
        preview.halt('BEAM_METADATA_CHECKPOINT_INSTALL_STATE_MISMATCH')
    if marker and preview.scalar(conn,"""SELECT has_table_privilege('coreanalytics_pipeline_worker',
        'ca_studio.beam_verified_object','SELECT,INSERT,UPDATE,DELETE')"""):
        preview.halt('BEAM_METADATA_CHECKPOINT_WORKER_GRANT_UNEXPECTED')
    return marker


def beam_history_installed(conn):
    marker = preview.scalar(conn,"""SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_beam_job_history' AND version=1 AND status='PREPARED')""")
    table = preview.scalar(conn,"SELECT to_regclass('ca_studio.beam_pipeline_job_history') IS NOT NULL")
    if marker != table:
        preview.halt('BEAM_JOB_HISTORY_INSTALL_STATE_MISMATCH')
    if marker and preview.scalar(conn,"""SELECT has_table_privilege('coreanalytics_pipeline_worker',
        'ca_studio.beam_pipeline_job_history','SELECT,INSERT,UPDATE,DELETE')"""):
        preview.halt('BEAM_JOB_HISTORY_WORKER_GRANT_UNEXPECTED')
    return marker


def stored_ingest_installed(conn):
    component = 'c1_studio_stored_ingest'
    signature = 'ca_studio.c1_native_stored_dataset(uuid,uuid,bigint,uuid,text,text)'
    marker = dataset_gateway_installed(conn, component, signature)
    if marker:
        for name in ('c1_pipeline_claim', 'c1_pipeline_claim_recovery'):
            claim = f'ca_studio.{name}(uuid,integer,boolean)'
            if not preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_pipeline_worker',%s,'EXECUTE')", (claim,)):
                preview.halt('STORED_INGEST_WORKER_GRANT_MISSING')
            if preview.scalar(conn, "SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')", (claim,)):
                preview.halt('STORED_INGEST_APP_CLAIM_GRANT_UNEXPECTED')
    return marker


def stored_chart_installed(conn):
    return preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_stored_chart' AND version=1 AND status='PREPARED')""")


def stored_schedule_installed(conn):
    return preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_stored_schedule' AND version=1 AND status='PREPARED')""")


def import_candidates_installed(conn):
    state = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_import_candidates' AND version=1 AND status='PREPARED')""")
    if state != preview.scalar(conn, """SELECT to_regclass('ca_studio.beam_native_candidate') IS NOT NULL
        AND to_regclass('ca_studio.beam_native_candidate_source') IS NOT NULL
        AND to_regprocedure('ca_studio.c1_stage_beam_native_candidates()') IS NOT NULL"""):
        preview.halt('IMPORT_CANDIDATE_SCHEMA_STATE_MISMATCH')
    if state and preview.scalar(conn, """SELECT EXISTS (
        SELECT 1 FROM unnest(ARRAY['coreanalytics_app','coreanalytics_pipeline_worker']) role_name
        WHERE has_table_privilege(role_name,'ca_studio.beam_native_candidate','SELECT,INSERT,UPDATE,DELETE')
           OR has_table_privilege(role_name,'ca_studio.beam_native_candidate_source','SELECT')
           OR has_function_privilege(role_name,'ca_studio.c1_stage_beam_native_candidates()','EXECUTE'))"""):
        preview.halt('IMPORT_CANDIDATE_PRIVILEGE_UNEXPECTED')
    return state


def bounded_query_installed(conn):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_bounded_saved_query' AND version=1 AND status='PREPARED')""")
    compiled = preview.scalar(conn, """
        SELECT coalesce(pg_get_functiondef(to_regprocedure('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'))
                LIKE '%stored-bounded-query-v1%',false)
    """)
    if marker != compiled:
        preview.halt('BOUNDED_QUERY_INSTALL_STATE_MISMATCH')
    return marker


def cutover_preflight_installed(conn):
    state = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_cutover_preflight' AND version=1 AND status='PREPARED')""")
    relations = ('ca_studio.beam_native_cutover_candidate', 'ca_studio.beam_native_schedule_candidate')
    installed = [preview.scalar(conn, 'SELECT to_regclass(%s) IS NOT NULL', (relation,))
                 for relation in relations]
    if any(present != state for present in installed):
        preview.halt('CUTOVER_PREFLIGHT_INSTALL_STATE_MISMATCH')
    if state and preview.scalar(conn, """SELECT EXISTS (
        SELECT 1 FROM unnest(%s::text[]) relation
        CROSS JOIN unnest(ARRAY['coreanalytics_app','coreanalytics_pipeline_worker']) role_name
        WHERE has_table_privilege(role_name,relation,'SELECT,INSERT,UPDATE,DELETE'))""", (list(relations),)):
        preview.halt('CUTOVER_PREFLIGHT_PRIVILEGE_UNEXPECTED')
    return state


def imported_stored_version(conn):
    version = preview.scalar(conn, """SELECT coalesce((SELECT version FROM ca_studio.migration_control
        WHERE component='c1_studio_imported_stored_snapshot' AND status='PREPARED'),0)""")
    relation = preview.scalar(conn, "SELECT to_regclass('ca_studio.beam_stored_snapshot_source') IS NOT NULL")
    gateway = preview.scalar(conn, """SELECT coalesce(
        pg_get_functiondef(to_regprocedure('ca_studio.c1_native_stored_snapshot(uuid)'))
        LIKE '%ca_studio.beam_stored_snapshot_source%',false)""")
    if version not in (0,1,2) or bool(version) != relation or bool(version) != gateway:
        preview.halt('IMPORTED_STORED_SNAPSHOT_INSTALL_STATE_MISMATCH')
    if version and preview.scalar(conn, """SELECT EXISTS (
        SELECT 1 FROM unnest(ARRAY['coreanalytics_app','coreanalytics_pipeline_worker']) role_name
        WHERE has_table_privilege(role_name,'ca_studio.beam_stored_snapshot_source','SELECT,INSERT,UPDATE,DELETE')
            OR has_function_privilege(role_name,'ca_studio.c1_native_stored_snapshot(uuid)','EXECUTE'))"""):
        preview.halt('IMPORTED_STORED_SNAPSHOT_PRIVILEGE_UNEXPECTED')
    return version


def imported_parquet_installed(conn):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_imported_parquet_handoff' AND version=1 AND status='PREPARED')""")
    view_names = ('ca_studio.beam_parquet_handoff_source','ca_studio.beam_chart_native_candidate')
    worker_output = 'ca_studio.c1_native_pipeline_worker_outputs(uuid,uuid,bigint,uuid,text)'
    gateway = 'ca_studio.c1_native_pipeline_outputs(uuid,uuid,bigint,uuid,text)'
    present = [preview.scalar(conn,'SELECT to_regclass(%s) IS NOT NULL',(view,)) for view in view_names]
    present.append(preview.scalar(conn,'SELECT to_regprocedure(%s) IS NOT NULL',(worker_output,)))
    if any(installed != marker for installed in present):
        preview.halt('IMPORTED_PARQUET_HANDOFF_INSTALL_STATE_MISMATCH')
    if marker and (not preview.scalar(conn,"SELECT has_function_privilege('coreanalytics_app',%s,'EXECUTE')",(gateway,))
            or preview.scalar(conn, """SELECT EXISTS (
                SELECT 1 FROM unnest(%s::text[]) relation
                CROSS JOIN unnest(ARRAY['coreanalytics_app','coreanalytics_pipeline_worker']) role_name
                WHERE has_table_privilege(role_name,relation,'SELECT,INSERT,UPDATE,DELETE')
                    OR has_function_privilege(role_name,%s,'EXECUTE'))""",(list(view_names),worker_output))):
        preview.halt('IMPORTED_PARQUET_HANDOFF_PRIVILEGE_UNEXPECTED')
    return marker


def schedule_handoff_guard_installed(conn):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_schedule_handoff_guard' AND version=1 AND status='PREPARED')""")
    enabled = preview.scalar(conn, """SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid=to_regclass('ca_studio.scheduler_state') AND tgname='c1_require_beam_schedule_handoff'
            AND tgenabled='O' AND tgfoid=to_regprocedure('ca_studio.c1_require_beam_schedule_handoff()'))""")
    function = preview.scalar(conn,"SELECT to_regprocedure('ca_studio.c1_require_beam_schedule_handoff()') IS NOT NULL")
    if marker != enabled or marker != function:
        preview.halt('SCHEDULE_HANDOFF_GUARD_INSTALL_STATE_MISMATCH')
    return marker


def catalog_handoff_installed(conn):
    marker = preview.scalar(conn, """SELECT EXISTS (SELECT 1 FROM ca_studio.migration_control
        WHERE component='c1_studio_catalog_provider_handoff' AND version=1 AND status='PREPARED')""")
    table = preview.scalar(conn, "SELECT to_regclass('ca_studio.catalog_provider_handoff') IS NOT NULL")
    functions = ('ca_studio.c1_catalog_handoff_digest()', 'ca_studio.c1_lock_catalog_handoff()',
                 'ca_studio.c1_apply_catalog_handoff(jsonb)', 'ca_studio.c1_cutback_catalog_handoff()')
    if marker != table or any(marker != preview.scalar(conn, 'SELECT to_regprocedure(%s) IS NOT NULL', (signature,))
                              for signature in functions):
        preview.halt('CATALOG_HANDOFF_INSTALL_STATE_MISMATCH')
    if marker:
        for role in ('coreanalytics_app','coreanalytics_pipeline_worker'):
            if (preview.scalar(conn, """SELECT has_table_privilege(%s,'ca_studio.catalog_provider_handoff',
                    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')""", (role,))
                    or any(preview.scalar(conn, "SELECT has_function_privilege(%s,%s,'EXECUTE')", (role, signature))
                           for signature in functions)):
                preview.halt('CATALOG_HANDOFF_PRIVILEGE_UNEXPECTED')
    return marker


def catalog_cutover_blockers(conn, *, publication_verified):
    if not cutover_preflight_installed(conn):
        return {'PREFLIGHT_REQUIRES_APPLY': 1}
    if not imported_parquet_installed(conn):
        return {'PARQUET_HANDOFF_GATEWAY_REQUIRES_APPLY': 1}
    blockers = {row['reason']:row['count'] for row in conn.execute("""
        WITH imported_connections AS (
            SELECT metadata.connection_id,metadata.credential_state,metadata.is_active,
                   vault.key_version=2 AS vault_ready
            FROM ca_studio.connection_metadata metadata
            JOIN ca_studio.object_catalog catalog
                ON catalog.object_type='CONNECTION' AND catalog.object_id=metadata.connection_id
            LEFT JOIN ca_studio.connection_vault vault USING (connection_id)
            WHERE catalog.object_status='REKEY_REQUIRED' OR EXISTS (
                SELECT 1 FROM ca_studio.beam_verified_object checkpoint
                WHERE checkpoint.object_type='CONNECTION' AND checkpoint.object_id=metadata.connection_id)
        ), shadow AS (
            SELECT object_type,object_id,current_version FROM ca_studio.object_catalog
            WHERE object_status='SHADOW_CATALOG_ONLY' AND object_type IN ('DATASET','PIPELINE','SCHEDULE','CHART')
        ), reasons AS (
            SELECT CASE
                WHEN credential_state='REKEY_REQUIRED' OR vault_ready IS NOT TRUE THEN 'CONNECTION_REKEY_REQUIRED'
                WHEN credential_state<>'READY' THEN 'CONNECTION_TEST_REQUIRED'
                WHEN NOT is_active THEN 'CONNECTION_ACTIVATION_REQUIRED'
            END AS reason FROM imported_connections
            UNION ALL
            SELECT 'DATASET_SOURCE_CONNECTION_NOT_READY' FROM shadow
            LEFT JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=shadow.object_id
                AND binding.source_document_version=shadow.current_version
            LEFT JOIN ca_studio.connection_metadata metadata USING (connection_id)
            LEFT JOIN ca_studio.connection_vault vault USING (connection_id)
            WHERE shadow.object_type='DATASET'
                AND (metadata.is_active IS NOT TRUE OR metadata.credential_state IS DISTINCT FROM 'READY'
                     OR vault.key_version IS DISTINCT FROM 2)
            UNION ALL
            SELECT shadow.object_type||'_CANDIDATE_MISSING_OR_CHANGED' FROM shadow
            LEFT JOIN ca_studio.beam_native_cutover_candidate candidate USING (object_type,object_id)
            WHERE shadow.object_type IN ('DATASET','PIPELINE') AND candidate.object_id IS NULL
            UNION ALL
            SELECT 'SAVED_QUERY_NATIVE_PUBLISH_VERIFICATION_REQUIRED' FROM shadow
            JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=shadow.object_id
            WHERE shadow.object_type='DATASET' AND binding.source_kind='QUERY' AND NOT %s
            UNION ALL
            SELECT 'SCHEDULE_DEFINITION_OR_TARGET_NOT_READY' FROM shadow
            LEFT JOIN ca_studio.beam_native_schedule_candidate candidate USING (object_id)
            WHERE shadow.object_type='SCHEDULE' AND candidate.object_id IS NULL
            UNION ALL
            SELECT 'BEAM_SCHEDULE_ENABLED_AT_CHECKPOINT' FROM shadow
            JOIN ca_studio.beam_verified_object checkpoint USING (object_type,object_id)
            WHERE shadow.object_type='SCHEDULE' AND checkpoint.source_payload->'source_enabled'='true'::jsonb
            UNION ALL
            SELECT 'CHART_CANDIDATE_MISSING_OR_CHANGED' FROM shadow
            LEFT JOIN ca_studio.beam_chart_native_candidate candidate USING (object_id)
            WHERE shadow.object_type='CHART' AND candidate.object_id IS NULL
            UNION ALL
            SELECT 'LOCAL_JOBS_PENDING' FROM shadow
            JOIN ca_studio.job_run job USING (object_type,object_id)
            WHERE job.run_status IN ('QUEUED','RUNNING')
        )
        SELECT reason,count(*) AS count FROM reasons WHERE reason IS NOT NULL
        GROUP BY reason ORDER BY reason
    """,(publication_verified,))}
    if not catalog_handoff_installed(conn):
        blockers['CATALOG_HANDOFF_REQUIRES_APPLY'] = 1
    if not schedule_handoff_guard_installed(conn):
        blockers['SCHEDULE_HANDOFF_GUARD_REQUIRES_APPLY'] = 1
    if imported_stored_version(conn) != 2:
        blockers['STORED_SNAPSHOT_GATEWAY_REQUIRES_APPLY'] = 1
    return blockers


def report_cutover_readiness(conn, *, publication_verified=False):
    print('CUTOVER_PREFLIGHT source=LOCAL_CHECKPOINT', flush=True)
    blockers = catalog_cutover_blockers(conn,publication_verified=publication_verified)
    for reason, count in sorted(blockers.items()):
        print(f'BLOCKED CUTOVER_{reason} objects={count}',flush=True)
    if imported_stored_version(conn) == 2:
        counts = {row['status']:row['total'] for row in conn.execute("""
            SELECT CASE WHEN prepared.dataset_id IS NOT NULL THEN 'PREPARED'
                        WHEN proof.source_payload#>>'{stored_snapshot,status}'='PARQUET_MANIFEST_VERIFIED'
                             THEN 'SOURCE_BINDING_CHANGED'
                        ELSE coalesce(proof.source_payload#>>'{stored_snapshot,status}','CHECKPOINT_REQUIRED') END AS status,
                   count(*) AS total
            FROM ca_studio.object_catalog dataset
            JOIN ca_studio.dataset_source_binding binding ON binding.dataset_id=dataset.object_id
            LEFT JOIN ca_studio.beam_verified_object proof
                ON (proof.object_type,proof.object_id)=(dataset.object_type,dataset.object_id)
            LEFT JOIN ca_studio.beam_stored_snapshot_source prepared ON prepared.dataset_id=dataset.object_id
            WHERE dataset.object_type='DATASET' AND dataset.object_status='SHADOW_CATALOG_ONLY'
              AND binding.access_mode='STORED'
            GROUP BY 1 ORDER BY 1
        """)}
        print(f'LOCAL_IMPORTED_STORED_SNAPSHOT_HANDOFF {counts}', flush=True)
    if imported_parquet_installed(conn):
        outputs = preview.scalar(conn,'SELECT count(*) FROM ca_studio.beam_parquet_handoff_source')
        charts = preview.scalar(conn,'SELECT count(*) FROM ca_studio.beam_chart_native_candidate')
        print(f'LOCAL_IMPORTED_CHART_HANDOFF prepared_charts={charts} verified_historical_outputs={outputs}',flush=True)
    return blockers


def unstaged_bounded_queries(conn):
    sys.path.insert(0, str(preview.BACKEND))
    try:
        from app.services.studio_bounded_source_query import parse_bounded_query
    finally:
        sys.path.pop(0)
    plans = []
    for row in conn.execute("""
        SELECT q.dataset_id,q.dialect,q.query_text,v.catalog_version
        FROM ca_studio.dataset_query_definition q
        JOIN ca_studio.dataset_source_binding b USING (dataset_id)
        JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=q.dataset_id
        JOIN ca_studio.beam_verified_object v ON v.object_type='DATASET' AND v.object_id=q.dataset_id
            AND v.catalog_version=c.current_version
        WHERE b.access_mode='STORED' AND b.source_kind='QUERY' AND b.source_document_version=c.current_version
            AND c.object_status='SHADOW_CATALOG_ONLY' AND q.imported_at <= v.verified_at
            AND v.source_payload->'query_definition_verified'='true'::jsonb
            AND v.source_payload#>'{pdp,active}'='false'::jsonb
            AND v.source_payload ? 'access' AND NOT v.source_payload ? 'query_text_digest'
        ORDER BY q.dataset_id
    """):
        try:
            plan = parse_bounded_query(row['query_text'],row['dialect'])
        except ValueError:
            continue
        proof = {'bounded_query':plan,'query_text_digest':hashlib.sha256(row['query_text'].encode()).hexdigest(),
                 'bounded_query_evidence':'VERIFIED_IMPORT_CHECKPOINT'}
        plans.append((Jsonb(proof),row['dataset_id'],row['catalog_version']))
    return plans


def import_candidates_current(conn):
    return preview.scalar(conn, """SELECT NOT EXISTS (
        SELECT 1 FROM ca_studio.beam_native_candidate_source source
        LEFT JOIN ca_studio.beam_native_candidate saved USING (object_type,object_id)
        WHERE (source.source_version,source.fingerprint,source.target_status,source.access_reverified,source.revisions)
            IS DISTINCT FROM (saved.source_version,saved.fingerprint,saved.target_status,saved.access_reverified,saved.revisions)
    )""")


def verify_candidate_source_digests(conn):
    for row in conn.execute("""
        SELECT c.object_type,doc.document->'definition' AS definition,
            CASE WHEN c.object_type='DATASET' THEN checkpoint.source_payload->>'source_digest'
                 ELSE checkpoint.source_payload->>'document_digest' END AS verified_digest
        FROM ca_studio.beam_native_candidate_source source
        JOIN ca_studio.object_catalog c USING (object_type,object_id)
        JOIN ca_studio.beam_verified_object checkpoint ON (checkpoint.object_type,checkpoint.object_id)
            =(source.object_type,source.object_id)
        JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
            =(source.object_type,source.object_id,source.source_version)
    """):
        canonical = json.dumps(row['definition'],sort_keys=True,separators=(',',':'),allow_nan=False).encode()
        if hashlib.sha256(canonical).hexdigest() != row['verified_digest']:
            preview.halt(f"IMPORTED_{row['object_type']}_CHECKPOINT_DOCUMENT_DRIFT")


def report_import_candidates(conn):
    counts = {row['target_status']:row['objects'] for row in conn.execute("""
        SELECT saved.target_status,count(*) AS objects
        FROM ca_studio.beam_native_candidate saved JOIN ca_studio.beam_native_candidate_source source
            USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
        GROUP BY saved.target_status ORDER BY saved.target_status
    """)}
    source_blocked = preview.scalar(conn, """SELECT count(*) FROM ca_studio.beam_native_candidate saved
        JOIN ca_studio.beam_native_candidate_source source USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
        JOIN ca_studio.dataset_source_binding b ON b.dataset_id=saved.object_id AND saved.object_type='DATASET'
        JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
        WHERE NOT m.is_active OR m.credential_state<>'READY'
            OR NOT EXISTS (SELECT 1 FROM ca_studio.connection_vault v WHERE v.connection_id=m.connection_id AND v.key_version=2)""")
    pinned = preview.scalar(conn, """SELECT count(*) FROM ca_studio.beam_native_candidate saved
        JOIN ca_studio.beam_native_candidate_source source USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
        CROSS JOIN LATERAL jsonb_object_keys(saved.revisions) version
        WHERE saved.object_type='PIPELINE' AND version::integer<saved.source_version""")
    pending_access = preview.scalar(conn, """SELECT count(*) FROM ca_studio.beam_native_candidate saved
        JOIN ca_studio.beam_native_candidate_source source USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
        WHERE NOT saved.access_reverified""")
    print(f'LOCAL_IMPORTED_RUNTIME_CANDIDATES {counts} historical_pipeline_versions={pinned} '
          f'dataset_sources_inactive={source_blocked} access_reverification_pending={pending_access}', flush=True)
    if bounded_query_installed(conn):
        compiled = {row['dialect']:row['objects'] for row in conn.execute("""
            SELECT q.dialect,count(*) AS objects FROM ca_studio.dataset_query_definition q
            JOIN ca_studio.beam_native_candidate saved ON saved.object_type='DATASET' AND saved.object_id=q.dataset_id
            JOIN ca_studio.beam_native_candidate_source source
                USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
            WHERE saved.revisions#>ARRAY[(saved.source_version+1)::text,'bounded_query'] IS NOT NULL
            GROUP BY q.dialect ORDER BY q.dialect
        """)}
        print(f'LOCAL_VERIFIED_BOUNDED_QUERY_PLANS {compiled}',flush=True)
        evidence = {row['evidence']:row['objects'] for row in conn.execute("""
            SELECT v.source_payload->>'bounded_query_evidence' AS evidence,count(*) AS objects
            FROM ca_studio.beam_verified_object v JOIN ca_studio.beam_native_candidate_source s
                ON (s.object_type,s.object_id,s.source_version)=(v.object_type,v.object_id,v.catalog_version)
            WHERE v.object_type='DATASET' AND v.source_payload ? 'bounded_query_evidence'
            GROUP BY 1 ORDER BY 1
        """)}
        print(f'LOCAL_BOUNDED_QUERY_EVIDENCE {evidence}',flush=True)


def report_cutover_blockers(conn):
    counts = {row['object_type']:row['total'] for row in conn.execute("""
        SELECT object_type,count(*) AS total FROM ca_studio.object_catalog
        WHERE object_status='SHADOW_CATALOG_ONLY' AND object_type IN ('DATASET','PIPELINE','SCHEDULE','CHART')
        GROUP BY object_type ORDER BY object_type
    """)}
    sources = preview.scalar(conn,"""SELECT count(*) FROM ca_studio.connection_metadata
        WHERE NOT is_active OR credential_state<>'READY'""")
    print(f'LOCAL_PENDING_CONNECTION_ACTIVATION {sources}',flush=True)
    print(f'BEAM_PROVIDER_OBJECTS {counts}',flush=True)
    if beam_checkpoint_installed(conn):
        verified = {row['object_type']:row['total'] for row in conn.execute("""
            SELECT v.object_type,count(*) AS total FROM ca_studio.beam_verified_object v
            JOIN ca_studio.object_catalog c USING(object_type,object_id)
            WHERE v.catalog_version=c.current_version GROUP BY v.object_type ORDER BY v.object_type
        """)}
        schedules = preview.scalar(conn,"""SELECT count(*) FROM ca_studio.scheduler_state s
            JOIN ca_studio.object_catalog c ON c.object_type='SCHEDULE' AND c.object_id=s.schedule_id
            WHERE c.object_status='SHADOW_CATALOG_ONLY' AND NOT s.enabled AND s.next_fire_at IS NULL""")
        print(f'LOCAL_VERIFIED_BEAM_METADATA {verified} inactive_schedules={schedules}',flush=True)
        artifacts = {row['status']:row['total'] for row in conn.execute("""
            SELECT v.source_payload#>>'{parquet,status}' AS status,count(*) AS total
            FROM ca_studio.beam_verified_object v
            JOIN ca_studio.object_catalog c USING (object_type,object_id)
            WHERE v.object_type='CHART' AND v.catalog_version=c.current_version
                AND v.source_payload ? 'parquet'
            GROUP BY 1 ORDER BY 1
        """)}
        if artifacts:
            print(f'LOCAL_IMPORTED_CHART_PARQUET_CHECKPOINT {artifacts}',flush=True)
    if beam_history_installed(conn):
        print('LOCAL_VERIFIED_BEAM_TERMINAL_JOBS',
              preview.scalar(conn,'SELECT count(*) FROM ca_studio.beam_pipeline_job_history'),flush=True)
    if import_candidates_installed(conn):
        report_import_candidates(conn)
    if dataset_bindings(conn) is not None:
        stored = {row['source_kind']:row['total'] for row in conn.execute("""
            SELECT b.source_kind,count(*) AS total FROM ca_studio.dataset_source_binding b
            JOIN ca_studio.object_catalog c ON c.object_type='DATASET' AND c.object_id=b.dataset_id
            WHERE b.access_mode='STORED' AND c.object_status='SHADOW_CATALOG_ONLY'
            GROUP BY b.source_kind ORDER BY b.source_kind
        """)}
        if stored:
            print(f'BLOCKED IMPORTED_STORED_DATASETS_REQUIRE_CUTOVER {stored}',flush=True)


def stage_database(password, apply, beam_plan=None, stored_plan=None):
    import c1_studio_beam_reconciliation as beam
    with preview.connect("postgres", password) as conn:
        installed = preflight(conn)
        native_connections = connections_version(conn)
        pipeline_drafts = pipeline_drafts_installed(conn)
        pipeline_runtime = pipeline_runtime_installed(conn)
        pipeline_worker_authorization = pipeline_worker_authorization_installed(conn)
        pipeline_job_read = pipeline_job_read_installed(conn)
        pipeline_job_cancel = pipeline_job_cancel_installed(conn)
        pipeline_direct_source = pipeline_direct_source_installed(conn)
        pipeline_direct_runtime = pipeline_direct_runtime_installed(conn)
        pipeline_pdp = pipeline_pdp_installed(conn)
        schedule_drafts = schedule_draft_installed(conn)
        schedule_runtime = schedule_runtime_installed(conn)
        schedule_guard = schedule_guard_installed(conn)
        chart_drafts = chart_draft_installed(conn)
        typesense_chart = typesense_chart_installed(conn)
        dashboard_drafts = dashboard_draft_installed(conn)
        dashboard_publication = dashboard_publication_installed(conn)
        schedule_snapshot = snapshot_installed(conn, 'schedule')
        pipeline_snapshot = snapshot_installed(conn, 'pipeline')
        dataset_snapshot = snapshot_installed(conn, 'dataset')
        dataset_management = dataset_management_installed(conn)
        dataset_gateways = [dataset_gateway_installed(conn, component, signature)
                            for component, (_, signature) in DATASET_GATEWAYS.items()]
        beam_checkpoint = beam_checkpoint_installed(conn)
        beam_history = beam_history_installed(conn)
        stored_ingest = stored_ingest_installed(conn)
        stored_chart = stored_chart_installed(conn)
        stored_schedule = stored_schedule_installed(conn)
        import_candidates = import_candidates_installed(conn)
        candidates_current = import_candidates and import_candidates_current(conn)
        imported_chart = dataset_gateway_installed(conn, IMPORTED_CHART_COMPONENT, IMPORTED_CHART_FUNCTION)
        bounded_query = bounded_query_installed(conn)
        cutover_preflight = cutover_preflight_installed(conn)
        imported_stored = imported_stored_version(conn) == 2
        imported_parquet = imported_parquet_installed(conn)
        schedule_handoff_guard = schedule_handoff_guard_installed(conn)
        catalog_handoff = catalog_handoff_installed(conn)
        if beam_plan is not None and beam.source_context(conn) != beam_plan[0]:
            preview.halt('LOCAL_CATALOG_CHANGED_DURING_BEAM_VERIFICATION')
        beam_unchanged = beam_plan is None or (beam_checkpoint and beam_history and beam.checkpoints_current(conn,beam_plan[1]))
        stored_unchanged = stored_plan is None or (beam_checkpoint and not beam.pending_stored_snapshots(conn,stored_plan))
        mismatches = version_mismatches(conn)
        bindings = dataset_bindings(conn)
        queries = query_definitions(conn) if bindings is not None else None
        pending_query_plans = apply and beam_checkpoint and queries is not None and bool(unstaged_bounded_queries(conn))
        pending_bindings = query_binding_rows(conn, staged=bindings is not None) if apply and queries is None else None
        extracted = (extract_queries(conn, pending_bindings) if pending_bindings else []) if pending_bindings is not None else None
    if mismatches:
        print(f"PENDING VERSION_POINTER_RECONCILIATION objects={mismatches}", flush=True)
    print(f"DATASET_SOURCE_BINDINGS {bindings if bindings is not None else 'PENDING'}", flush=True)
    print(f"DATASET_QUERY_DEFINITIONS {queries if queries is not None else 'PENDING'}", flush=True)
    print(f"NATIVE_CONNECTIONS_GATEWAY version={native_connections}", flush=True)
    prepared = all((
        installed, not mismatches, bindings is not None, queries is not None, native_connections == 5,
        pipeline_drafts, pipeline_runtime, pipeline_worker_authorization, pipeline_job_read, pipeline_job_cancel,
        pipeline_direct_source, pipeline_direct_runtime, pipeline_pdp, schedule_drafts, schedule_runtime, schedule_guard,
        chart_drafts, typesense_chart, dashboard_drafts, dashboard_publication,
        schedule_snapshot, pipeline_snapshot, dataset_snapshot, dataset_management, *dataset_gateways,
        beam_checkpoint, beam_history, stored_ingest, stored_chart, stored_schedule, beam_unchanged, candidates_current,
        imported_chart, bounded_query, cutover_preflight, imported_stored, imported_parquet, schedule_handoff_guard,
        stored_unchanged, catalog_handoff,
        not pending_query_plans,
    ))
    if not apply or prepared:
        if apply and beam_plan is not None:
            print('PASS BEAM_METADATA_CHECKPOINT_ALREADY_CURRENT',flush=True)
        if apply and stored_plan is not None:
            print('PASS BEAM_STORED_SNAPSHOT_CHECKPOINT_ALREADY_CURRENT',flush=True)
        return installed, native_connections
    backup = preview.backup(password)
    with backup.open("rb") as source:
        subprocess.run(
            ["docker", "exec", "-i", "postgres-db", "pg_restore", "--file=/dev/null"],
            stdin=source, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            check=True, timeout=1500,
        )
    with preview.connect("postgres", password, readonly=False) as conn:
        conn.execute("SET LOCAL lock_timeout = '5s'")
        conn.execute("SELECT pg_advisory_xact_lock(1264109)")
        installed = preflight(conn)
        conn.execute("LOCK TABLE ca_studio.object_catalog, ca_studio.object_document IN SHARE ROW EXCLUSIVE MODE")
        changed = conn.execute(VERSION_SQL.read_text()).rowcount
        bindings = dataset_bindings(conn)
        if bindings is None:
            conn.execute("LOCK TABLE ca_studio.connection_metadata IN SHARE MODE")
            conn.execute(BINDINGS_SQL.read_text())
            bindings = dataset_bindings(conn)
        if extracted is not None and query_definitions(conn) is None:
            conn.execute("LOCK TABLE ca_studio.dataset_source_binding, ca_studio.connection_metadata IN SHARE MODE")
            if query_binding_rows(conn) != pending_bindings:
                preview.halt("DATASET_QUERY_BINDINGS_CHANGED")
            conn.execute(QUERY_SQL.read_text())
            for row in extracted:
                conn.execute("""
                    INSERT INTO ca_studio.dataset_query_definition(dataset_id,dialect,query_text)
                    VALUES (%s,%s,%s)
                """, (row["dataset_id"], row["connector_type"], row["query_text"]))
                conn.execute("""
                    INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
                    VALUES ('STAGE_DATASET_QUERY','DATASET',%s,'READ_ONLY_SHAPE_VALIDATED')
                """, (row["dataset_id"],))
            queries = query_definitions(conn)
        if version_mismatches(conn):
            preview.halt("VERSION_POINTER_RECONCILIATION_REQUIRES_REVIEW")
        if not installed:
            conn.execute(SQL.read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES (%s,1,'PREPARED')
            """, (COMPONENT,))
            if not preflight(conn):
                preview.halt("ACCESS_POST_INSTALL_CHECK_FAILED")
        if connections_version(conn) == 0:
            if preview.key_read(preview.CONNECTION_VAULT_KEY_FILE) is None:
                preview.key_write(secrets.token_bytes(32), preview.CONNECTION_VAULT_KEY_FILE)
            conn.execute(CONNECTIONS_SQL.read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES (%s,1,'PREPARED')
            """, (CONNECTIONS_COMPONENT,))
        if connections_version(conn) == 1:
            conn.execute(CONNECTION_SAVE_SQL.read_text())
            conn.execute("""
                UPDATE ca_studio.migration_control SET version=2 WHERE component=%s AND version=1
            """, (CONNECTIONS_COMPONENT,))
        if connections_version(conn) == 2:
            conn.execute(CONNECTION_RUNTIME_SQL.read_text())
            conn.execute("""
                UPDATE ca_studio.migration_control SET version=3 WHERE component=%s AND version=2
            """, (CONNECTIONS_COMPONENT,))
        if connections_version(conn) == 3:
            conn.execute(DIRECT_DATASET_SQL.read_text())
            conn.execute("""
                UPDATE ca_studio.migration_control SET version=4 WHERE component=%s AND version=3
            """, (CONNECTIONS_COMPONENT,))
        if connections_version(conn) == 4:
            conn.execute(DIRECT_CATALOG_SQL.read_text())
            conn.execute("""
                UPDATE ca_studio.migration_control SET version=5 WHERE component=%s AND version=4
            """, (CONNECTIONS_COMPONENT,))
        if connections_version(conn) != 5:
            preview.halt("NATIVE_CONNECTION_POST_INSTALL_FAILED")
        if not pipeline_drafts_installed(conn):
            conn.execute(PIPELINE_DRAFT_SQL.read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES (%s,1,'PREPARED')
            """, (PIPELINE_DRAFT_COMPONENT,))
        if not pipeline_drafts_installed(conn):
            preview.halt("PIPELINE_DRAFT_POST_INSTALL_FAILED")
        if not pipeline_runtime_installed(conn):
            migrations = preview.BACKEND / "migrations"
            for name in ("050_c1_native_pipeline_job_queue.sql", "051_c1_native_pipeline_output_read.sql",
                         "052_c1_native_pipeline_submit.sql", "053_c1_native_pipeline_fixed_input.sql"):
                conn.execute((migrations / name).read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES (%s,1,'PREPARED')
            """, (PIPELINE_RUNTIME_COMPONENT,))
        if not pipeline_runtime_installed(conn):
            preview.halt("PIPELINE_RUNTIME_POST_INSTALL_FAILED")
        if not pipeline_worker_authorization_installed(conn):
            conn.execute((preview.BACKEND / 'migrations' / '054_c1_pipeline_worker_authorize.sql').read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES ('c1_studio_pipeline_worker_authorization',1,'PREPARED')
            """)
        if not pipeline_worker_authorization_installed(conn):
            preview.halt("PIPELINE_WORKER_AUTHORIZATION_POST_INSTALL_FAILED")
        if not pipeline_job_read_installed(conn):
            conn.execute((preview.BACKEND / 'migrations' / '055_c1_native_pipeline_job_read.sql').read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES ('c1_studio_pipeline_job_read',1,'PREPARED')
            """)
        if not pipeline_job_read_installed(conn):
            preview.halt("PIPELINE_JOB_READ_POST_INSTALL_FAILED")
        if not pipeline_job_cancel_installed(conn):
            conn.execute((preview.BACKEND / 'migrations' / '056_c1_native_pipeline_job_cancel.sql').read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES ('c1_studio_pipeline_job_cancel',1,'PREPARED')
            """)
        if not pipeline_job_cancel_installed(conn):
            preview.halt("PIPELINE_JOB_CANCEL_POST_INSTALL_FAILED")
        if not pipeline_direct_source_installed(conn):
            for name in ('057_c1_native_pipeline_source_authorize.sql', '058_c1_native_pipeline_source_target.sql'):
                conn.execute((preview.BACKEND / 'migrations' / name).read_text())
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES ('c1_studio_pipeline_direct_source',1,'PREPARED')
            """)
        if not pipeline_direct_source_installed(conn):
            preview.halt('PIPELINE_DIRECT_SOURCE_POST_INSTALL_FAILED')
        if not pipeline_direct_runtime_installed(conn):
            if not preview.scalar(conn, "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='coreanalytics_pipeline_worker')"):
                preview.halt('PIPELINE_DIRECT_RUNTIME_WORKER_ROLE_REQUIRED')
            for name in ('059_c1_pipeline_direct_readiness.sql', '060_c1_pipeline_direct_drafts.sql',
                         '061_c1_pipeline_direct_submit.sql', '062_c1_pipeline_direct_worker_authorize.sql'):
                conn.execute((preview.BACKEND / 'migrations' / name).read_text())
            conn.execute('GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_direct_source(uuid,uuid,bigint,uuid) TO coreanalytics_pipeline_worker')
            conn.execute('GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_direct_source_target(uuid,uuid,bigint,uuid,integer,integer) TO coreanalytics_pipeline_worker')
            conn.execute("""
                INSERT INTO ca_studio.migration_control(component,version,status)
                VALUES ('c1_studio_pipeline_direct_runtime',1,'PREPARED')
            """)
        if not pipeline_direct_runtime_installed(conn):
            preview.halt('PIPELINE_DIRECT_RUNTIME_POST_INSTALL_FAILED')
        if not schedule_draft_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'063_c1_native_scheduler_draft.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_schedule_drafts',1,'PREPARED')""")
        if not schedule_draft_installed(conn):
            preview.halt('SCHEDULE_DRAFT_POST_INSTALL_FAILED')
        if not schedule_runtime_installed(conn):
            if not preview.scalar(conn,"SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='coreanalytics_pipeline_worker')"):
                preview.halt('SCHEDULE_RUNTIME_WORKER_ROLE_REQUIRED')
            for name in ('065_c1_native_schedule_next_fire.sql','066_c1_native_schedule_dispatch.sql',
                         '067_c1_native_schedule_history.sql','068_c1_native_schedule_listing.sql'):
                conn.execute((preview.BACKEND/'migrations'/name).read_text())
            conn.execute('GRANT EXECUTE ON FUNCTION ca_studio.c1_native_schedule_tick() TO coreanalytics_pipeline_worker')
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_schedule_runtime',1,'PREPARED')""")
        if not schedule_runtime_installed(conn):preview.halt('SCHEDULE_RUNTIME_POST_INSTALL_FAILED')
        if not schedule_guard_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'069_c1_native_schedule_next_fire_guard.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_schedule_next_guard',1,'PREPARED')""")
        if not schedule_guard_installed(conn):preview.halt('SCHEDULE_NEXT_GUARD_POST_INSTALL_FAILED')
        if not chart_draft_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'064_c1_native_chart_draft.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_chart_drafts',1,'PREPARED')""")
        if not chart_draft_installed(conn):
            preview.halt('CHART_DRAFT_POST_INSTALL_FAILED')
        if not typesense_chart_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'071_c1_native_typesense_chart.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_typesense_chart',1,'PREPARED')""")
        if not typesense_chart_installed(conn):preview.halt('TYPESENSE_CHART_POST_INSTALL_FAILED')
        if not dashboard_draft_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'070_c1_native_dashboard_draft.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_dashboard_drafts',1,'PREPARED')""")
        if not dashboard_draft_installed(conn):preview.halt('DASHBOARD_DRAFT_POST_INSTALL_FAILED')
        if not dashboard_publication_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'072_c1_native_dashboard_publication.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_dashboard_publication',1,'PREPARED')""")
        if not dashboard_publication_installed(conn):
            preview.halt('DASHBOARD_PUBLICATION_POST_INSTALL_FAILED')
        for kind, migration in (('schedule','073_c1_native_schedule_snapshot_read.sql'),
                                ('pipeline','074_c1_native_pipeline_snapshot_read.sql'),
                                ('dataset','076_c1_native_dataset_snapshot_read.sql')):
            if not snapshot_installed(conn, kind):
                conn.execute((preview.BACKEND/'migrations'/migration).read_text())
                conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                                VALUES(%s,1,'PREPARED')""", (f'c1_studio_{kind}_snapshot',))
            if not snapshot_installed(conn, kind):
                preview.halt(f'{kind.upper()}_SNAPSHOT_POST_INSTALL_FAILED')
        if not dataset_management_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'075_c1_native_dataset_management.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_dataset_management',1,'PREPARED')""")
        if not dataset_management_installed(conn):
            preview.halt('DATASET_MANAGEMENT_POST_INSTALL_FAILED')
        for component, (migration, signature) in DATASET_GATEWAYS.items():
            if not dataset_gateway_installed(conn, component, signature):
                conn.execute((preview.BACKEND/'migrations'/migration).read_text())
                conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                                VALUES(%s,1,'PREPARED')""", (component,))
            if not dataset_gateway_installed(conn, component, signature):
                preview.halt(f'{component.upper()}_POST_INSTALL_FAILED')
        if not pipeline_pdp_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'079_c1_native_pipeline_pdp.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_pipeline_pdp',1,'PREPARED')""")
        if not pipeline_pdp_installed(conn):
            preview.halt('PIPELINE_PDP_POST_INSTALL_FAILED')
        if not beam_checkpoint_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'080_c1_verified_beam_metadata.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_beam_verified_metadata',1,'PREPARED')""")
        if not beam_checkpoint_installed(conn):
            preview.halt('BEAM_METADATA_CHECKPOINT_POST_INSTALL_FAILED')
        if not beam_history_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'081_c1_verified_pipeline_history.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_beam_job_history',1,'PREPARED')""")
        if not beam_history_installed(conn):
            preview.halt('BEAM_JOB_HISTORY_POST_INSTALL_FAILED')
        if not stored_ingest_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'082_c1_native_stored_ingest.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_stored_ingest',1,'PREPARED')""")
        if not stored_ingest_installed(conn):
            preview.halt('STORED_INGEST_POST_INSTALL_FAILED')
        if not stored_chart_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'083_c1_native_stored_chart.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_stored_chart',1,'PREPARED')""")
        if not stored_schedule_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'084_c1_native_stored_schedule.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_stored_schedule',1,'PREPARED')""")
        if not import_candidates_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'085_c1_native_import_candidates.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_import_candidates',1,'PREPARED')""")
        if not dataset_gateway_installed(conn, IMPORTED_CHART_COMPONENT, IMPORTED_CHART_FUNCTION):
            conn.execute((preview.BACKEND/'migrations'/'086_c1_imported_chart_parquet.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES(%s,1,'PREPARED')""", (IMPORTED_CHART_COMPONENT,))
        if not dataset_gateway_installed(conn, IMPORTED_CHART_COMPONENT, IMPORTED_CHART_FUNCTION):
            preview.halt('IMPORTED_CHART_SCHEMA_POSTCHECK_FAILED')
        if not bounded_query_installed(conn):
            conn.execute((preview.BACKEND/'migrations'/'087_c1_native_bounded_saved_query.sql').read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_bounded_saved_query',1,'PREPARED')""")
        if not bounded_query_installed(conn):
            preview.halt('BOUNDED_QUERY_SCHEMA_POSTCHECK_FAILED')
        if not cutover_preflight_installed(conn):
            conn.execute(CUTOVER_SQL.read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_cutover_preflight',1,'PREPARED')""")
        if not cutover_preflight_installed(conn):
            preview.halt('CUTOVER_PREFLIGHT_SCHEMA_POSTCHECK_FAILED')
        if imported_stored_version(conn) != 2:
            conn.execute(IMPORTED_STORED_SQL.read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_imported_stored_snapshot',2,'PREPARED')
                            ON CONFLICT (component) DO UPDATE SET version=excluded.version""")
        if imported_stored_version(conn) != 2:
            preview.halt('IMPORTED_STORED_SNAPSHOT_SCHEMA_POSTCHECK_FAILED')
        if not imported_parquet_installed(conn):
            conn.execute(IMPORTED_PARQUET_SQL.read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_imported_parquet_handoff',1,'PREPARED')""")
        if not imported_parquet_installed(conn):
            preview.halt('IMPORTED_PARQUET_HANDOFF_SCHEMA_POSTCHECK_FAILED')
        if not schedule_handoff_guard_installed(conn):
            conn.execute(SCHEDULE_HANDOFF_GUARD_SQL.read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_schedule_handoff_guard',1,'PREPARED')""")
        if not schedule_handoff_guard_installed(conn):
            preview.halt('SCHEDULE_HANDOFF_GUARD_SCHEMA_POSTCHECK_FAILED')
        if not catalog_handoff_installed(conn):
            conn.execute(HANDOFF_SQL.read_text())
            conn.execute("""INSERT INTO ca_studio.migration_control(component,version,status)
                            VALUES('c1_studio_catalog_provider_handoff',1,'PREPARED')""")
        if not catalog_handoff_installed(conn):
            preview.halt('CATALOG_HANDOFF_SCHEMA_POSTCHECK_FAILED')
        if beam_plan is not None:
            beam.persist(conn,beam_plan)
        if stored_plan is not None:
            beam.persist_stored_snapshots(conn,stored_plan)
        conn.execute("LOCK TABLE ca_studio.dataset_query_definition IN SHARE MODE")
        query_plans = unstaged_bounded_queries(conn)
        for plan in query_plans:
            conn.execute("""UPDATE ca_studio.beam_verified_object SET source_payload=source_payload||%s
                WHERE object_type='DATASET' AND object_id=%s AND catalog_version=%s""",plan)
        if not import_candidates_installed(conn):
            preview.halt('IMPORT_CANDIDATE_INSTALL_POSTCHECK_FAILED')
        conn.execute("LOCK TABLE ca_studio.object_owner,ca_studio.object_share,ca_studio.dataset_source_binding IN SHARE MODE")
        verify_candidate_source_digests(conn)
        staged_candidates = preview.scalar(conn, 'SELECT ca_studio.c1_stage_beam_native_candidates()')
        if not import_candidates_current(conn):
            preview.halt('IMPORT_CANDIDATE_POSTCHECK_FAILED')
    print(f"PASS VERSION_POINTER_RECONCILIATION updated={changed}", flush=True)
    print("PASS NATIVE_CONNECTIONS_GATEWAY version=5", flush=True)
    print("PASS NATIVE_PIPELINE_DRAFT_GATEWAY", flush=True)
    print("PASS NATIVE_PIPELINE_RUNTIME_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_WORKER_AUTHORIZATION_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_JOB_READ_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_JOB_CANCEL_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_DIRECT_SOURCE_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_DIRECT_RUNTIME_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_PDP_SCHEMA", flush=True)
    print("PASS NATIVE_SCHEDULE_DRAFT_SCHEMA_INACTIVE", flush=True)
    print("PASS NATIVE_SCHEDULE_RUNTIME_SCHEMA", flush=True)
    print("PASS NATIVE_SCHEDULE_NEXT_GUARD", flush=True)
    print("PASS NATIVE_CHART_DRAFT_SCHEMA", flush=True)
    print("PASS NATIVE_TYPESENSE_CHART_SCHEMA", flush=True)
    print("PASS NATIVE_DASHBOARD_DRAFT_SCHEMA", flush=True)
    print("PASS NATIVE_DASHBOARD_PUBLICATION_SCHEMA", flush=True)
    print("PASS NATIVE_SCHEDULE_SNAPSHOT_SCHEMA", flush=True)
    print("PASS NATIVE_PIPELINE_SNAPSHOT_SCHEMA", flush=True)
    print("PASS NATIVE_DATASET_SNAPSHOT_SCHEMA", flush=True)
    print("PASS NATIVE_DATASET_MANAGEMENT_SCHEMA", flush=True)
    print("PASS NATIVE_DATASET_PDP_SCHEMA", flush=True)
    print("PASS NATIVE_SOURCE_SHARING_SCHEMA", flush=True)
    print("PASS NATIVE_STORED_INGEST_CHART_SCHEDULE_SCHEMA", flush=True)
    print(f"PASS STAGED_NATIVE_IMPORT_REVISIONS updated={staged_candidates}", flush=True)
    print("PASS IMPORTED_CHART_PARQUET_PREVIEW_SCHEMA", flush=True)
    print("PASS BOUNDED_SAVED_QUERY_SCHEMA", flush=True)
    if query_plans:
        print(f"PASS PREPARED_BOUNDED_QUERIES_FROM_VERIFIED_IMPORT count={len(query_plans)}", flush=True)
    print(f"PASS DATASET_SOURCE_BINDINGS {bindings}", flush=True)
    if queries is not None:
        print(f"PASS DATASET_QUERY_DEFINITIONS {queries}", flush=True)
    return True, 5


def verify_pipeline_definitions(password):
    with preview.connect("postgres", password) as conn:
        rows = conn.execute("""
            SELECT d.document->'definition' AS definition
            FROM ca_studio.object_catalog c
            LEFT JOIN ca_studio.beam_verified_object proof USING (object_type,object_id)
            JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)
                =(c.object_type,c.object_id,coalesce(proof.catalog_version,c.current_version))
            WHERE c.object_type='PIPELINE'
              AND d.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
            ORDER BY c.object_id
        """).fetchall()
    if len(rows) != preview.TYPES["PIPELINE"]:
        preview.halt("PIPELINE_DEFINITION_COVERAGE_INCOMPLETE")
    result = subprocess.run(
        [str(preview.PYTHON), "-m", "tests.check_c1_native_pipeline_definitions"],
        cwd=preview.BACKEND, input=json.dumps([row["definition"] for row in rows]),
        text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60,
    )
    print(result.stdout.strip(), flush=True)
    if result.returncode:
        preview.halt("PIPELINE_DEFINITION_VALIDATION_FAILED")


def verify_staged_job_definitions(password):
    with preview.connect('postgres',password) as conn:
        if not import_candidates_installed(conn):
            return
        verify_candidate_source_digests(conn)
        definitions = [row['definition'] for row in conn.execute("""
            SELECT revision->'definition' AS definition
            FROM ca_studio.beam_native_candidate saved
            JOIN ca_studio.beam_native_candidate_source source
                USING (object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
            CROSS JOIN LATERAL jsonb_each(saved.revisions) AS revisions(version,revision)
            WHERE revision ? 'definition'
            ORDER BY saved.object_type,saved.object_id,version::integer
        """)]
    process = subprocess.run(
        [str(preview.PYTHON), '-m', 'tests.check_c1_native_pipeline_definitions', '--candidates'],
        cwd=preview.BACKEND,input=json.dumps(definitions),text=True,stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,timeout=60,
    )
    print(process.stdout.strip(),flush=True)
    if process.returncode:
        preview.halt('NATIVE_STAGED_JOB_DEFINITION_VALIDATION_FAILED')


def run_check(cmd, cwd):
    child_env = os.environ.copy()
    for secret in ('C1_STUDIO_MAIN_ADMIN_PASSWORD', 'CORE_IDENTITY_PG_PASSWORD',
                   'C1_PIPELINE_WORKER_PASSWORD', 'PGPASSWORD'):
        child_env.pop(secret, None)
    subprocess.run(cmd, cwd=cwd, env=child_env, check=True, timeout=600)


def verify_isolated_postgres():
    tests = preview.BACKEND / "tests"
    migrations = preview.BACKEND / "migrations"
    payload = "\n".join([
        (tests / "c1_native_access_fixture.sql").read_text(),
        "BEGIN;",
        (migrations / "036_c1_studio_native_foundation.sql").read_text(),
        (migrations / "037_c1_native_shadow_preview.sql").read_text(),
        SQL.read_text(),
        "COMMIT;",
        (tests / "c1_native_access_assertions.sql").read_text(),
        (tests / "c1_native_versions_fixture.sql").read_text(),
        VERSION_SQL.read_text(),
        VERSION_SQL.read_text(),
        (tests / "c1_native_versions_assertions.sql").read_text(),
        (tests / "c1_native_dataset_binding_fixture.sql").read_text(),
        BINDINGS_SQL.read_text(),
        (tests / "c1_native_dataset_binding_assertions.sql").read_text(),
        QUERY_SQL.read_text(),
        (tests / "c1_native_dataset_query_assertions.sql").read_text(),
        CONNECTIONS_SQL.read_text(),
        "UPDATE ca_studio.connection_metadata SET credential_state='READY' WHERE connection_id='00000000-0000-0000-0000-000000000050';",
        CONNECTION_SAVE_SQL.read_text(),
        (tests / "c1_native_connections_assertions.sql").read_text(),
        CONNECTION_RUNTIME_SQL.read_text(),
        (tests / "c1_native_connection_runtime_assertions.sql").read_text(),
        DIRECT_DATASET_SQL.read_text(),
        (tests / "c1_native_direct_dataset_assertions.sql").read_text(),
        DIRECT_CATALOG_SQL.read_text(),
        (tests / "c1_native_direct_catalog_assertions.sql").read_text(),
        (migrations / "049_c1_native_pipeline_draft.sql").read_text(),
        (tests / "c1_native_pipeline_draft_assertions.sql").read_text(),
        (migrations / "053_c1_native_pipeline_fixed_input.sql").read_text(),
        (tests / "c1_native_pipeline_fixed_input_assertions.sql").read_text(),
        (migrations / "050_c1_native_pipeline_job_queue.sql").read_text(),
        (tests / "c1_native_pipeline_queue_assertions.sql").read_text(),
        (migrations / "051_c1_native_pipeline_output_read.sql").read_text(),
        (tests / "c1_native_pipeline_output_read_assertions.sql").read_text(),
        (migrations / "052_c1_native_pipeline_submit.sql").read_text(),
        (tests / "c1_native_pipeline_submit_assertions.sql").read_text(),
        (migrations / "055_c1_native_pipeline_job_read.sql").read_text(),
        (tests / "c1_native_pipeline_job_read_assertions.sql").read_text(),
        (migrations / "056_c1_native_pipeline_job_cancel.sql").read_text(),
        (tests / "c1_native_pipeline_job_cancel_assertions.sql").read_text(),
        (migrations / "057_c1_native_pipeline_source_authorize.sql").read_text(),
        (tests / "c1_native_pipeline_source_authorize_assertions.sql").read_text(),
        (migrations / "058_c1_native_pipeline_source_target.sql").read_text(),
        (tests / "c1_native_pipeline_source_target_assertions.sql").read_text(),
        (migrations / "054_c1_pipeline_worker_authorize.sql").read_text(),
        (tests / "c1_native_pipeline_worker_auth_assertions.sql").read_text(),
        (migrations / "059_c1_pipeline_direct_readiness.sql").read_text(),
        (migrations / "060_c1_pipeline_direct_drafts.sql").read_text(),
        (migrations / "061_c1_pipeline_direct_submit.sql").read_text(),
        (migrations / "062_c1_pipeline_direct_worker_authorize.sql").read_text(),
        (tests / "c1_native_pipeline_direct_runtime_assertions.sql").read_text(),
        (migrations / "063_c1_native_scheduler_draft.sql").read_text(),
        (tests / "c1_native_scheduler_draft_assertions.sql").read_text(),
        (migrations / "064_c1_native_chart_draft.sql").read_text(),
        (tests / "c1_native_chart_draft_assertions.sql").read_text(),
        (migrations / "065_c1_native_schedule_next_fire.sql").read_text(),
        (tests / "c1_native_schedule_next_fire_assertions.sql").read_text(),
        (migrations / "066_c1_native_schedule_dispatch.sql").read_text(),
        (tests / "c1_native_schedule_dispatch_assertions.sql").read_text(),
        (migrations / "067_c1_native_schedule_history.sql").read_text(),
        (tests / "c1_native_schedule_history_assertions.sql").read_text(),
        (migrations / "068_c1_native_schedule_listing.sql").read_text(),
        (tests / "c1_native_schedule_listing_assertions.sql").read_text(),
        (migrations / "069_c1_native_schedule_next_fire_guard.sql").read_text(),
        (tests / "c1_native_schedule_next_fire_assertions.sql").read_text(),
        (migrations / "070_c1_native_dashboard_draft.sql").read_text(),
        (tests / "c1_native_dashboard_draft_assertions.sql").read_text(),
        (migrations / "071_c1_native_typesense_chart.sql").read_text(),
        (tests / "c1_native_typesense_chart_assertions.sql").read_text(),
        (migrations / "072_c1_native_dashboard_publication.sql").read_text(),
        (tests / "c1_native_dashboard_publication_assertions.sql").read_text(),
        (migrations / "073_c1_native_schedule_snapshot_read.sql").read_text(),
        (tests / "c1_native_schedule_snapshot_assertions.sql").read_text(),
        (migrations / "074_c1_native_pipeline_snapshot_read.sql").read_text(),
        (tests / "c1_native_pipeline_snapshot_assertions.sql").read_text(),
        (migrations / "075_c1_native_dataset_management.sql").read_text(),
        (tests / "c1_native_dataset_management_assertions.sql").read_text(),
        (migrations / "076_c1_native_dataset_snapshot_read.sql").read_text(),
        (tests / "c1_native_dataset_snapshot_assertions.sql").read_text(),
        (migrations / "077_c1_native_dataset_pdp.sql").read_text(),
        (tests / "c1_native_dataset_pdp_assertions.sql").read_text(),
        (migrations / "078_c1_native_dataset_connection_sharing.sql").read_text(),
        (tests / "c1_native_source_sharing_assertions.sql").read_text(),
        (migrations / "079_c1_native_pipeline_pdp.sql").read_text(),
        (tests / "c1_native_pipeline_pdp_assertions.sql").read_text(),
        (migrations / "080_c1_verified_beam_metadata.sql").read_text(),
        (tests / "c1_native_beam_metadata_assertions.sql").read_text(),
        (migrations / "081_c1_verified_pipeline_history.sql").read_text(),
        (tests / "c1_native_beam_history_assertions.sql").read_text(),
        "CREATE ROLE coreanalytics_pipeline_worker NOLOGIN;",
        (migrations / "082_c1_native_stored_ingest.sql").read_text(),
        (migrations / "083_c1_native_stored_chart.sql").read_text(),
        (migrations / "084_c1_native_stored_schedule.sql").read_text(),
        (migrations / "092_c1_native_stored_job_history.sql").read_text(),
        (tests / "c1_native_stored_ingest_assertions.sql").read_text(),
        (migrations / "085_c1_native_import_candidates.sql").read_text(),
        (migrations / "086_c1_imported_chart_parquet.sql").read_text(),
        (migrations / "087_c1_native_bounded_saved_query.sql").read_text(),
        (tests / "c1_native_bounded_saved_query_assertions.sql").read_text(),
        CUTOVER_SQL.read_text(),
        IMPORTED_STORED_SQL.read_text(),
        IMPORTED_PARQUET_SQL.read_text(),
        SCHEDULE_HANDOFF_GUARD_SQL.read_text(),
        (tests / "c1_imported_chart_parquet_assertions.sql").read_text(),
        (tests / "c1_native_import_candidates_assertions.sql").read_text(),
    ])
    run_isolated_postgres(payload)


def run_isolated_postgres(payload, *, suppress_output=False):
    # A new cluster with a private Unix socket and no TCP listeners.
    shell = """set -eu
trial=$(mktemp -d /tmp/c1-native-test.XXXXXXXX)
trap 'pg_ctl -D "$trial/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$trial"' EXIT
initdb -A trust -D "$trial/db" >/dev/null
pg_ctl -D "$trial/db" -o "-c listen_addresses='' -k $trial" -l "$trial/log" -w start >/dev/null
createdb -h "$trial" coreanalytics
psql -X -q -h "$trial" -d coreanalytics -v ON_ERROR_STOP=1
"""
    if suppress_output:
        payload = "\\set VERBOSITY verbose\n" + payload
    result = subprocess.run(
        ["docker", "exec", "-i", "-u", "postgres", "postgres-db", "sh", "-c", shell],
        input=payload, text=True, timeout=120, check=not suppress_output, capture_output=suppress_output,
    )
    if result.returncode:
        error = re.search(r'ERROR:\s+([A-Z0-9]{5}):\s+(CATALOG_HANDOFF_[A-Z_]+)?', result.stderr)
        preview.halt(f'CATALOG_REHEARSAL_SQL_FAILED {next(filter(None,reversed(error.groups())), "")}'
                     if error else 'CATALOG_REHEARSAL_SQL_FAILED')


def verify_cutover_publication(password):
    environment = {**os.environ,'C1_STUDIO_MAIN_ADMIN_PASSWORD':password}
    completed = subprocess.run(
        [str(preview.PYTHON),'-m','tests.run_c1_native_direct_postgres_e2e','--bounded-both'],
        cwd=preview.BACKEND,env=environment,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=360,
    )
    if completed.returncode:
        preview.halt('CUTOVER_NATIVE_PUBLICATION_FIXTURES_FAILED')
    for line in completed.stdout.splitlines():
        if line.startswith(('PASS isolated PostgreSQL source:', 'PASS isolated SQL Server JDBC fixture:')):
            print(line,flush=True)
    print('PASS CUTOVER_NATIVE_PUBLICATION_FIXTURES',flush=True)


def verify_beam_handoff_status(password):
    from c1_studio_beam_reconciliation import schedule_handoff_status
    for _ in range(3):
        status = schedule_handoff_status(password)
        if status['enabled'] or None not in status['jobs_observed'].values():
            break
    print(f"LIVE_BEAM_SCHEDULES total={status['total']} enabled={status['enabled']}",flush=True)
    if status['enabled']:
        preview.halt('CUTOVER_BEAM_SCHEDULES_ENABLED')
    jobs = status['jobs_observed']
    print(f"LIVE_BEAM_SCHEDULE_TARGET_JOBS_VISIBLE {json.dumps(jobs,sort_keys=True)}",flush=True)
    if None in jobs.values():
        preview.halt('CUTOVER_BEAM_TARGET_JOBS_UNVERIFIED')
    if any(jobs.values()):
        preview.halt('CUTOVER_BEAM_TARGET_JOBS_PENDING')


def tested_worker_password():
    password = os.getenv('C1_PIPELINE_WORKER_PASSWORD')
    if not password:
        key = preview.key_read(preview.KEY_DIR/'native_pipeline_worker_password')
        password = key.hex() if key is not None else None
    return password


def verify_worker_authentication(worker_password):
    if not worker_password:
        preview.halt('CUTOVER_WORKER_PASSWORD_REQUIRED')
    worker_python, _, storage_root, _ = preview.local_reader_config()
    env = preview.native_pipeline_worker_env(worker_password,storage_root,worker_python,direct_sources=True)
    checks = (('app.services.studio_native_pipeline_worker_main','--check'),
              ('app.services.studio_native_scheduler_worker','check'))
    for module, action in checks:
        result = subprocess.run([str(preview.PYTHON),'-m',module,action],
            cwd=preview.BACKEND,env={**env,'C1_SCHEDULER_ENABLED':'YES_LOCAL_ONLY'},
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)
        if result.returncode:
            preview.halt('CUTOVER_WORKER_AUTHENTICATION_FAILED')
    print('PASS CUTOVER_MAIN_WORKER_LOGINS',flush=True)


def require_operator_confirmation(phrase):
    if not sys.stdin.isatty():
        preview.halt('CATALOG_HANDOFF_INTERACTIVE_CONFIRMATION_REQUIRED')
    entered = input(f'Stop local Data Studio sessions. Type {phrase} to continue: ').strip()
    if entered != phrase:
        preview.halt('CATALOG_HANDOFF_CONFIRMATION_DECLINED')


def verified_handoff_backup(password):
    backup = preview.backup(password)
    with backup.open('rb') as data:
        subprocess.run(['docker','exec','-i','postgres-db','pg_restore','--file=/dev/null'],
            stdin=data,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=1500)


def database_error_code(exc):
    """A safe diagnostic category; never emit raw psycopg errors or DSNs."""
    if isinstance(exc, preview.Blocked):
        return str(exc)
    message = getattr(getattr(exc, 'diag', None), 'message_primary', None)
    if isinstance(message, str) and re.fullmatch(r'CATALOG_HANDOFF_[A-Z_]+', message):
        return message
    sqlstate = getattr(exc, 'sqlstate', None)
    if sqlstate and re.fullmatch(r'[0-9A-Z]{5}', str(sqlstate)):
        if str(sqlstate).startswith('08'):
            return 'POSTGRES_CONNECTION_LOST'
        if sqlstate == '28P01':
            return 'POSTGRES_ADMIN_PASSWORD_REJECTED'
        if sqlstate == '57P03':
            return 'POSTGRES_SERVER_STARTING'
        if sqlstate == '53300':
            return 'POSTGRES_CONNECTION_LIMIT'
        return f'POSTGRES_SQLSTATE_{sqlstate}'
    if isinstance(exc, OperationalError):
        # Inspect locally but never print the exception: it may contain a DSN,
        # hostname, username, or certificate location.
        msg = str(exc).casefold()
        if 'password authentication failed' in msg or 'invalid password' in msg:
            return 'POSTGRES_ADMIN_PASSWORD_REJECTED'
        if 'no pg_hba.conf entry' in msg:
            return 'POSTGRES_PG_HBA_REJECTED'
        if 'connection refused' in msg:
            return 'POSTGRES_CONNECTION_REFUSED'
        if 'connection timed out' in msg or 'timeout expired' in msg or 'timed out' in msg:
            return 'POSTGRES_CONNECTION_TIMEOUT'
        if 'remaining connection slots are reserved' in msg or 'too many clients' in msg:
            return 'POSTGRES_CONNECTION_LIMIT'
        if 'the database system is starting up' in msg or 'database system is starting up' in msg:
            return 'POSTGRES_SERVER_STARTING'
        if 'server closed the connection unexpectedly' in msg or 'consuming input failed' in msg:
            return 'POSTGRES_CONNECTION_LOST'
        if 'could not translate host name' in msg or 'name or service not known' in msg:
            return 'POSTGRES_NAME_RESOLUTION'
        if 'does not exist' in msg and 'database' in msg:
            return 'POSTGRES_DATABASE_NOT_FOUND'
        if 'does not exist' in msg and 'role' in msg:
            return 'POSTGRES_ROLE_NOT_FOUND'
        if 'certificate' in msg or 'ssl' in msg or 'tls' in msg:
            return 'POSTGRES_TLS_FAILURE'
        return 'POSTGRES_OPERATIONAL_UNCLASSIFIED'
    return type(exc).__name__


def verify_main_admin_connection(password):
    """Read-only early gate so unavailable MAIN does not waste full QA/build."""
    with preview.connect('postgres', password) as conn:
        row = conn.execute('SELECT current_database() AS db_name, current_user AS db_role').fetchone()
        if row['db_name'] != preview.DBNAME or row['db_role'] != 'postgres':
            preview.halt('MAIN_ADMIN_CONNECTION_WRONG_TARGET')
    print('PASS MAIN_DATABASE_READ_ONLY_CONNECTION', flush=True)


def verify_fresh_beam_checkpoint(password):
    from c1_studio_beam_reconciliation import collect, checkpoints_current, source_context
    for attempt in range(3):
        try:
            context, rows = collect(password)
            break
        except preview.Blocked as error:
            if (not re.fullmatch(r'BEAM_(SCHEDULE_METADATA|METADATA_VERIFICATION|'
                                 r'(CONNECTION|DATASET|PIPELINE|SCHEDULE|CHART)_VERIFICATION)_UNAVAILABLE',str(error))
                    or attempt==2):
                raise
    with preview.connect('postgres',password) as conn:
        if source_context(conn)!=context or not checkpoints_current(conn,rows):
            preview.halt('CUTOVER_BEAM_CHECKPOINT_CHANGED')
    return context, rows


def activate_catalog_provider(password, plan):
    from c1_studio_beam_reconciliation import checkpoints_current, source_context
    context, rows = verify_fresh_beam_checkpoint(password)
    verified_handoff_backup(password)
    verify_beam_handoff_status(password)
    with preview.connect('postgres',password,readonly=False) as conn:
        conn.execute('SELECT ca_studio.c1_lock_catalog_handoff()')
        conn.execute('LOCK TABLE ca_studio.beam_verified_object,ca_studio.beam_native_candidate,'
                     'ca_studio.beam_pipeline_job_history IN SHARE MODE')
        if catalog_provider_active(conn):
            preview.halt('CUTOVER_PROVIDER_CHANGED_DURING_VERIFICATION')
        if catalog_cutover_blockers(conn,publication_verified=True) or catalog_handoff_plan(conn)!=plan:
            preview.halt('CUTOVER_LOCAL_PLAN_CHANGED')
        if source_context(conn)!=context or not checkpoints_current(conn,rows):
            preview.halt('CUTOVER_BEAM_CHECKPOINT_CHANGED')
        moved = preview.scalar(conn,'SELECT ca_studio.c1_apply_catalog_handoff(%s)',(Jsonb(plan),))
        if moved!=sum(HANDOFF_TYPES.values()) or promoted_catalog_counts(conn)!=HANDOFF_TYPES:
            preview.halt('CUTOVER_POSTCHECK_FAILED')
    print(f'PASS CUTOVER_POSTGRES_PROVIDER_ACTIVE objects={moved} imported_schedules_enabled=0',flush=True)


def cutback_catalog_provider(password):
    with preview.connect('postgres',password) as conn:
        if not catalog_provider_active(conn):
            print('PASS CUTBACK_BEAM_ALREADY_ACTIVE',flush=True)
            return
        if preview.scalar(conn, '''SELECT ca_studio.c1_catalog_handoff_digest()=after_digest
            FROM ca_studio.catalog_provider_handoff WHERE singleton''') is not True:
            preview.halt('CATALOG_HANDOFF_CUTBACK_RECONCILIATION_REQUIRED')
    require_operator_confirmation('RESTORE BEAM DATA STUDIO')
    verified_handoff_backup(password)
    with preview.connect('postgres',password,readonly=False) as conn:
        restored = preview.scalar(conn,'SELECT ca_studio.c1_cutback_catalog_handoff()')
        if restored and restored!=sum(HANDOFF_TYPES.values()):
            preview.halt('CUTBACK_SCOPE_CHANGED')
    print(f'PASS CUTBACK_BEAM_PROVIDER_ACTIVE objects={restored}',flush=True)


def private_source_ip(value):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        raise argparse.ArgumentTypeError("use a single private IP address") from None
    if not any(address in network for network in map(ipaddress.ip_network,
               ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))):
        raise argparse.ArgumentTypeError("use a single private IP address")
    return str(address)


def sql_source_ip(value):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        raise argparse.ArgumentTypeError("use a single SQL source IP address") from None
    if address.is_global and not (address.is_multicast or address.is_reserved or getattr(address, 'ipv4_mapped', None)):
        return str(address)
    return private_source_ip(value)


def private_typesense_endpoint(value):
    try:
        host, raw_port = value.split(':')
        address = ipaddress.IPv4Address(host)
        port = int(raw_port)
        if str(address) != host or str(port) != raw_port or not 1 <= port <= 65535:
            raise ValueError()
        if not any(address in ipaddress.ip_network(network) for network in
                   ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')):
            raise ValueError()
        return f'{address}:{port}'
    except ValueError:
        raise argparse.ArgumentTypeError('use a private IPv4 address and port, e.g. 172.16.20.49:8108') from None


LOCAL_ENV_ACTIVE = False


def secret_or_prompt(env_name, prompt):
    """Use configured secrets; never prompt when a private env file was selected."""
    value = os.getenv(env_name)
    if value:
        return value
    if LOCAL_ENV_ACTIVE:
        preview.halt(f'LOCAL_PRIVATE_ENV_MISSING_{env_name}')
    return getpass.getpass(prompt) if sys.stdin.isatty() else None


def main():
    global LOCAL_ENV_ACTIVE
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("dry-run", "apply", "verify", "build", "start-local"):
        parser.add_argument(f"--{flag}", action="store_true")
    parser.add_argument("--cutover", action="store_true",
                        help="Rehearse the catalog handoff in isolation and check live BEAM schedules")
    parser.add_argument("--commit-cutover", action="store_true",
                        help="Verify, back up, and activate PostgreSQL after interactive confirmation")
    parser.add_argument("--cutback", action="store_true",
                        help="Restore BEAM catalog pointers if no native data has changed since activation")
    parser.add_argument("--pause-beam-schedules", action="store_true",
                        help="Pause only the seven verified imported BEAM schedules and verify their state")
    refresh = parser.add_mutually_exclusive_group()
    refresh.add_argument("--refresh-beam-metadata", action="store_true",
                        help="Validate live BEAM definitions and ACLs, and stage them offline with --apply")
    refresh.add_argument("--refresh-stored-snapshots", action="store_true",
                         help="Verify and stage BEAM STORED snapshots independently of Scheduler with --apply")
    parser.add_argument("--pipeline-drafts-trial", action="store_true",
                        help="Use isolated PostgreSQL draft storage in Pipeline editor")
    parser.add_argument("--pipeline-worker-trial", action="store_true",
                        help="Start the restricted Fixed Input pipeline worker for this local session")
    parser.add_argument("--pipeline-direct-trial", action="store_true",
                        help="Also allow authorized Direct relation datasets in pipeline jobs")
    parser.add_argument("--scheduler-trial", action="store_true",
                        help="Start the native scheduler in this local session")
    parser.add_argument("--dashboard-drafts-trial", action="store_true",
                        help="Enable native Dashboard Designer drafts and private publication")
    parser.add_argument("--browser-verify", action="store_true",
                        help="Run the synthetic Chrome dashboard flow with --verify")
    parser.add_argument("--connections-trial", action="store_true",
                        help="Use native PostgreSQL Connections in this local session")
    parser.add_argument("--native-provider-trial", action="store_true",
                        help="Start the local PostgreSQL catalog and runtime without BEAM catalog fallbacks")
    parser.add_argument("--allow-sql-host", action="append", type=sql_source_ip, default=[], metavar="IP",
                        help="Allow this exact SQL source IP for Connections and the local pipeline worker")
    parser.add_argument("--allow-untrusted-sql-cert", action="append", type=private_source_ip, default=[], metavar="IP",
                        help="Permit SQL Server's Trust Server Certificate option for this trial IP")
    parser.add_argument("--postgres-tls", nargs=3, metavar=("IP:PORT", "CERT_NAME", "CA_FILE"),
                        help="Verify the certificate name and CA for one allowlisted PostgreSQL trial endpoint")
    parser.add_argument("--allow-typesense-host", action="append", type=private_typesense_endpoint, default=[], metavar="IP:PORT",
                        help="Allow this exact private Typesense endpoint in Connections trial")
    parser.add_argument("--allow-typesense-http", action="append", type=private_typesense_endpoint, default=[], metavar="IP:PORT",
                        help="Allow plaintext HTTP for this exact Typesense endpoint in the local trial")
    args = parser.parse_args()
    # Local CLI only. Docker/production get the same role-specific variables
    # through Compose env_file; privileged admin secrets never enter images.
    try:
        LOCAL_ENV_ACTIVE = load_private_local_env()
    except LocalEnvError as exc:
        preview.halt(str(exc))
    password = os.getenv("C1_STUDIO_MAIN_ADMIN_PASSWORD")
    if args.cutback:
        if any(value for key,value in vars(args).items() if key!='cutback'):
            parser.error("--cutback runs separately from all other modes")
        if not password:
            password = secret_or_prompt("C1_STUDIO_MAIN_ADMIN_PASSWORD", "PostgreSQL MAIN administrator password: ")
        if not password:
            preview.halt("MAIN_ADMIN_PASSWORD_REQUIRED")
        try:
            cutback_catalog_provider(password)
        except (PostgresError,OSError,subprocess.SubprocessError) as exc:
            preview.halt(f'CUTBACK {database_error_code(exc)}')
        return 0
    if args.pause_beam_schedules:
        if any(value for key,value in vars(args).items() if key!='pause_beam_schedules'):
            parser.error("--pause-beam-schedules runs separately from all other modes")
        password = os.getenv("C1_STUDIO_MAIN_ADMIN_PASSWORD")
        if not password:
            password = secret_or_prompt("C1_STUDIO_MAIN_ADMIN_PASSWORD", "PostgreSQL MAIN administrator password: ")
        if not password:
            preview.halt("MAIN_ADMIN_PASSWORD_REQUIRED")
        from c1_studio_beam_reconciliation import pause_beam_schedules
        try:
            pause_beam_schedules(password)
        except (OSError,subprocess.SubprocessError):
            preview.halt("BEAM_SCHEDULE_PAUSE_STATUS_RECHECK_REQUIRED")
        return 0
    if args.commit_cutover:
        if args.apply or args.dry_run or args.refresh_beam_metadata or args.refresh_stored_snapshots:
            parser.error("--commit-cutover requires a previously applied and verified checkpoint")
        args.cutover = args.verify = args.build = args.browser_verify = True
    if args.native_provider_trial and not args.start_local:
        parser.error("--native-provider-trial requires --start-local")
    startup_provider_active = False
    if args.start_local:
        if args.dry_run:
            parser.error("--dry-run cannot be combined with --start-local")
        if not password:
            password = secret_or_prompt("C1_STUDIO_MAIN_ADMIN_PASSWORD", "PostgreSQL MAIN administrator password: ")
        if not password:
            preview.halt("MAIN_ADMIN_PASSWORD_REQUIRED")
        with preview.connect("postgres",password) as conn:
            startup_provider_active = catalog_provider_active(conn)
        args.native_provider_trial |= startup_provider_active or args.commit_cutover
    if args.native_provider_trial:
        args.connections_trial = args.pipeline_drafts_trial = args.pipeline_worker_trial = True
        args.pipeline_direct_trial = args.scheduler_trial = args.dashboard_drafts_trial = True
    if not set(args.allow_untrusted_sql_cert).issubset(args.allow_sql_host):
        parser.error("--allow-untrusted-sql-cert requires matching --allow-sql-host")
    if args.allow_sql_host and not args.connections_trial:
        parser.error("--allow-sql-host requires --connections-trial")
    if args.postgres_tls:
        endpoint, name, ca_file = args.postgres_tls
        if not args.connections_trial:
            parser.error("--postgres-tls requires --connections-trial")
        try:
            raw_ip, raw_port = endpoint.rsplit(':', 1)
            address = private_source_ip(raw_ip)
            port = int(raw_port)
            if not 1 <= port <= 65535:
                raise ValueError()
        except (argparse.ArgumentTypeError, ValueError):
            parser.error("--postgres-tls requires a private IP:PORT")
        if address not in args.allow_sql_host:
            parser.error("--postgres-tls requires matching --allow-sql-host")
        if len(name) > 253 or not all(re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?', label)
                                     for label in name.split('.')):
            parser.error("--postgres-tls requires a valid certificate DNS name")
        ca_file = os.path.abspath(os.path.expanduser(ca_file))
        try:
            ssl.create_default_context(cafile=ca_file)
        except (OSError, ValueError):
            parser.error("--postgres-tls requires a readable CA certificate in PEM format")
        args.postgres_tls = (f'{address}:{port}', name, ca_file)
    if args.allow_typesense_host and not args.connections_trial:
        parser.error("--allow-typesense-host requires --connections-trial")
    if not set(args.allow_typesense_http).issubset(args.allow_typesense_host):
        parser.error("--allow-typesense-http requires matching --allow-typesense-host")
    if args.pipeline_drafts_trial and not args.start_local:
        parser.error("--pipeline-drafts-trial requires --start-local")
    if args.pipeline_worker_trial and not (args.start_local and args.pipeline_drafts_trial):
        parser.error("--pipeline-worker-trial requires --start-local and --pipeline-drafts-trial")
    if args.pipeline_direct_trial and not (args.pipeline_worker_trial and args.connections_trial):
        parser.error("--pipeline-direct-trial requires --pipeline-worker-trial and --connections-trial")
    if args.scheduler_trial and not args.pipeline_direct_trial:
        parser.error("--scheduler-trial requires --pipeline-direct-trial")
    if args.dashboard_drafts_trial and not (args.start_local and args.connections_trial):
        parser.error("--dashboard-drafts-trial requires --start-local and --connections-trial")
    if args.browser_verify and not args.verify:
        parser.error("--browser-verify requires --verify")
    if args.connections_trial and not args.start_local:
        parser.error("--connections-trial requires --start-local")
    if args.dry_run and (args.apply or args.start_local or args.cutover):
        parser.error("--dry-run cannot be combined with --apply, --start-local or --cutover")
    if not any(vars(args).values()):
        args.dry_run = True
    failed = False
    installed = False
    native_connections = False
    app_password = os.getenv("CORE_IDENTITY_PG_PASSWORD")
    worker_password = None
    steps = []
    # Verification never writes MAIN.  Check its login before executing the
    # longer worker/frontend suites, to avoid masking a simple connectivity
    # failure at the very end of an otherwise green run.
    if args.verify and not args.apply and not args.cutover:
        if not password:
            password = secret_or_prompt("C1_STUDIO_MAIN_ADMIN_PASSWORD", 'PostgreSQL MAIN administrator password (read-only): ')
        if not password:
            print('BLOCKED MAIN_DATABASE_ADMIN_PASSWORD_REQUIRED', flush=True)
            return 2
        try:
            verify_main_admin_connection(password)
        except (PostgresError, OSError, preview.Blocked) as exc:
            print(f'BLOCKED MAIN_DATABASE_PRECHECK {database_error_code(exc)}', flush=True)
            return 2
    if args.verify or args.apply:
        steps.append(("isolated_postgres_transactions", verify_isolated_postgres))
    if args.verify:
        worker = preview.ROOT/'data-studio-worker'
        steps.append(("parquet_reader_tests", lambda: run_check(
            [str(worker/'.venv/bin/python'),'-m','unittest','discover','-s','tests','-q'], worker/'reader')))
        steps.append(("bounded_query_worker_tests", lambda: run_check(
            [str(worker/'.venv/bin/python'),'-m','unittest','discover','-s','tests','-p','test_bounded_source.py','-q'], worker)))
        steps.append(("studio_backend_tests", lambda: run_check(
            [str(preview.PYTHON), "-m", "unittest", "-q",
             "tests/test_c1_studio_native_access.py", "tests/test_c1_studio_native_connections.py", "tests/test_c1_studio_native_pipeline_draft.py",
             "tests/test_studio_typesense_http.py", "tests/test_typesense_source.py",
             "tests/test_c1_native_pipeline_worker_main.py", "tests/test_c1_native_pipeline_worker_start.py",
             "tests/test_c1_native_pipeline_direct_binding.py", "tests/test_studio_batch_bindings.py",
             "tests/test_c1_native_bounded_saved_query.py",
             "tests/test_c1_pipeline_pg_worker.py", "tests/test_c1_native_pipeline_outputs.py",
             "tests/test_c1_native_chart_query.py",
             "tests/test_c1_native_chart_typesense.py",
             "tests/test_c1_native_chart.py",
             "tests/test_c1_native_dashboard.py",
             "tests/test_c1_row_access_source_guard.py",
             "tests/test_c1_native_schedule.py",
             "tests/test_c1_native_scheduler_worker.py",
             "tests/test_studio_charts.py", "tests/test_studio_dashboard_designer.py",
             "tests/test_studio_datasets.py", "tests/test_studio_pipelines.py",
             "tests/test_studio_scheduler.py"], preview.BACKEND)))
        steps.append(("identity_management_regressions", lambda: run_check(
            [str(preview.PYTHON), "-m", "unittest", "-q", "tests/test_logout_session.py",
             "tests/test_c1_group_management_main_routes.py", "tests/test_c1_group_management_main_read_routes.py"],
            preview.BACKEND)))
        steps.append(("studio_frontend_catalog_tests", lambda: run_check(
            ["node", "--test", "scripts/test-dataset-catalog.mjs", "scripts/test-native-pipeline-client.mjs",
             "scripts/test-native-scheduler-client.mjs", "scripts/test-native-dashboard-persistence.mjs",
             "scripts/test-row-access-draft.mjs", "scripts/test-studio-run-state.mjs"],
            preview.FRONTEND)))
        if args.browser_verify:
            steps.append(("studio_dashboard_browser_synthetic", lambda: run_check(
                ["node", "scripts/test-native-dashboard-browser.mjs"], preview.FRONTEND)))
    if args.build:
        steps.extend([
            ("flask_route_registration", lambda: run_check([str(preview.PYTHON), "-c",
             "import os; os.environ['C1_STUDIO_NATIVE_PREVIEW_ENABLED']='YES_LOCAL_ONLY'; "
             "from server import app; "
             "assert {'c1_studio_native_access.change_access','c1_native_dashboards.index',"
             "'c1_native_chart_query.columns'} <= set(app.view_functions)"], preview.BACKEND)),
            ("frontend_build", lambda: run_check(["npm", "run", "build"], preview.FRONTEND)),
        ])
    for step, run in steps:
        try:
            run()
            print(f"PASS {step}", flush=True)
        except (OSError, subprocess.SubprocessError) as exc:
            detail = getattr(exc, "returncode", None) or getattr(exc, "errno", None)
            print(f"BLOCKED {step} {type(exc).__name__} status={detail}", flush=True)
            failed = True
    if (args.dry_run or args.apply or args.verify or args.start_local
            or args.refresh_beam_metadata or args.refresh_stored_snapshots or args.cutover):
        try:
            if not password:
                password = secret_or_prompt("C1_STUDIO_MAIN_ADMIN_PASSWORD", "PostgreSQL MAIN administrator password: ")
            if not password:
                preview.halt("MAIN_ADMIN_PASSWORD_REQUIRED")
            if args.apply and failed:
                preview.halt("LOCAL_CHECKS_FAILED_APPLY_SKIPPED")
            publication_verified = False
            if args.cutover and args.verify:
                verify_cutover_publication(password)
                publication_verified = True
            beam_plan = None
            stored_plan = None
            if args.refresh_beam_metadata:
                from c1_studio_beam_reconciliation import collect
                beam_plan = collect(password)
            if args.refresh_stored_snapshots:
                from c1_studio_beam_reconciliation import collect_stored_snapshots
                stored_plan = collect_stored_snapshots(password)
            try:
                installed, native_connections = stage_database(password, args.apply, beam_plan, stored_plan)
            except OperationalError as first_error:
                code = database_error_code(first_error)
                # A retry is safe only for read-only verification; no DDL or
                # cutover actions have taken place in this branch.
                transient = {'POSTGRES_CONNECTION_LOST', 'POSTGRES_CONNECTION_TIMEOUT',
                             'POSTGRES_CONNECTION_REFUSED', 'POSTGRES_SERVER_STARTING'}
                if args.apply or args.cutover or args.start_local or code not in transient:
                    raise
                print(f'RETRY READ_ONLY_POSTGRES_PREFLIGHT_AFTER {code}', flush=True)
                import time
                time.sleep(1)
                installed, native_connections = stage_database(password, False, beam_plan, stored_plan)
            with preview.connect("postgres", password) as conn:
                provider_active = catalog_provider_active(conn)
                blockers = {}
                report_cutover_blockers(conn)
                if args.dry_run or args.apply or args.verify or args.cutover:
                    blockers = report_cutover_readiness(conn,publication_verified=publication_verified)
                if args.native_provider_trial:
                    pending = preview.scalar(conn, """SELECT count(*) FROM ca_studio.object_catalog
                        WHERE object_status='SHADOW_CATALOG_ONLY'
                          AND object_type IN ('DATASET','PIPELINE','CHART','SCHEDULE')""")
                    print(f"POSTGRES_PROVIDER_TRIAL_SHADOW_OBJECTS_EXCLUDED {pending}", flush=True)
            if args.pipeline_drafts_trial:
                with preview.connect("postgres", password) as conn:
                    if not pipeline_drafts_installed(conn):
                        preview.halt("PIPELINE_DRAFT_GATEWAY_REQUIRES_APPLY")
                    if not snapshot_installed(conn, 'pipeline'):
                        preview.halt("PIPELINE_SNAPSHOT_GATEWAY_REQUIRES_APPLY")
                    if args.pipeline_direct_trial and not pipeline_pdp_installed(conn):
                        preview.halt("PIPELINE_PDP_GATEWAY_REQUIRES_APPLY")
                    if args.pipeline_direct_trial and not (stored_ingest_installed(conn) and stored_chart_installed(conn)):
                        preview.halt("STORED_INGEST_GATEWAY_REQUIRES_APPLY")
            if args.dashboard_drafts_trial:
                with preview.connect("postgres", password) as conn:
                    if not dashboard_draft_installed(conn):
                        preview.halt("DASHBOARD_DRAFT_GATEWAY_REQUIRES_APPLY")
                    if not dashboard_publication_installed(conn):
                        preview.halt("DASHBOARD_PUBLICATION_GATEWAY_REQUIRES_APPLY")
            if args.connections_trial and native_connections != 5:
                preview.halt("NATIVE_CONNECTIONS_GATEWAY_REQUIRES_APPLY")
            if args.connections_trial:
                with preview.connect("postgres", password) as conn:
                    if not dataset_management_installed(conn):
                        preview.halt("DATASET_MANAGEMENT_GATEWAY_REQUIRES_APPLY")
                    if not snapshot_installed(conn, 'dataset'):
                        preview.halt("DATASET_SNAPSHOT_GATEWAY_REQUIRES_APPLY")
                    for component, (_, signature) in DATASET_GATEWAYS.items():
                        if not dataset_gateway_installed(conn, component, signature):
                            preview.halt(f"{component.upper()}_GATEWAY_REQUIRES_APPLY")
            if args.scheduler_trial:
                with preview.connect("postgres", password) as conn:
                    if not stored_schedule_installed(conn):
                        preview.halt("STORED_SCHEDULE_GATEWAY_REQUIRES_APPLY")
                    if not snapshot_installed(conn, 'schedule'):
                        preview.halt("SCHEDULE_SNAPSHOT_GATEWAY_REQUIRES_APPLY")
            if args.connections_trial and preview.key_read(preview.CONNECTION_VAULT_KEY_FILE) is None:
                preview.halt("NATIVE_CONNECTIONS_VAULT_KEY_MISSING")
            print(f"PASS MAIN_PREFLIGHT ownership_gateway_installed={installed}", flush=True)
            if args.cutover and not provider_active:
                plan = catalog_rehearsal(password,run_isolated_postgres)
                verify_beam_handoff_status(password)
            if args.verify:
                verify_pipeline_definitions(password)
                verify_staged_job_definitions(password)
                if not app_password:
                    app_password = secret_or_prompt("CORE_IDENTITY_PG_PASSWORD", "PostgreSQL application password: ")
                with preview.connect("postgres", password) as conn:
                    row = conn.execute("""
                        SELECT u.user_id::text AS actor
                        FROM ca_identity.user_account u
                        JOIN ca_identity.user_group_member m ON m.user_id=u.user_id
                        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
                        JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id
                        WHERE u.is_active AND NOT u.is_locked AND EXISTS (
                            SELECT 1 FROM ca_identity.user_group_member mm
                            JOIN ca_identity.user_group gg ON gg.group_id=mm.group_id AND gg.is_active
                            JOIN ca_identity.group_menu_access ga ON ga.group_id=gg.group_id AND ga.can_view
                            JOIN ca_identity.menu mn ON mn.menu_id=ga.menu_id AND mn.is_active
                            WHERE mm.user_id=u.user_id AND mn.menu_code='DATA_STUDIO')
                        ORDER BY u.user_id LIMIT 1
                    """).fetchone()
                    expected_counts = {record["object_type"]: record["total"] for record in conn.execute("""
                        SELECT object_type,count(*) AS total FROM ca_studio.object_catalog GROUP BY object_type
                    """)}
                if row is None:
                    preview.halt("NO_ACTIVE_STUDIO_ADMIN_FOR_READ_PARITY")
                if app_password:
                    try:
                        with preview.connect(preview.APP_ROLE, app_password) as conn:
                            preview.app_checks(conn, row["actor"], preview.key_read(), expected_counts=expected_counts)
                    except OperationalError:
                        preview.halt('MAIN_APPLICATION_LOGIN_FAILED')
                    print("PASS MAIN_APPLICATION_LOGIN", flush=True)
                else:
                    with preview.connect("postgres", password) as conn:
                        conn.execute("SET SESSION AUTHORIZATION coreanalytics_app")
                        preview.app_checks(conn, row["actor"], preview.key_read(), expected_counts=expected_counts)
                    print("PASS MAIN_READ_PARITY_VIA_APP_ROLE_IN_ADMIN_SESSION", flush=True)
                    print("SKIP MAIN_APPLICATION_LOGIN_PASSWORD_NOT_SUPPLIED", flush=True)
            if args.cutover:
                if provider_active:
                    print('PASS CUTOVER_POSTGRES_PROVIDER_ALREADY_ACTIVE',flush=True)
                else:
                    if failed or blockers or not publication_verified:
                        preview.halt('CUTOVER_MANDATORY_GATES_INCOMPLETE')
                    if not app_password:
                        preview.halt('CUTOVER_MAIN_APPLICATION_LOGIN_REQUIRED')
                    if args.commit_cutover:
                        worker_password = tested_worker_password()
                        if not worker_password:
                            worker_password = secret_or_prompt("C1_PIPELINE_WORKER_PASSWORD", 'PostgreSQL pipeline worker password: ')
                        verify_worker_authentication(worker_password)
                        verify_fresh_beam_checkpoint(password)
                        print(f'READY CUTOVER_PLAN objects={len(plan)} schedules_to_keep_paused=7',flush=True)
                        require_operator_confirmation('ACTIVATE POSTGRESQL DATA STUDIO')
                        activate_catalog_provider(password,plan)
                        startup_provider_active = True
                    else:
                        print('READY CUTOVER_PREFLIGHT; activation requires --commit-cutover',flush=True)
        except Exception as exc:
            code = database_error_code(exc)
            print(f'BLOCKED stage_database {code}; no cutover requested; transaction closed if open', flush=True)
            failed = True
    if args.start_local and not failed:
        app_password = app_password or secret_or_prompt("CORE_IDENTITY_PG_PASSWORD", "PostgreSQL application password: ")
        if not app_password:
            preview.halt("APP_PASSWORD_REQUIRED")
        if args.pipeline_worker_trial:
            worker_password = worker_password or tested_worker_password()
            if not worker_password:
                worker_password = secret_or_prompt("C1_PIPELINE_WORKER_PASSWORD", 'PostgreSQL pipeline worker password: ')
            if not worker_password:
                preview.halt('PIPELINE_WORKER_PASSWORD_REQUIRED')
        with preview.connect('postgres',password) as session:
            if not preview.scalar(session,'SELECT pg_try_advisory_lock_shared(%s)',(SESSION_LOCK,)):
                preview.halt('CATALOG_HANDOFF_LOCAL_TRANSITION_RUNNING')
            if catalog_provider_active(session)!=startup_provider_active:
                preview.halt('CATALOG_PROVIDER_CHANGED_RESTART_REQUIRED')
            session.commit()  # The session-level lock is held until local processes stop.
            preview.start_local(app_password, native_access=installed, native_connections=args.connections_trial,
                                native_sql_ips=args.allow_sql_host, native_sql_cert_ips=args.allow_untrusted_sql_cert,
                                native_postgres_tls=args.postgres_tls,
                                native_typesense_endpoints=args.allow_typesense_host, native_typesense_http=args.allow_typesense_http,
                                pipeline_drafts=args.pipeline_drafts_trial, pipeline_worker_password=worker_password,
                                pipeline_direct=args.pipeline_direct_trial, scheduler_trial=args.scheduler_trial,
                                dashboard_drafts=args.dashboard_drafts_trial,
                                native_provider_trial=args.native_provider_trial)
    return 2 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (preview.Blocked, KeyboardInterrupt) as exc:
        print(str(exc) or "STOPPED_LOCAL_TRIAL", flush=True)
        sys.exit(2)
