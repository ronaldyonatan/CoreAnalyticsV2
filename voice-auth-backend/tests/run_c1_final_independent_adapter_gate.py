"""Clean Staging C1 five-method adapter test with a REAL restricted PostgreSQL LOGIN.

Only local 127.0.0.1:5433 and exact coreanalytics_c1_migration_test.
IMPORTANT: Unlike single-transaction tests, this script temporarily COMMITS
isolated test fixtures, role grants, and GROUP_MANAGEMENT activation so separate
adapter connections can authenticate. Finally it cleans all test changes.
If interrupted: rerun using --recover-only. Never deploy as an application route.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import secrets
import sys
from pathlib import Path
from unittest.mock import patch

DB = "coreanalytics_c1_migration_test"
TABLES = (
    "activity_event", "e7a2_voice_profile_candidate", "e7a2_voice_sample_candidate",
    "group_menu_access", "login_event", "menu", "password_reset_token",
    "user_account", "user_group", "user_group_member", "user_session",
    "voice_auth_event", "voice_profile", "voice_sample",
)
EXPECTED = {"user_account": 9, "user_group": 4, "menu": 11,
            "user_group_member": 4, "group_menu_access": 19}
JOURNAL = Path(__file__).resolve().parents[1] / "c1_private_review" / "c1_final_independent_adapter_recovery.json"


def say(status, **fields):
    print(json.dumps({"status": status, **fields}, indent=2, default=str))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5433)
    parser.add_argument("--user", default="postgres")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--cleanup-on-exit", action="store_true",
                      help="Run independent adapter methods; compensate committed test changes")
    mode.add_argument("--recover-only", action="store_true", help="Clean up a previous interrupted test")
    args = parser.parse_args()
    if (args.host, args.port, args.user) != ("127.0.0.1", 5433, "postgres"):
        parser.error("STOP: exact local host 127.0.0.1, port 5433, admin postgres required")

    import psycopg
    from psycopg import sql
    from psycopg.rows import dict_row
    password = getpass.getpass("PostgreSQL CLEAN STAGING administrator password: ")

    def connect(**kw):
        return psycopg.connect(host=args.host, port=args.port, dbname=DB,
                               connect_timeout=5, row_factory=dict_row, **kw)

    def counts(c):
        return {t: c.execute(sql.SQL("SELECT count(*) AS n FROM ca_identity.{}")
                             .format(sql.Identifier(t))).fetchone()["n"] for t in TABLES}

    def baseline_gate(c):
        ident = c.execute("SELECT current_database() AS db, current_user AS role").fetchone()
        if ident != {"db": DB, "role": "postgres"}:
            raise RuntimeError("STOP_WRONG_DB_OR_ADMIN")
        if not c.execute("SELECT rolsuper FROM pg_roles WHERE rolname=current_user").fetchone()["rolsuper"]:
            raise RuntimeError("STOP_NOT_ADMIN")
        baseline = counts(c)
        if any(baseline[t] != EXPECTED.get(t, 0) for t in TABLES):
            raise RuntimeError("STOP_BASELINE_COUNT_MISMATCH: " + json.dumps(baseline))
        if c.execute("SELECT count(*) AS n FROM ca_identity.user_account WHERE is_active OR password_hash IS NOT NULL").fetchone()["n"]:
            raise RuntimeError("STOP_IMPORTED_ACCOUNT_ACTIVE_OR_HAS_HASH")
        if c.execute("SELECT count(*) AS n FROM ca_identity.group_menu_access WHERE can_create OR can_edit OR can_delete").fetchone()["n"]:
            raise RuntimeError("STOP_IMPORTED_CRUD_GRANT")
        rows = c.execute("SELECT menu_id::text AS menu_id, is_active FROM ca_identity.menu WHERE menu_code='GROUP_MANAGEMENT'").fetchall()
        if len(rows) != 1 or rows[0]["is_active"] is not False:
            raise RuntimeError("STOP_GROUP_MANAGEMENT_MENU_EXPECTED_INACTIVE")
        enabled_triggers = c.execute("""SELECT count(*) AS n FROM pg_trigger t
            JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='ca_identity' AND t.tgname IN
            ('trg_c1_auth_write_barrier','trg_c1_auth_truncate_barrier')
            AND NOT t.tgisinternal AND t.tgenabled<>'D'""").fetchone()["n"]
        if enabled_triggers != 8:
            raise RuntimeError("STOP_EIGHT_TRIGGERS_NOT_ENABLED")
        c.rollback()
        return baseline, rows[0]["menu_id"]

    def remove_fixture(admin, doc):
        """Only delete UUID-scoped C1 test artifacts named in our journal."""
        role = doc["role"]
        tag = doc["tag"]
        if not role.startswith("c1fia_") or not tag or len(tag) != 16:
            raise RuntimeError("STOP_UNEXPECTED_RECOVERY_IDENTIFIERS")
        aid, tid, sid, gid, mid = (doc[k] for k in ("actor", "target", "session", "admin_group", "menu"))
        try:
            # Verify exact fixture identities before performing any deletion.
            actor = admin.execute("SELECT username FROM ca_identity.user_account WHERE user_id=%s::uuid", (aid,)).fetchone()
            target = admin.execute("SELECT username FROM ca_identity.user_account WHERE user_id=%s::uuid", (tid,)).fetchone()
            group = admin.execute("SELECT group_code FROM ca_identity.user_group WHERE group_id=%s::uuid", (gid,)).fetchone()
            menu = admin.execute("SELECT menu_code FROM ca_identity.menu WHERE menu_id=%s::uuid", (mid,)).fetchone()
            if actor and actor["username"] != "c1_fia_actor_" + tag:
                raise RuntimeError("STOP_RECOVERY_ACTOR_IDENTITY_MISMATCH")
            if target and target["username"] != "c1_fia_target_" + tag:
                raise RuntimeError("STOP_RECOVERY_TARGET_IDENTITY_MISMATCH")
            if group and group["group_code"] != "C1_FIA_ADMIN_" + tag.upper():
                raise RuntimeError("STOP_RECOVERY_GROUP_IDENTITY_MISMATCH")
            if not menu or menu["menu_code"] != "GROUP_MANAGEMENT":
                raise RuntimeError("STOP_RECOVERY_MENU_IDENTITY_MISMATCH")
            # Delete all audit produced by the temporary actor, and only exact test IDs.
            admin.execute("DELETE FROM ca_identity.activity_event WHERE user_id=%s::uuid", (aid,))
            admin.execute("DELETE FROM ca_identity.group_menu_access WHERE group_id=%s::uuid", (gid,))
            admin.execute("DELETE FROM ca_identity.user_group_member WHERE user_id IN (%s::uuid,%s::uuid)", (aid, tid))
            admin.execute("DELETE FROM ca_identity.user_group_member WHERE group_id=%s::uuid", (gid,))
            admin.execute("DELETE FROM ca_identity.user_session WHERE session_id=%s::uuid AND user_id=%s::uuid", (sid, aid))
            # Created groups have a unique prefix; protect against deleting non-test groups.
            admin.execute("""DELETE FROM ca_identity.group_menu_access a USING ca_identity.user_group g
                WHERE a.group_id=g.group_id AND g.group_code LIKE %s""", ("C1_FIA_NEW_" + tag.upper() + "%",))
            admin.execute("""DELETE FROM ca_identity.user_group_member x USING ca_identity.user_group g
                WHERE x.group_id=g.group_id AND g.group_code LIKE %s""", ("C1_FIA_NEW_" + tag.upper() + "%",))
            admin.execute("DELETE FROM ca_identity.user_group WHERE group_code LIKE %s", ("C1_FIA_NEW_" + tag.upper() + "%",))
            admin.execute("DELETE FROM ca_identity.user_group WHERE group_id=%s::uuid", (gid,))
            admin.execute("DELETE FROM ca_identity.user_account WHERE user_id IN (%s::uuid,%s::uuid)", (aid,tid))
            admin.execute("UPDATE ca_identity.menu SET is_active=FALSE WHERE menu_id=%s::uuid", (mid,))
            # Removing the role's grants and role requires the SAME database used to GRANT.
            admin.execute(sql.SQL("DROP OWNED BY {} RESTRICT").format(sql.Identifier(role)))
            admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))
            admin.commit()
        except Exception:
            admin.rollback()
            raise

    def validate_after(admin, baseline, doc):
        observed = counts(admin)
        role_exists = admin.execute("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=%s) AS ok", (doc["role"],)).fetchone()["ok"]
        menu_status = admin.execute("SELECT is_active FROM ca_identity.menu WHERE menu_id=%s::uuid", (doc["menu"],)).fetchone()["is_active"]
        actor_count = admin.execute("SELECT count(*) AS n FROM ca_identity.user_account WHERE username LIKE %s", ("c1_fia_%"+doc["tag"],)).fetchone()["n"]
        imported_state = admin.execute("SELECT count(*) AS n FROM ca_identity.user_account WHERE is_active OR password_hash IS NOT NULL").fetchone()["n"]
        crud_count = admin.execute("SELECT count(*) AS n FROM ca_identity.group_menu_access WHERE can_create OR can_edit OR can_delete").fetchone()["n"]
        admin.rollback()
        return observed == baseline and not role_exists and menu_status is False and actor_count == 0 and imported_state == 0 and crud_count == 0

    admin = connect(user="postgres", password=password)
    doc = None
    success = False
    error = None
    cleanup_ok = False
    checks = []
    try:
        if JOURNAL.exists():
            doc = json.loads(JOURNAL.read_text())
            if doc.get("database") != DB or doc.get("host") != "127.0.0.1" or doc.get("port") != 5433:
                raise RuntimeError("STOP_RECOVERY_JOURNAL_TARGET_INVALID")
            if not args.recover_only:
                raise RuntimeError("STOP_PENDING_RECOVERY: use --recover-only; no new test initiated")
            print("RECOVERY: cleaning only the prior test fixture from journal")
            remove_fixture(admin, doc)
            baseline = doc["baseline"]
            cleanup_ok = validate_after(admin, baseline, doc)
            if cleanup_ok:
                JOURNAL.unlink()
                say("PASS_C1_FINAL_INDEPENDENT_ADAPTER_RECOVERY", temporary_role_removed=True,
                    baseline_restored=True, cutover_allowed=False)
                return 0
            raise RuntimeError("RECOVERY_VERIFICATION_FAILED")
        if args.recover_only:
            say("PASS_C1_FINAL_NO_RECOVERY_PENDING", journal_absent=True)
            return 0

        baseline, menu_id = baseline_gate(admin)
        print("PASS: staging baseline + 8 security triggers + menu inactive")
        tag = secrets.token_hex(8)
        role = "c1fia_" + tag
        role_password = secrets.token_urlsafe(36)
        token = secrets.token_urlsafe(48)
        token_hash = hashlib.sha256(token.encode("ascii")).hexdigest()
        # Atomic creation: role and fixture are committed together only after the
        # journal is on disk, permitting recovery even after a hard kill.
        admin.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT")
                      .format(sql.Identifier(role), sql.Literal(role_password)))
        admin.execute(sql.SQL("GRANT USAGE ON SCHEMA ca_identity TO {}").format(sql.Identifier(role)))
        for grant in (
            "SELECT ON ca_identity.user_account, ca_identity.user_session, ca_identity.user_group, ca_identity.user_group_member, ca_identity.group_menu_access, ca_identity.menu, ca_identity.activity_event",
            "UPDATE (updated_at) ON ca_identity.user_account",
            "UPDATE (last_activity_at) ON ca_identity.user_session",
            "INSERT, UPDATE ON ca_identity.user_group",
            "INSERT, DELETE ON ca_identity.user_group_member",
            "INSERT, UPDATE, DELETE ON ca_identity.group_menu_access",
            "INSERT ON ca_identity.activity_event",
        ):
            admin.execute(sql.SQL("GRANT " + grant + " TO {}").format(sql.Identifier(role)))
        actor = admin.execute("""INSERT INTO ca_identity.user_account(username, display_name, is_active, is_locked)
            VALUES (%s,'Independent adapter temporary actor',TRUE,FALSE) RETURNING user_id::text AS id""",
            ("c1_fia_actor_"+tag,)).fetchone()["id"]
        target = admin.execute("""INSERT INTO ca_identity.user_account(username, display_name, is_active, is_locked)
            VALUES (%s,'Independent adapter temporary target',TRUE,FALSE) RETURNING user_id::text AS id""",
            ("c1_fia_target_"+tag,)).fetchone()["id"]
        session = admin.execute("""INSERT INTO ca_identity.user_session(user_id, session_token_hash, auth_method, expires_at)
            VALUES (%s::uuid,%s,'PASSWORD', (clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + interval '30 minutes')
            RETURNING session_id::text AS id""", (actor, token_hash)).fetchone()["id"]
        group = admin.execute("""INSERT INTO ca_identity.user_group(group_code,group_name)
            VALUES (%s,'C1 temporary admin group') RETURNING group_id::text AS id""",
            ("C1_FIA_ADMIN_"+tag.upper(),)).fetchone()["id"]
        admin.execute("UPDATE ca_identity.menu SET is_active=TRUE WHERE menu_id=%s::uuid", (menu_id,))
        admin.execute("INSERT INTO ca_identity.user_group_member(user_id,group_id) VALUES (%s::uuid,%s::uuid)", (actor,group))
        admin.execute("""INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_edit)
            VALUES (%s::uuid,%s::uuid,TRUE,TRUE)""", (group,menu_id))
        doc = {"database": DB, "host": "127.0.0.1", "port": 5433,
               "role":role, "tag":tag, "actor":actor, "target":target,
               "session":session, "admin_group":group, "menu":menu_id, "baseline":baseline}
        JOURNAL.parent.mkdir(parents=True, exist_ok=True)
        with JOURNAL.open("x") as f:
            os.fchmod(f.fileno(), 0o600)
            json.dump(doc, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        admin.commit()
        print("PASS: isolated fixture + restricted LOGIN role committed (cleanup required)")

        # The actual connection factory must authenticate freshly for each method.
        from app.services import management_pg_group_candidate as candidate
        from app.services.management_pg_group_test_session_verifier import verify_pg_test_session
        from app.services.management_pg_group_read_candidate import can_read_group_management
        env = {
            "CORE_C1_GROUP_CANDIDATE":"YES_LOCAL_TEST_ONLY",
            "CORE_C1_GROUP_PG_HOST":"127.0.0.1",
            "CORE_C1_GROUP_PG_PORT":"5433",
            "CORE_C1_GROUP_PG_DATABASE":DB,
            "CORE_C1_GROUP_PG_USER":role,
            "CORE_C1_GROUP_PG_PASSWORD":role_password,
        }
        with patch.dict(os.environ, env):
            with candidate._connection() as c:
                who = c.execute("SELECT current_user AS role, session_user AS session_role").fetchone()
                assert who == {"role":role,"session_role":role}
                assert not c.execute("SELECT rolsuper FROM pg_roles WHERE rolname=current_user").fetchone()["rolsuper"]
                assert not c.execute("SELECT has_table_privilege(current_user,'ca_identity.menu','UPDATE') AS b").fetchone()["b"]
                assert not c.execute("SELECT has_table_privilege(current_user,'ca_identity.user_group','DELETE') AS b").fetchone()["b"]
            checks.append("independent_non_superuser_login")
            identity = verify_pg_test_session("pg." + token)
            assert identity and identity["database"] == DB
            assert identity["user_id"] == actor and identity["session_id"] == session
            assert verify_pg_test_session("pg." + "A" * 64) is None
            assert can_read_group_management(actor,session)
            checks.append("real_session_and_read_permission")
            adapter = candidate.GroupCandidatePgAdapter()
            new_code = "C1_FIA_NEW_" + tag.upper()
            result = adapter.create_group(group_code=new_code, group_name="C1 independent adapter created",
                                          actor_id=actor, session_id=session)
            assert result["data"][0]["code"] == "GROUP_CREATED", result
            created_group = result["data"][0]["group_id"]
            checks.append("create_group")
            result = adapter.update_group(group_id=created_group, group_name="C1 independent adapter updated",
                                          description="temporary", actor_id=actor,session_id=session)
            assert result["data"][0]["code"] == "GROUP_UPDATED", result
            checks.append("update_group")
            result = adapter.set_group_active(group_id=created_group,is_active=False,
                                              actor_id=actor,session_id=session)
            assert result["data"][0]["code"] == "GROUP_STATUS_UPDATED", result
            checks.append("set_group_active")
            result = adapter.save_user_groups(user_id=target,group_ids=[created_group],
                                              actor_id=actor,session_id=session)
            assert result["data"][0]["code"] == "USER_GROUP_SAVED", result
            checks.append("save_user_groups")
            result = adapter.save_group_menus(group_id=created_group,menu_ids=[menu_id],
                                              actor_id=actor,session_id=session)
            assert result["data"][0]["code"] == "GROUP_MENU_SAVED", result
            checks.append("save_group_menus")
            with candidate._connection() as c:
                audit = c.execute("SELECT count(*) AS n FROM ca_identity.activity_event WHERE user_id=%s::uuid AND session_id=%s::uuid AND module='GROUP_MANAGEMENT'",(actor,session)).fetchone()["n"]
                assert audit == 5, audit
                assert candidate._permission(c, actor)
                checks.append("five_committed_audit_rows")
                # Prohibited DML must fail under a separate independent LOGIN.
                c.execute("SAVEPOINT forbidden_probe")
                try:
                    c.execute("UPDATE ca_identity.menu SET menu_name=menu_name WHERE menu_id=%s::uuid",(menu_id,))
                except psycopg.errors.InsufficientPrivilege:
                    c.execute("ROLLBACK TO SAVEPOINT forbidden_probe")
                    checks.append("forbidden_menu_write_denied")
                else:
                    raise RuntimeError("STOP_FORBIDDEN_MENU_WRITE_ALLOWED")
        success = True
        print("PASS: independent adapter 5/5 + session + READ + audit + privilege denial")
    except Exception as exc:
        error = exc
        print("TEST_ERROR:", type(exc).__name__, str(exc), file=sys.stderr)
    finally:
        try:
            if doc and JOURNAL.exists():
                admin.rollback()
                role_committed = admin.execute(
                    "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=%s) AS yes",
                    (doc["role"],)).fetchone()["yes"]
                admin.rollback()
                if role_committed:
                    remove_fixture(admin, doc)
                # If the fixture transaction never committed, nothing needs removing.
                cleanup_ok = validate_after(admin, doc["baseline"], doc)
                if cleanup_ok:
                    JOURNAL.unlink()
                    print("PASS: all committed test fixture records and global role removed")
                else:
                    print("CRITICAL: baseline/role verification failed; recovery journal kept", file=sys.stderr)
        except Exception as cleanup_error:
            print("CRITICAL_CLEANUP_FAILURE:", type(cleanup_error).__name__, str(cleanup_error), file=sys.stderr)
            if error is None:
                error = cleanup_error
        finally:
            admin.close()
    ok = success and error is None and cleanup_ok
    say("PASS_C1_FINAL_INDEPENDENT_ADAPTER_CLEANUP" if ok else "FAIL_C1_FINAL_INDEPENDENT_ADAPTER",
        database=DB, independent_native_write_methods_passed=all(x in checks for x in
        ("create_group","update_group","set_group_active","save_user_groups","save_group_menus")),
        checks_passed=checks, temporary_role_removed=cleanup_ok,
        staging_baseline_unchanged=cleanup_ok, real_browser_login_tested=False,
        committed_fixture_temporarily=True, production_modified=False,
        beam_modified=False, cutover_allowed=False,
        recovery_command="python -m tests.run_c1_final_independent_adapter_gate --recover-only" if not cleanup_ok else None,
        error_type=type(error).__name__ if error else None,
        error_message=str(error) if error else None)
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
