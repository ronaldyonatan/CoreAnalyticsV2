#!/usr/bin/env python3
"""Offline, non-executable C1 staging import preview and hard approval gate.

Only reads existing 0600 decision and source case files and emits a private JSON
review preview. It never connects to a database or BEAM, generates executable SQL,
or changes approval values. Fail closed on missing/tampered/inconsistent inputs.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
from uuid import UUID

EXPECTED_DB = "coreanalytics_c1_test"
BLOCKED_DECISION = "BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED"
EXPECTED_ENTITIES = {"users", "groups", "menus", "memberships", "menu_visibility"}
CASE_COLUMNS = {"case_id", "entity", "source_uuid", "target_uuid", "issue", "review_action", "decision"}
STAGES = ("users", "groups", "menus", "memberships", "menu_visibility")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def private_dir(path: Path) -> None:
    require(not path.is_symlink(), "directory_symlink")
    s = path.stat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077,
            "directory_not_private_0700")


def private_file(path: Path) -> bytes:
    require(not path.is_symlink(), "file_symlink")
    s = path.stat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077,
            "file_not_private_0600")
    with path.open("rb") as f:
        raw = f.read(12_000_001)
    require(len(raw) <= 12_000_000, "file_too_large")
    return raw


def uuid_or_empty(value: str) -> bool:
    if not value:
        return True
    try:
        return str(UUID(value)) == value.lower()
    except (ValueError, AttributeError, TypeError):
        return False


def create_exclusive(path: Path, data: dict) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")
    except BaseException:
        try:
            path.unlink()
        except OSError:
            pass
        raise


def preview(directory: Path) -> tuple[dict, dict]:
    private_dir(directory)
    plan_bytes = private_file(directory / "c1_migration_decision_plan.json")
    cases_bytes = private_file(directory / "c1_manual_review_cases.csv")
    summary_bytes = private_file(directory / "c1_conflict_summary.json")
    plan = json.loads(plan_bytes.decode("utf-8"))
    summary = json.loads(summary_bytes.decode("utf-8"))
    rows = list(csv.DictReader(cases_bytes.decode("utf-8-sig").splitlines()))
    reader = csv.DictReader(cases_bytes.decode("utf-8-sig").splitlines())
    require(reader.fieldnames is not None and set(reader.fieldnames) == CASE_COLUMNS,
            "csv_contract_changed")
    require(plan.get("mode") == "OFFLINE_READ_ONLY_DECISION_PLAN", "plan_mode_changed")
    require(plan.get("database") == EXPECTED_DB and summary.get("database") == EXPECTED_DB,
            "database_mismatch")
    require(plan.get("migration_decision") == BLOCKED_DECISION and
            summary.get("migration_decision") == BLOCKED_DECISION, "migration_gate_changed")
    require(plan.get("automatic_approvals") == 0 and plan.get("write_actions_generated") == 0,
            "untrusted_approval_or_write_actions")
    policy = plan.get("policy", {})
    for field in ("no_auto_crud_permission", "no_auto_user_activation",
                  "no_auto_uuid_reassignment", "no_auto_target_deletion", "no_data_write"):
        require(policy.get(field) is True, "safety_policy_changed")
    entries = plan.get("cases")
    require(isinstance(entries, list) and entries and len(entries) <= 100000,
            "invalid_plan_cases")
    require(len(entries) == len(rows) == plan.get("total_cases") ==
            summary.get("review_queue", {}).get("total_cases"), "case_count_mismatch")
    require(plan.get("field_difference_count") == summary.get("conflict_count"),
            "field_difference_count_mismatch")

    source_ids: dict[str, set[str]] = defaultdict(set)
    conflicts: dict[str, set[str]] = defaultdict(set)
    for e, r in zip(entries, rows):
        require(isinstance(e, dict) and e.get("case_id") == r["case_id"] and
                e.get("entity") == r["entity"] and e.get("issue") == r["issue"] and
                e.get("source_uuid") == r["source_uuid"] and
                e.get("target_uuid") == r["target_uuid"], "plan_csv_row_mismatch")
        require(e["entity"] in EXPECTED_ENTITIES, "unknown_entity")
        require(e.get("operator_decision") == "PENDING" and e.get("approved") is False,
                "preapproved_case_rejected")
        require(e.get("gate") in ("BLOCKED", "REVIEW_REQUIRED"), "unexpected_gate")
        require(r.get("decision") == "PENDING_MANUAL_REVIEW", "csv_review_state_changed")
        require(uuid_or_empty(r["source_uuid"]) and uuid_or_empty(r["target_uuid"]),
                "invalid_uuid_in_private_case")
        require(e["case_id"] not in source_ids["case_ids"], "duplicate_case_id")
        source_ids["case_ids"].add(e["case_id"])
        if e["entity"] in ("users", "groups", "menus") and e["issue"] == "MISSING_IN_TARGET":
            source_ids[e["entity"]].add(r["source_uuid"])
        if e["entity"] in ("users", "groups", "menus") and e["gate"] == "BLOCKED":
            conflicts[e["entity"]].add(r["source_uuid"])
    require(dict(sorted(Counter(e["entity"] for e in entries).items())) ==
            summary.get("review_queue", {}).get("by_entity"), "entity_totals_changed")
    require(dict(sorted(Counter(e["category"] for e in entries).items())) ==
            plan.get("category_counts"), "category_counts_changed")
    require(dict(sorted(Counter(e["gate"] for e in entries).items())) ==
            plan.get("gate_counts"), "gate_counts_changed")
    require(plan["gate_counts"].get("BLOCKED", 0) > 0, "unexpected_missing_blockers")

    queue = []
    dep_counts = Counter()
    for e in entries:
        entity = e["entity"]
        deps = []
        relationship = {}
        if entity == "memberships":
            uid, gid = e["source_uuid"], e["target_uuid"]
            relationship = {"user_uuid": uid, "group_uuid": gid}
            if uid in source_ids["users"]:
                deps.append("users:proposed_insert")
            if gid in source_ids["groups"]:
                deps.append("groups:proposed_insert")
            if uid in conflicts["users"] or gid in conflicts["groups"]:
                deps.append("identity_conflict:block")
        elif entity == "menu_visibility":
            gid, mid = e["source_uuid"], e["target_uuid"]
            relationship = {"group_uuid": gid, "menu_uuid": mid}
            if gid in source_ids["groups"]:
                deps.append("groups:proposed_insert")
            if mid in source_ids["menus"]:
                deps.append("menus:proposed_insert")
            if gid in conflicts["groups"] or mid in conflicts["menus"]:
                deps.append("identity_conflict:block")
            deps.append("crud_permission_policy:unresolved")
        elif entity == "menus" and e["issue"] == "MISSING_IN_TARGET":
            deps.append("menu_parent_hierarchy:not_verified_from_private_report")
        elif entity == "users" and e["issue"] == "MISSING_IN_TARGET":
            deps.append("user_authentication_migration:not_verified")
        if not deps:
            deps.append("manual_source_of_truth_review")
        dep_counts.update(deps)
        queue.append({
            "case_id": e["case_id"],
            "entity": entity,
            "category": e["category"],
            "source_uuid": e["source_uuid"],
            "target_uuid": e["target_uuid"],
            "issue": e["issue"],
            "original_gate": e["gate"],
            "preview_decision": "BLOCKED" if e["gate"] == "BLOCKED" else "REVIEW_REQUIRED",
            "dependencies": deps,
            "relationship_ids": relationship,
            "approved": False,
            "sql_statement": None,
        })

    stage_summaries = []
    for i, entity in enumerate(STAGES, 1):
        es = [x for x in queue if x["entity"] == entity]
        stage_summaries.append({
            "stage": i,
            "entity": entity,
            "case_count": len(es),
            "blocked": sum(x["preview_decision"] == "BLOCKED" for x in es),
            "review_required": sum(x["preview_decision"] == "REVIEW_REQUIRED" for x in es),
            "execution_gate": "LOCKED_NO_DATA_WRITE",
            "depends_on": [] if entity in ("users", "groups") else
                (["users", "groups"] if entity == "memberships" else
                 (["groups", "menus"] if entity == "menu_visibility" else ["groups"])),
        })
    report = {
        "mode": "C1_STAGING_IMPORT_PREVIEW_OFFLINE_NON_EXECUTABLE",
        "database": EXPECTED_DB,
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "snapshot_note": "BEAM sequential API snapshot and PG snapshot were not atomic; MUST re-snapshot before any separately authorized import",
        "source_sha256": {
            "decision_plan": hashlib.sha256(plan_bytes).hexdigest(),
            "manual_review_cases": hashlib.sha256(cases_bytes).hexdigest(),
            "conflict_summary": hashlib.sha256(summary_bytes).hexdigest(),
        },
        "source_total_cases": len(entries),
        "source_field_difference_count": plan["field_difference_count"],
        "gate_counts": plan["gate_counts"],
        "stages": stage_summaries,
        "dependency_counts": dict(sorted(dep_counts.items())),
        "cases": queue,
        "approval_gate": {
            "status": "DENY_ALL_WRITES",
            "reasons": ["27+ possible unresolved blocked cases: see gate_counts", "CRUD CREATE/EDIT/DELETE absent from BEAM response", "No operator approvals", "Fresh source-to-target snapshot required", "Existing target differences may affect access"],
            "operator_approved_cases": 0,
            "approved_permission_escalations": 0,
            "sql_or_mutation_plan_produced": False,
            "can_execute": False,
        },
        "no_network_connection": True,
        "no_migration_performed": True,
    }
    return report, {
        "status": "PASS_OFFLINE_PREVIEW",
        "database": EXPECTED_DB,
        "total_cases": len(queue),
        "gate_counts": plan["gate_counts"],
        "stage_case_counts": {s["entity"]: s["case_count"] for s in stage_summaries},
        "approval_gate": "DENY_ALL_WRITES",
        "sql_or_mutation_plan_produced": False,
        "no_network_connection": True,
        "no_migration_performed": True,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--execute-offline", action="store_true", required=True)
    p.add_argument("--input-dir", default="c1_private_review")
    args = p.parse_args()
    try:
        d = Path(args.input_dir)
        report, terminal = preview(d)
        name = "c1_staging_import_preview.json"
        create_exclusive(d / name, report)
        terminal["private_output"] = str(d / name)
        print(json.dumps(terminal, indent=2, sort_keys=True))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "FAILED_CLOSED", "error_type": type(exc).__name__,
                          "detail_suppressed": True, "no_migration_performed": True}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
