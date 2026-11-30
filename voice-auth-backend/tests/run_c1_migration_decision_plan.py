#!/usr/bin/env python3
"""Prepare a conservative, offline C1 migration review plan from private reports.

No DB/API imports or calls. Never executes SQL, writes to BEAM, grants permissions,
or auto-approves any migration. Keep input and output files local and private.
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import stat
import sys

REQUIRED_COLUMNS = {"case_id", "entity", "source_uuid", "target_uuid", "issue", "review_action", "decision"}
ALLOWED_ENTITIES = {"users", "groups", "menus", "memberships", "menu_visibility"}
RULES = {
    "MISSING_IN_TARGET": ("INSERT_CANDIDATE", "REVIEW_REQUIRED", "Confirm source identity, uniqueness, FK dependencies and fresh snapshot"),
    "CODE_MATCHES_DIFFERENT_UUID": ("IDENTITY_COLLISION", "BLOCKED", "Resolve UUID versus business key; no automatic merge or rewrite"),
    "UUID_MATCHES_DIFFERENT_CODE": ("BUSINESS_KEY_MISMATCH", "BLOCKED", "Review correct business key, ownership and existing references"),
    "DIFFERENT_DISPLAY_NAME": ("ATTRIBUTE_DIFFERENCE", "REVIEW_REQUIRED", "Review authoritative display name; do not overwrite"),
    "DIFFERENT_GROUP_NAME": ("ATTRIBUTE_DIFFERENCE", "REVIEW_REQUIRED", "Review authoritative group name; do not overwrite"),
    "DIFFERENT_DESCRIPTION": ("ATTRIBUTE_DIFFERENCE", "REVIEW_REQUIRED", "Review group description; do not overwrite"),
    "DIFFERENT_IS_ACTIVE": ("ACCOUNT_OR_GROUP_STATUS_MISMATCH", "BLOCKED", "No automatic activation/deactivation; check security and source of truth"),
    "DIFFERENT_MENU_NAME": ("ATTRIBUTE_DIFFERENCE", "REVIEW_REQUIRED", "Review menu name and routing"),
    "DIFFERENT_ROUTE_KEY": ("ROUTING_DIFFERENCE", "BLOCKED", "Confirm authorization and navigation route"),
    "DIFFERENT_SORT_ORDER": ("ATTRIBUTE_DIFFERENCE", "REVIEW_REQUIRED", "Review menu sort order"),
    "TARGET_ONLY": ("TARGET_ONLY", "REVIEW_REQUIRED", "Preserve target data until origin is established"),
    "MISSING_CAN_VIEW": ("MENU_VISIBILITY_CANDIDATE", "BLOCKED", "Requires confirmed group/menu identities; CRUD policy unresolved"),
    "TARGET_ONLY_CAN_VIEW": ("TARGET_ONLY_PERMISSION", "BLOCKED", "Preserve; review asymmetric permission"),
    "TARGET_HAS_EXTRA_CRUD": ("EXTRA_TARGET_PRIVILEGE", "BLOCKED", "Investigate privilege origin and authorization policy"),
}


def fail(message):
    raise ValueError(message)


def validate_private_directory(path: Path):
    if path.is_symlink():
        fail("private_directory_is_symlink")
    st = path.stat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        fail("private_directory_owner_or_mode_invalid_expected_0700")


def read_private_regular(path: Path):
    if path.is_symlink():
        fail("private_input_symlink")
    st = path.stat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        fail("private_input_owner_or_mode_invalid_expected_0600")
    return path


def classify(case):
    issue = case["issue"]
    entity = case["entity"]
    if entity == "memberships" and issue == "MISSING_IN_TARGET":
        return "MEMBERSHIP_CANDIDATE", "REVIEW_REQUIRED", "Verify referenced user/group in target; no auto grant"
    if entity == "memberships" and issue == "TARGET_ONLY":
        return "TARGET_ONLY_MEMBERSHIP", "BLOCKED", "Preserve and review source-of-truth and access"
    if entity == "menu_visibility" and issue not in {"MISSING_CAN_VIEW", "TARGET_ONLY_CAN_VIEW", "TARGET_HAS_EXTRA_CRUD"}:
        fail("unexpected_menu_visibility_issue")
    if issue not in RULES:
        fail("unrecognized_issue_fail_closed")
    category, state, why = RULES[issue]
    if entity == "menus" and issue == "MISSING_IN_TARGET":
        why = "Verify menu UUID/code, hierarchy and parent dependencies; no automatic insert"
    if entity == "users" and issue == "MISSING_IN_TARGET":
        why = "Verify user UUID, username and account status; no password copying or automatic activation"
    if entity == "groups" and issue == "MISSING_IN_TARGET":
        why = "Verify group UUID/code and source status; no automatic insert"
    return category, state, why


def secure_write(path: Path, payload):
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, indent=2, ensure_ascii=False, sort_keys=True)
            stream.write("\n")
    except BaseException:
        try:
            path.unlink()
        except OSError:
            pass
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", default="c1_private_review")
    parser.add_argument("--execute-offline", action="store_true", required=True)
    args = parser.parse_args()
    try:
        directory = Path(args.input_dir)
        validate_private_directory(directory)
        summary_path = read_private_regular(directory / "c1_conflict_summary.json")
        cases_path = read_private_regular(directory / "c1_manual_review_cases.csv")
        with summary_path.open(encoding="utf-8") as f:
            summary = json.load(f)
        if summary.get("database") != "coreanalytics_c1_test":
            fail("unexpected_target_database")
        if summary.get("migration_decision") != "BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED":
            fail("unexpected_migration_decision")
        with cases_path.open(encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            if reader.fieldnames is None or set(reader.fieldnames) != REQUIRED_COLUMNS:
                fail("unexpected_private_csv_columns")
            cases = list(reader)
        if not cases or len(cases) > 100000:
            fail("invalid_case_count")
        if len(cases) != summary.get("review_queue", {}).get("total_cases"):
            fail("review_case_count_mismatch")
        if dict(sorted(Counter(c["entity"] for c in cases).items())) != summary.get("review_queue", {}).get("by_entity"):
            fail("review_entity_counts_mismatch")
        observed = set()
        entries = []
        for c in cases:
            if c["entity"] not in ALLOWED_ENTITIES or c["decision"] != "PENDING_MANUAL_REVIEW":
                fail("unexpected_case_entity_or_decision")
            if not c["case_id"].startswith("C1-") or c["case_id"] in observed:
                fail("duplicate_or_invalid_case_id")
            observed.add(c["case_id"])
            category, gate, notes = classify(c)
            entries.append({
                "case_id": c["case_id"],
                "entity": c["entity"],
                "source_uuid": c["source_uuid"],
                "target_uuid": c["target_uuid"],
                "issue": c["issue"],
                "category": category,
                "gate": gate,
                "recommended_review": notes,
                "operator_decision": "PENDING",
                "approved": False,
            })
        category_counts = dict(sorted(Counter(e["category"] for e in entries).items()))
        gate_counts = dict(sorted(Counter(e["gate"] for e in entries).items()))
        plan = {
            "mode": "OFFLINE_READ_ONLY_DECISION_PLAN",
            "database": "coreanalytics_c1_test",
            "created_utc": datetime.now(timezone.utc).isoformat(),
            "source": {"summary": summary_path.name, "cases": cases_path.name},
            "total_cases": len(entries),
            "field_difference_count": summary.get("conflict_count"),
            "category_counts": category_counts,
            "gate_counts": gate_counts,
            "migration_decision": "BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED",
            "automatic_approvals": 0,
            "write_actions_generated": 0,
            "manual_review_required": True,
            "policy": {
                "no_auto_crud_permission": True,
                "no_auto_user_activation": True,
                "no_auto_uuid_reassignment": True,
                "no_auto_target_deletion": True,
                "no_data_write": True,
                "notes": "A candidate is NOT authorization to INSERT or UPDATE. Validate source snapshot and explicit decisions before a separately reviewed migration plan.",
            },
            "cases": entries,
        }
        output_path = directory / "c1_migration_decision_plan.json"
        secure_write(output_path, plan)
        print(json.dumps({
            "status": "PASS_OFFLINE",
            "database": "coreanalytics_c1_test",
            "total_cases": len(entries),
            "field_difference_count": plan["field_difference_count"],
            "category_counts": category_counts,
            "gate_counts": gate_counts,
            "migration_decision": plan["migration_decision"],
            "private_output": str(output_path),
            "no_beam_or_pg_connection": True,
            "no_migration_performed": True,
        }, indent=2))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "FAILED_CLOSED", "error_type": type(exc).__name__,
                          "detail_suppressed": True, "no_migration_performed": True}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
