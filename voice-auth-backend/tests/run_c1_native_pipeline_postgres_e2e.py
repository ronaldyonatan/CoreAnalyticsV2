"""Execute one synthetic local Spark job against an isolated PostgreSQL database.

The caller supplies C1_STUDIO_MAIN_ADMIN_PASSWORD through its environment.
All data, grants, and worker output belong to a fresh temporary database.
"""
import json
import os
import subprocess
import sys
from pathlib import Path
import secrets
import tempfile
import uuid
from unittest.mock import patch

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from app.services.studio_native_pipeline_dispatcher import native_dispatcher
from app.services.studio_native_pipeline_worker_main import check_privileges
from tests.test_studio_pipelines import document

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from c1_studio_native_worker_provision import create_worker
SUFFIX = uuid.uuid4().hex
DATABASE = "c1_pipeline_test_" + SUFFIX
WORKER_ROLE = "c1_worker_test_" + SUFFIX
WORKER_PASSWORD = secrets.token_urlsafe(32)
ADMIN_PASSWORD = os.environ["C1_STUDIO_MAIN_ADMIN_PASSWORD"]
OPTIONS = dict(host="127.0.0.1", port=5433, user="postgres", password=ADMIN_PASSWORD, connect_timeout=6)


def admin(dbname, **kwargs):
    return psycopg.connect(dbname=dbname, **OPTIONS, **kwargs)


