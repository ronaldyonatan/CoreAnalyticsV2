#!/usr/bin/env python3
"""C1 migration offline human-triage worksheet and validator (NOT approval).

No BEAM/PG connections; no SQL generation; no account/permission grants.
Do not copy values, emails or credentials into reviewer notes. All case data local.
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import sys

from tests.run_c1_staging_import_preview import private_dir, private_file, require

EXPECTED_DB = "coreanalytics_c1_test"
COLS = ["case_id", "entity", "category", "issue", "original_gate", "triage_status", "reviewer_ref", "evidence_ref", "notes_no_pii"]
STATES = {"PENDING", "INVESTIGATING", "EVIDENCE_VERIFIED", "NEEDS_SECURITY_REVIEW", "REJECTED_SOURCE", "HOLD"}
FILES = ("c1_migration_decision_plan.json", "c1_staging_import_preview.json", "c1_migration_policy_matrix.json")
OUTPUT = "c1_manual_triage_worksheet.csv"
MANIFEST = "c1_manual_triage_manifest.json"


def exclusive(path: Path, raw: bytes) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
    except BaseException:
        try:
            path.unlink()
        except OSError:
            pass
        raise


def inputs(folder: Path):
    private_dir(folder)
    raws = {f: private_file(folder / f) for f in FILES}
    plan = json.loads(raws[FILES[0]])
    preview = json.loads(raws[FILES[1]])
    policy = json.loads(raws[FILES[2]])
    require(plan.get("database") == preview.get("database") == policy.get("database") == EXPECTED_DB, "database_mismatch")
    require(plan.get("migration_decision") == "BLOCKED_NO_WRITE_CRUD_PERMISSIONS_UNRESOLVED", "decision_mismatch")
    require(plan.get("automatic_approvals") == 0 and plan.get("write_actions_generated") == 0, "unsafe_plan")
    require(preview.get("approval_gate", {}).get("status") == "DENY_ALL_WRITES" and preview["approval_gate"].get("can_execute") is False, "unsafe_preview")
    require(policy.get("approval_gate") == "DENY_ALL_WRITES" and policy.get("authorization_policy", {}).get("bootstrap_permission_granted") is False, "unsafe_policy")
    cases = plan.get("cases")
    require(isinstance(cases, list) and len(cases) == 54 == len(preview.get("cases", [])), "case_count_mismatch")
    require(plan.get("gate_counts") == {"BLOCKED": 27, "REVIEW_REQUIRED": 27}, "gate_counts_changed")
    for a, b in zip(cases, preview["cases"]):
        require(a.get("case_id") == b.get("case_id") and a.get("entity") == b.get("entity") and a.get("category") == b.get("category") and a.get("gate") == b.get("original_gate"), "case_alignment_error")
        require(a.get("approved") is False and a.get("operator_decision") == "PENDING" and b.get("approved") is False and b.get("sql_statement") is None, "approval_tamper")
    return cases, {name: hashlib.sha256(raw).hexdigest() for name, raw in raws.items()}


def safe_cell(value: str, max_len: int = 180):
    require(len(value) <= max_len and all(ord(c) >= 32 for c in value), "invalid_cell")
    # Prevent formula injection if opened in Numbers/Excel; also prohibit accidental secrets in notes.
    require(not value.lstrip().startswith(("=", "+", "-", "@")), "spreadsheet_formula_cell")
    require("@" not in value and "password" not in value.lower() and "token" not in value.lower(), "unsafe_free_text")


def generate(folder: Path):
    cases, hashes = inputs(folder)
    rows = [{"case_id": c["case_id"], "entity": c["entity"], "category": c["category"],
             "issue": c["issue"], "original_gate": c["gate"], "triage_status": "PENDING",
             "reviewer_ref": "", "evidence_ref": "", "notes_no_pii": ""} for c in cases]
    buf = io.StringIO(newline="")
    w = csv.DictWriter(buf, fieldnames=COLS, lineterminator="\n")
    w.writeheader(); w.writerows(rows)
    manifest = {"mode": "OFFLINE_TRIAGE_NOT_MIGRATION_APPROVAL", "database": EXPECTED_DB,
                "created_utc": datetime.now(timezone.utc).isoformat(), "input_sha256": hashes,
                "total_cases": len(cases), "worksheet_columns": COLS,
                "case_ids_sha256": hashlib.sha256("\n".join(c["case_id"] for c in cases).encode()).hexdigest(),
                "approval_gate": "DENY_ALL_WRITES", "no_network_connection": True,
                "no_migration_performed": True}
    worksheet = folder / OUTPUT
    manifest_path = folder / MANIFEST
    require(not worksheet.exists() and not manifest_path.exists(), "output_already_exists")
    exclusive(worksheet, buf.getvalue().encode("utf-8"))
    try:
        exclusive(manifest_path, (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode())
    except BaseException:
        worksheet.unlink()
        raise
    return {"status": "PASS_OFFLINE_TRIAGE_WORKSHEET_CREATED", "cases": len(cases), "triage_pending": len(cases),
            "private_worksheet": str(worksheet), "approval_gate": "DENY_ALL_WRITES",
            "no_network_connection": True, "no_migration_performed": True}


def validate(folder: Path):
    cases, hashes = inputs(folder)
    manifest = json.loads(private_file(folder / MANIFEST))
    require(manifest.get("input_sha256") == hashes and manifest.get("total_cases") == len(cases), "input_snapshot_changed")
    require(manifest.get("approval_gate") == "DENY_ALL_WRITES" and manifest.get("mode") == "OFFLINE_TRIAGE_NOT_MIGRATION_APPROVAL", "manifest_gate_changed")
    raw = private_file(folder / OUTPUT).decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(raw))
    require(reader.fieldnames == COLS, "worksheet_column_changed")
    rows = list(reader)
    require(len(rows) == len(cases), "worksheet_row_count_changed")
    statuses = Counter()
    for row, case in zip(rows, cases):
        for key, original in (("case_id", "case_id"), ("entity", "entity"), ("category", "category"), ("issue", "issue")):
            require(row[key] == case[original], "immutable_case_field_changed")
        require(row["original_gate"] == case["gate"], "gate_changed")
        require(row["triage_status"] in STATES, "unknown_triage_status")
        for k in ("reviewer_ref", "evidence_ref", "notes_no_pii"):
            safe_cell(row[k])
        if row["triage_status"] in {"EVIDENCE_VERIFIED", "REJECTED_SOURCE"}:
            require(bool(row["reviewer_ref"].strip()) and bool(row["evidence_ref"].strip()), "evidence_and_reviewer_required")
        statuses[row["triage_status"]] += 1
    return {"status": "PASS_OFFLINE_TRIAGE_VALIDATED", "cases": len(rows), "triage_counts": dict(sorted(statuses.items())),
            "approval_gate": "DENY_ALL_WRITES", "approval_granted": False,
            "sql_or_mutation_plan_produced": False, "no_network_connection": True, "no_migration_performed": True}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--generate-offline", action="store_true")
    group.add_argument("--validate-offline", action="store_true")
    p.add_argument("--input-dir", default="c1_private_review")
    args = p.parse_args()
    try:
        result = generate(Path(args.input_dir)) if args.generate_offline else validate(Path(args.input_dir))
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "FAILED_CLOSED", "error_type": type(exc).__name__,
                          "detail_suppressed": True, "no_migration_performed": True}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
