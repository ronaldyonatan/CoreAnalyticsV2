#!/usr/bin/env python3
"""Offline policy matrix for C1 Group Management migration.

Reads the previously generated private artifacts, validates them through the
existing preview validator, and writes an aggregate-only policy proposal.
NEVER grants permissions, approves cases, connects to DB/BEAM, or emits SQL.
"""
from __future__ import annotations
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

from tests.run_c1_staging_import_preview import (
    BLOCKED_DECISION, EXPECTED_DB, create_exclusive, private_file, preview,
    require,
)

# Policies are PROPOSALS for human governance, not automatic case decisions.
POLICIES = {
    "INSERT_CANDIDATE": ("REVIEW_REQUIRED", "VALIDATE_IDENTITY_AND_FRESH_SNAPSHOT", "No automatic create; check UUID, business key, active state and dependencies"),
    "MEMBERSHIP_CANDIDATE": ("REVIEW_REQUIRED", "VERIFY_BOTH_ENDPOINTS_AND_APPROVAL", "No automatic access grant; verify user and group mapping"),
    "ATTRIBUTE_DIFFERENCE": ("REVIEW_REQUIRED", "SELECT_AUTHORITATIVE_SOURCE_MANUALLY", "No automatic attribute overwrite"),
    "BUSINESS_KEY_MISMATCH": ("BLOCKED", "RESOLVE_UUID_TO_CODE_COLLISION", "Never remap UUID or business key automatically"),
    "ACCOUNT_OR_GROUP_STATUS_MISMATCH": ("BLOCKED", "MANUAL_STATUS_AND_SECURITY_REVIEW", "Never activate/deactivate automatically"),
    "MENU_VISIBILITY_CANDIDATE": ("BLOCKED", "VERIFY_VISIBILITY_AND_NATIVE_RBAC_POLICY", "BEAM can_view is not evidence of can_edit, can_create or can_delete"),
}

STAGES = ("users", "groups", "menus", "memberships", "menu_visibility")