def run():
    created = False
    role_created = False
    try:
        with admin("postgres", autocommit=True) as connection:
            connection.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(DATABASE)))
            created = True
        with admin(DATABASE) as connection:
            connection.execute("""
                CREATE SCHEMA ca_studio;
                CREATE SCHEMA ca_studio_preview;
                CREATE SCHEMA ca_identity;
                CREATE TABLE ca_studio_preview.signing_secret (secret bytea);
                CREATE TABLE ca_studio.connection_vault (id uuid);
                CREATE TABLE ca_identity.user_account (user_id uuid PRIMARY KEY, is_active boolean, is_locked boolean);
                CREATE TABLE ca_identity.user_group (group_id uuid PRIMARY KEY, is_active boolean);
                CREATE TABLE ca_identity.user_group_member (user_id uuid, group_id uuid);
                CREATE TABLE ca_identity.group_menu_access (group_id uuid, menu_id uuid, can_view boolean);
                CREATE TABLE ca_identity.menu (menu_id uuid, menu_code text, is_active boolean);
                CREATE TABLE ca_studio.object_catalog (object_type text, object_id uuid);
                CREATE TABLE ca_studio.object_owner (object_type text, object_id uuid, owner_user_id uuid);
                CREATE TABLE ca_studio.object_share (object_type text, object_id uuid, principal_type text, principal_id uuid, access_role text);
                CREATE TABLE ca_studio.object_admin_group (group_id uuid);
                CREATE TABLE ca_studio.object_document (
                    object_type varchar(16),object_id uuid,version integer,document jsonb,
                    PRIMARY KEY(object_type,object_id,version)
                );
                CREATE TABLE ca_studio.job_run (
                    run_id uuid PRIMARY KEY,object_type varchar(16) NOT NULL,object_id uuid NOT NULL,
                    requested_by uuid NOT NULL,run_status varchar(20) NOT NULL,request_id uuid,
                    result_manifest jsonb,submitted_at timestamptz NOT NULL DEFAULT now(),
                    started_at timestamptz,finished_at timestamptz
                );
            """)
            connection.execute((ROOT / "voice-auth-backend/migrations/050_c1_native_pipeline_job_queue.sql").read_text())
            connection.execute((ROOT / "voice-auth-backend/migrations/054_c1_pipeline_worker_authorize.sql").read_text())
            create_worker(connection, WORKER_ROLE, WORKER_PASSWORD, DATABASE)
            role_created = True
            actor, pipeline_id, run_id, worker_id = (uuid.uuid4() for _ in range(4))
            group_id, menu_id = uuid.uuid4(), uuid.uuid4()
            connection.execute("INSERT INTO ca_identity.user_account VALUES (%s,true,false)", (actor,))
            connection.execute("INSERT INTO ca_identity.user_group VALUES (%s,true)", (group_id,))
            connection.execute("INSERT INTO ca_identity.user_group_member VALUES (%s,%s)", (actor, group_id))
            connection.execute("INSERT INTO ca_identity.menu VALUES (%s,'DATA_STUDIO',true)", (menu_id,))
            connection.execute("INSERT INTO ca_identity.group_menu_access VALUES (%s,%s,true)", (group_id, menu_id))
            connection.execute("INSERT INTO ca_studio.object_catalog VALUES ('PIPELINE',%s)", (pipeline_id,))
            connection.execute("INSERT INTO ca_studio.object_owner VALUES ('PIPELINE',%s,%s)", (pipeline_id, actor))
            connection.execute("INSERT INTO ca_studio.object_document VALUES('PIPELINE',%s,1,%s)",
                               (pipeline_id, Jsonb({"definition_state": "NATIVE_EXECUTABLE", "definition": document()})))
            connection.execute("""
                INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,pipeline_version)
                VALUES (%s,'PIPELINE',%s,%s,'QUEUED',1)
            """, (run_id, pipeline_id, actor))
            assert not connection.execute("""
                SELECT has_table_privilege(%s,'ca_studio.job_run','SELECT,INSERT,UPDATE,DELETE')
            """, (WORKER_ROLE,)).fetchone()[0]
            assert not connection.execute("""
                SELECT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_claim(uuid,integer)','EXECUTE')
            """).fetchone()[0]

        def worker_connection():
            return psycopg.connect(dbname=DATABASE,host='127.0.0.1',port=5433,user=WORKER_ROLE,
                                   password=WORKER_PASSWORD,connect_timeout=6)

        with worker_connection() as connection:
            check_privileges(connection, expected_database=DATABASE, expected_role=WORKER_ROLE)

        with tempfile.TemporaryDirectory(prefix="c1-postgres-spark-") as directory:
            environment = {
                "STUDIO_BATCH_DRIVER_MODE": "local",
                "STUDIO_BATCH_LOCAL_PYTHON": str(ROOT / "data-studio-worker/.venv/bin/python"),
                "STUDIO_BATCH_LOCAL_SCRIPT": str(ROOT / "data-studio-worker/run_batch.py"),
                "STUDIO_SPARK_MASTER": "local[2]",
                "STUDIO_BATCH_STORAGE_ROOT": directory,
                "JAVA_HOME": "/opt/homebrew/opt/openjdk@17",
            }
            dispatcher = native_dispatcher(worker_connection, directory, timeout=120, heartbeat_seconds=1)
            dispatcher.worker_id = str(worker_id)
            with patch.dict(os.environ, environment):
                assert dispatcher.once()
            with admin(DATABASE) as connection:
                result = connection.execute(
                    "SELECT run_status,result_manifest,worker_id FROM ca_studio.job_run WHERE run_id=%s", (run_id,)
                ).fetchone()
                assert result[0] == "SUCCEEDED" and result[2] is None
                assert result[1]["outputs"][0]["row_count"] == 1
                output = connection.execute("""
                    SELECT output_version_id,output_node_id,output_name,row_count,schema_json,storage_path
                    FROM ca_studio.pipeline_output WHERE run_id=%s
                """, (run_id,)).fetchone()
                assert output is not None and output[1:4] == ("out", "Result", 1)
                assert output[4]["type"] == "struct" and output[5] == f"{run_id}/output-0"
                assert not connection.execute("""
                    SELECT has_table_privilege(%s,'ca_studio.pipeline_output','SELECT,INSERT,UPDATE,DELETE')
                """, (WORKER_ROLE,)).fetchone()[0]
            output = Path(directory) / str(run_id) / "output-0"
            assert output.is_dir()
            subprocess.run(
                [str(ROOT / "data-studio-worker/.venv/bin/python"), "-c",
                 "import pyarrow.parquet as pq,sys; t=pq.read_table(sys.argv[1]); "
                 "assert t.column_names == ['A'] and t.to_pylist() == [{'A':'x'}]", str(output)],
                check=True, timeout=30,
            )
            print("PASS PostgreSQL claim, native dispatcher, Spark, Parquet and output catalog registration")
    finally:
        if created or role_created:
            with admin("postgres", autocommit=True) as connection:
                if created:
                    connection.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(DATABASE)))
                if role_created:
                    connection.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(WORKER_ROLE)))


if __name__ == "__main__":
    run()
