#!/usr/bin/env python3
"""Safe, additive C1 Data Studio foundation when ca_studio already exists empty.

Runs on macOS using Python, while Docker is used only to access/backup PostgreSQL.
Does not change source services, BEAM, Identity, or local frontend/backend processes.
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import hashlib
import json
import os
import secrets
import subprocess
from pathlib import Path

import c1_studio_native_foundation_one_pass as base

SQL_SHA256 = "5a59f724942d9e9fc863933f874a533d9a7b6ec1c2b7111b7a6e52447cda7c22"
OLD_GUARD = """    IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='ca_studio') THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_EXISTING_SCHEMA_REFUSED';
    END IF;"""
NEW_GUARD = """    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='ca_studio') THEN
        RAISE EXCEPTION 'C1_STUDIO_FOUNDATION_EXPECTED_EXISTING_SCHEMA';
    END IF;"""

# Any existing object in the namespace is a stop condition, including views,
# sequences, types, procedures, extensions, and default privilege definitions.
OBJECT_QUERIES = {
    "pg_class": "SELECT count(*) FROM pg_class WHERE relnamespace=%s",
    "pg_proc": "SELECT count(*) FROM pg_proc WHERE pronamespace=%s",
    "pg_type": "SELECT count(*) FROM pg_type WHERE typnamespace=%s",
    "pg_constraint": "SELECT count(*) FROM pg_constraint WHERE connamespace=%s",
    "pg_operator": "SELECT count(*) FROM pg_operator WHERE oprnamespace=%s",
    "pg_opclass": "SELECT count(*) FROM pg_opclass WHERE opcnamespace=%s",
    "pg_opfamily": "SELECT count(*) FROM pg_opfamily WHERE opfnamespace=%s",
    "pg_collation": "SELECT count(*) FROM pg_collation WHERE collnamespace=%s",
    "pg_conversion": "SELECT count(*) FROM pg_conversion WHERE connamespace=%s",
    "pg_ts_config": "SELECT count(*) FROM pg_ts_config WHERE cfgnamespace=%s",
    "pg_ts_dict": "SELECT count(*) FROM pg_ts_dict WHERE dictnamespace=%s",
    "pg_ts_parser": "SELECT count(*) FROM pg_ts_parser WHERE prsnamespace=%s",
    "pg_ts_template": "SELECT count(*) FROM pg_ts_template WHERE tmplnamespace=%s",
    "pg_default_acl": "SELECT count(*) FROM pg_default_acl WHERE defaclnamespace=%s",
    "pg_extension": "SELECT count(*) FROM pg_extension WHERE extnamespace=%s",
}


def stop(code: str, info: str = "") -> None:
    print(f"STOP_C1_STUDIO_EMPTY_SCHEMA: {code} {info}".strip(), flush=True)
    raise SystemExit(2)


def modified_sql() -> str:
    if not base.SQL.is_file():
        stop("SQL_036_MISSING")
    raw = base.SQL.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SQL_SHA256:
        stop("SQL_036_SOURCE_CHANGED", "Refusing to transform unknown migration")
    script = raw.decode("utf-8")
    if script.count(OLD_GUARD) != 1 or script.count("CREATE SCHEMA ca_studio;") != 1:
        stop("SQL_036_EXPECTED_MARKERS_MISSING")
    return (script.replace(OLD_GUARD, NEW_GUARD)
                  .replace("CREATE SCHEMA ca_studio;",
                           "-- Reuse verified existing empty ca_studio schema; no CREATE or DROP."))


def audit_schema(conn) -> dict:
    row = conn.execute("""SELECT n.oid, pg_get_userbyid(n.nspowner),
        has_schema_privilege('coreanalytics_app',n.oid,'USAGE'),
        has_schema_privilege('coreanalytics_app',n.oid,'CREATE')
        FROM pg_namespace n WHERE n.nspname='ca_studio'""").fetchone()
    if not row:
        stop("SCHEMA_ABSENT", "Use the original foundation runner only when absent")
    oid, owner, app_usage, app_create = row
    roles = conn.execute("""SELECT rolname, oid FROM pg_roles
                           WHERE rolname IN ('postgres','coreanalytics_app')""").fetchall()
    role_oids = {name: role_oid for name, role_oid in roles}
    if owner != "postgres" or not all(name in role_oids for name in ("postgres", "coreanalytics_app")):
        stop("UNEXPECTED_SCHEMA_OWNER", "The schema must be owned by postgres")
    if app_create:
        stop("APP_CREATE_PRIVILEGE_PRESENT", "Remove/resolve separately, not by this script")
    grants = conn.execute("""SELECT g.grantee, g.privilege_type
        FROM pg_namespace n,
        LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) AS g
        WHERE n.nspname='ca_studio'""").fetchall()
    unexpected_grants = []
    for grantee, privilege in grants:
        if grantee == role_oids["postgres"] and privilege in ("CREATE", "USAGE"):
            continue
        if grantee == role_oids["coreanalytics_app"] and privilege == "USAGE":
            continue
        unexpected_grants.append({"grantee": str(grantee), "privilege": privilege})
    if unexpected_grants:
        stop("UNEXPECTED_SCHEMA_GRANTS", "Existing grants will not be revoked or modified")
    object_counts = {}
    for label, sql in OBJECT_QUERIES.items():
        object_counts[label] = int(conn.execute(sql, (oid,)).fetchone()[0])
    if any(object_counts.values()):
        details = ",".join(f"{k}={v}" for k, v in object_counts.items() if v)
        stop("SCHEMA_HAS_OBJECTS", details)
    return {"schema_exists": True, "owner": owner,
            "app_usage_before": bool(app_usage), "app_create_before": bool(app_create),
            "objects_before": object_counts, "unexpected_grants": 0}


def check_prepared(conn, expected_identity_count: int) -> None:
    present = {r[0] for r in conn.execute(
        "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='ca_studio'").fetchall()}
    if present != base.TABLES:
        raise RuntimeError(f"EXPECTED_TABLES_13_GOT_{len(present)}")
    marker = conn.execute("""SELECT version,status FROM ca_studio.migration_control
                        WHERE component='c1_studio_native'""").fetchone()
    if marker != (1, "PREPARED"):
        raise RuntimeError("PREPARED_MARKER_MISMATCH")
    flags = conn.execute("""SELECT
        has_schema_privilege('coreanalytics_app','ca_studio','USAGE'),
        has_schema_privilege('coreanalytics_app','ca_studio','CREATE'),
        has_table_privilege('coreanalytics_app','ca_studio.object_catalog','SELECT'),
        has_table_privilege('coreanalytics_app','ca_studio.connection_vault','SELECT'),
        has_table_privilege('coreanalytics_app','ca_studio.object_document','INSERT'),
        has_table_privilege('coreanalytics_app','ca_studio.object_share','UPDATE')""").fetchone()
    if flags != (True, False, False, False, False, False):
        raise RuntimeError("APP_ROLE_MUST_REMAIN_FAIL_CLOSED")
    users_after = conn.execute("SELECT count(*) FROM ca_identity.user_account").fetchone()[0]
    if users_after != expected_identity_count:
        raise RuntimeError("IDENTITY_CHANGED_DURING_PREPARE")


def save_report(record: dict, path: Path) -> None:
    base.OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(base.OUT, 0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(record, f, indent=2)
        f.write("\n")


def backup_main(stamp: str, password: str) -> Path:
    """Make and validate a private custom-format full MAIN backup before DDL.

    Use the same authenticated Docker-to-PostgreSQL TCP path that previously
    succeeded in the C1 MAIN Identity runner. The container is only the
    existing PostgreSQL database; no application containers are started.
    """
    base.OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(base.OUT, 0o700)
    name = (f"coreanalytics_before_studio_foundation_{stamp}_"
            f"{secrets.token_hex(3)}.dump")
    dest = base.OUT / name
    check = subprocess.run(["docker", "inspect", "postgres-db"],
                           stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=False)
    if check.returncode:
        stop("BACKUP_DOCKER_POSTGRES_UNAVAILABLE", "postgres-db not accessible; NO DDL")

    # Credential never appears in process arguments, command text, log, or disk.
    shell = ("IFS= read -r PGPASSWORD; export PGPASSWORD; "
             "exec pg_dump -h 127.0.0.1 -p 5432 -U postgres "
             "-d coreanalytics --format=custom --no-owner")
    try:
        with dest.open("xb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            result = subprocess.run(
                ["docker", "exec", "-i", "postgres-db", "sh", "-c", shell],
                input=(password + "\n").encode("utf-8"), stdout=stream,
                stderr=subprocess.PIPE, timeout=1500, check=False,
            )
    except (OSError, subprocess.TimeoutExpired) as exc:
        dest.unlink(missing_ok=True)
        stop("BACKUP_EXECUTION_FAILED", type(exc).__name__ + "; NO DDL")

    if result.returncode or dest.stat().st_size < 1024:
        dest.unlink(missing_ok=True)
        detail = result.stderr.decode("utf-8", errors="replace")[-800:]
        detail = detail.replace(password, "[REDACTED]")
        stop("BACKUP_FAILED", f"exit={result.returncode}; {detail or 'empty/invalid archive'}; NO DDL")
    with dest.open("rb") as f:
        if f.read(5) != b"PGDMP":
            dest.unlink(missing_ok=True)
            stop("BACKUP_BAD_FORMAT", "Archive does not have PGDMP signature; NO DDL")

    # Read the archive catalogue via the existing DB container without
    # materializing the backup inside Docker or exposing its bytes in logs.
    try:
        with dest.open("rb") as src:
            verified = subprocess.run(
                ["docker", "exec", "-i", "postgres-db", "pg_restore", "--list"],
                stdin=src, stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE, timeout=300, check=False,
            )
    except (OSError, subprocess.TimeoutExpired) as exc:
        dest.unlink(missing_ok=True)
        stop("BACKUP_VERIFY_FAILED", type(exc).__name__ + "; NO DDL")
    if verified.returncode:
        dest.unlink(missing_ok=True)
        detail = verified.stderr.decode("utf-8", errors="replace")[-800:]
        detail = detail.replace(password, "[REDACTED]")
        stop("BACKUP_VERIFY_FAILED", f"pg_restore exit={verified.returncode}; {detail}; NO DDL")
    print(f"PASS_C1_STUDIO_MAIN_BACKUP: {dest} (private, do not upload)", flush=True)
    return dest


def main() -> int:
    parser = argparse.ArgumentParser(description="Reuse existing empty ca_studio in MAIN, backup and apply 036 atomically")
    parser.add_argument("--apply", action="store_true", help="Backup and apply after explicit confirmation")
    args = parser.parse_args()
    transformed_sql = modified_sql()  # Verify exact known original migration, without editing it.
    try:
        import psycopg
    except ImportError:
        stop("PSYCOPG_NOT_INSTALLED", "Use .venv-local-full")
    admin_pwd = getpass.getpass("Password PostgreSQL postgres (MAIN, localhost:5433): ")
    if not admin_pwd:
        stop("EMPTY_ADMIN_PASSWORD")
    try:
        conn = psycopg.connect(host="127.0.0.1", port=5433, dbname="coreanalytics",
                               user="postgres", password=admin_pwd, connect_timeout=8,
                               autocommit=True, options="-c statement_timeout=20000")
    except Exception:
        stop("CONNECTION_FAILED", "MAIN not changed")
    with conn:
        inv = base.inventory(conn)
        state = audit_schema(conn)
        print("PASS_C1_STUDIO_EMPTY_SCHEMA_PREFLIGHT")
        print(f"MAIN identity users={inv['identity_users']} ; ca_studio owner={state['owner']} ; existing objects=0")
        print("Planned: reuse existing empty schema; create 13 metadata tables; no BEAM import or provider switch")
        if not args.apply:
            print("NO_WRITES: run with --apply when ready")
            return 0
        choice = input("Type exactly PREPARE EMPTY CA_STUDIO MAIN to approve backup and DDL: ").strip()
        if choice != "PREPARE EMPTY CA_STUDIO MAIN":
            print("CANCELLED. NO DATABASE WRITES.")
            return 1
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        record = {"operation":"C1_REUSE_EXISTING_EMPTY_CA_STUDIO_MAIN",
                  "generated_utc":stamp,
                  "database":"coreanalytics",
                  "source_sql_sha256":SQL_SHA256,
                  "schema_state_before":state,
                  "identity_user_count_before":inv['identity_users'],
                  "provider_switched":False,
                  "beam_data_imported":False,
                  "app_metadata_write_enabled":False}
        backup = backup_main(stamp, admin_pwd)
        record["backup_file"] = backup.name  # No backup bytes in report.
        print("PASS_C1_STUDIO_MAIN_BACKUP")
        try:
            with conn.transaction():
                # Re-check inside transaction to catch changes since initial preflight.
                conn.execute("SELECT pg_advisory_xact_lock(hashtext('c1_studio_foundation_main'))")
                inv_now = base.inventory(conn)
                if inv_now["identity_users"] != inv["identity_users"]:
                    raise RuntimeError("IDENTITY_CHANGED_AFTER_BACKUP")
                audit_schema(conn)
                conn.execute(transformed_sql)
                check_prepared(conn, inv["identity_users"])
        except Exception as exc:
            record["result"] = "BLOCKED_ROLLBACK_EXPECTED"
            record["failure_type"] = type(exc).__name__
            record["failure_code"] = getattr(exc, "sqlstate", None)
            report_path = base.OUT / f"reuse_empty_schema_{stamp}_{secrets.token_hex(4)}.json"
            save_report(record, report_path)
            stop("TRANSACTION_FAILED", f"{type(exc).__name__}; rollback requested; report={report_path}")
        record["result"] = "PASS_PREPARED_ONLY"
        record["created_tables"] = sorted(base.TABLES)
        report_path = base.OUT / f"reuse_empty_schema_{stamp}_{secrets.token_hex(4)}.json"
        save_report(record, report_path)
        print("PASS_C1_STUDIO_NATIVE_FOUNDATION_PREPARED")
        print("PASS_C1_STUDIO_APP_ROLE_FAIL_CLOSED")
        print("REPORT:", report_path)
        print("BEAM and Data Studio WRITE fence unchanged. Do not enable native provider yet.")
        return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\nCANCELLED by user; no new operation started")
        raise SystemExit(130)