def run(directory: Path) -> tuple[dict, dict]:
    # Revalidate CSV + decision plan against one another using the established
    # preview validator; no network or database package is imported.
    computed, _ = preview(directory)
    persisted_raw = private_file(directory / "c1_staging_import_preview.json")
    persisted = json.loads(persisted_raw)
    require(persisted.get("mode") == computed["mode"], "preview_mode_mismatch")
    require(persisted.get("database") == EXPECTED_DB, "preview_db_mismatch")
    require(persisted.get("source_sha256") == computed["source_sha256"], "source_hash_changed")
    for key in ("source_total_cases", "source_field_difference_count", "gate_counts", "stages", "dependency_counts", "cases", "approval_gate"):
        require(persisted.get(key) == computed.get(key), f"preview_mismatch_{key}")
    require(persisted.get("no_network_connection") is True and
            persisted.get("no_migration_performed") is True, "preview_safety_mismatch")

    # Cross-validate policy proposals against the decision plan.  Values of
    # private identity fields are deliberately not copied into the output.
    plan = json.loads(private_file(directory / "c1_migration_decision_plan.json"))
    require(plan.get("database") == EXPECTED_DB and
            plan.get("migration_decision") == BLOCKED_DECISION, "decision_plan_mismatch")
    entries = plan["cases"]
    require(len(entries) == len(persisted["cases"]) == 54, "unexpected_case_count")
    categories = Counter()
    case_gates = Counter()
    groups = Counter()
    per_stage = {stage: Counter() for stage in STAGES}
    for e, p in zip(entries, persisted["cases"]):
        require(e["case_id"] == p["case_id"] and e["entity"] == p["entity"] and
                e["category"] == p["category"] and e["gate"] == p["original_gate"],
                "case_alignment_changed")
        require(e["operator_decision"] == "PENDING" and e["approved"] is False and
                p["approved"] is False and p["sql_statement"] is None,
                "unexpected_approval_detected")
        category = e["category"]
        require(category in POLICIES, "unknown_case_category")
        expected_gate, _, _ = POLICIES[category]
        require(e["gate"] == expected_gate, "policy_gate_conflict")
        require(e["entity"] in per_stage, "unknown_stage")
        categories[category] += 1
        case_gates[expected_gate] += 1
        per_stage[e["entity"]][expected_gate] += 1
        groups[e["entity"]] += 1
    require(dict(sorted(categories.items())) == plan.get("category_counts"), "category_count_changed")
    require(dict(sorted(case_gates.items())) == plan.get("gate_counts"), "gate_count_changed")
    require(case_gates == Counter({"BLOCKED": 27, "REVIEW_REQUIRED": 27}), "unexpected_gate_distribution")
    require(plan.get("automatic_approvals") == 0 and plan.get("write_actions_generated") == 0,
            "unexpected_decision_plan_writes")
    require(persisted["approval_gate"].get("status") == "DENY_ALL_WRITES" and
            persisted["approval_gate"].get("can_execute") is False, "approval_gate_not_locked")

    matrix = [{"category": category, "case_count": categories[category],
               "gate": config[0], "required_resolution": config[1], "policy_rationale": config[2],
               "approved": False}
              for category, config in POLICIES.items()]
    report = {
        "mode": "C1_MIGRATION_POLICY_MATRIX_OFFLINE_NON_EXECUTABLE",
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "database": EXPECTED_DB,
        "source_sha256": {
            "decision_plan": hashlib.sha256(private_file(directory / "c1_migration_decision_plan.json")).hexdigest(),
            "staging_preview": hashlib.sha256(persisted_raw).hexdigest(),
        },
        "total_cases": len(entries),
        "field_difference_count": plan["field_difference_count"],
        "gate_counts": dict(sorted(case_gates.items())),
        "policy_matrix": matrix,
        "stage_counts": {stage: {"total": groups[stage],
                                  "blocked": per_stage[stage]["BLOCKED"],
                                  "review_required": per_stage[stage]["REVIEW_REQUIRED"]}
                         for stage in STAGES},
        "authorization_policy": {
            "native_group_management_write_permission": "EXPLICIT_ADMIN_BOOTSTRAP_REVIEW_REQUIRED",
            "source_can_view_implies_native_can_edit": False,
            "source_can_view_implies_native_can_create": False,
            "source_can_view_implies_native_can_delete": False,
            "bootstrap_admin_identified": False,
            "bootstrap_permission_granted": False,
            "approval_required_from": "authorized_business_owner_and_security_reviewer",
            "bootstrap_proposal": "independently verify administrator, record signed change approval, apply only in isolated staging with audit and expiry/rollback, then revalidate",
        },
        "safety_gates": {
            "identity_collision_resolved": False,
            "active_state_conflicts_resolved": False,
            "menu_hierarchy_verified": False,
            "authentication_migration_verified": False,
            "crud_permission_policy_resolved": False,
            "fresh_source_snapshot_verified": False,
            "explicit_approvals_recorded": False,
            "allow_import": False,
            "allow_permission_grants": False,
            "allow_production_cutover": False,
        },
        "approval_gate": "DENY_ALL_WRITES",
        "approval_decision": "POLICY_PROPOSAL_ONLY_NOT_APPROVAL",
        "contains_individual_identifiers": False,
        "sql_or_mutation_plan_produced": False,
        "no_network_connection": True,
        "no_migration_performed": True,
    }
    terminal = {
        "status": "PASS_OFFLINE_POLICY_MATRIX",
        "database": EXPECTED_DB,
        "total_cases": len(entries),
        "field_difference_count": plan["field_difference_count"],
        "category_counts": dict(sorted(categories.items())),
        "gate_counts": dict(sorted(case_gates.items())),
        "approval_gate": "DENY_ALL_WRITES",
        "explicit_native_crud_approval": False,
        "no_network_connection": True,
        "no_migration_performed": True,
    }
    return report, terminal


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-offline", action="store_true", required=True)
    parser.add_argument("--input-dir", default="c1_private_review")
    args = parser.parse_args()
    try:
        directory = Path(args.input_dir)
        report, terminal = run(directory)
        output = directory / "c1_migration_policy_matrix.json"
        create_exclusive(output, report)
        terminal["private_output"] = str(output)
        print(json.dumps(terminal, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "FAILED_CLOSED", "error_type": type(exc).__name__,
                          "detail_suppressed": True, "no_migration_performed": True}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
