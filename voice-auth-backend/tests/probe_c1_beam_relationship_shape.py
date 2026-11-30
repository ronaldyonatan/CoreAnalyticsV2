#!/usr/bin/env python3
"""Inspect BEAM user-group and group-menu READ response schemas, never values.

No writes to BEAM or PostgreSQL. Run from backend root using python3 -m tests.probe_c1_beam_relationship_shape.
"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import sys
from collections.abc import Mapping
from typing import Any


def shape(value: Any, depth: int = 0) -> dict[str, Any]:
    if depth >= 5:
        return {"type": type(value).__name__, "detail": "depth_limit"}
    if isinstance(value, Mapping):
        return {
            "type": "object",
            "keys": sorted(str(k) for k in value.keys()),
            "fields": {str(k): shape(v, depth + 1) for k, v in value.items()},
        }
    if isinstance(value, (list, tuple)):
        return {
            "type": "array",
            "length": len(value),
            "first_item_shape": shape(value[0], depth + 1) if value else None,
        }
    return {"type": "null" if value is None else type(value).__name__}


def safe_call(fn):
    # CoreApiClient prints request payloads by default. Suppress these, including IDs.
    with contextlib.redirect_stdout(io.StringIO()):
        return fn()


def first_identifier(response: Any, id_key: str) -> str:
    if not isinstance(response, Mapping) or not isinstance(response.get("data"), list):
        raise ValueError("unexpected_list_envelope")
    data = response["data"]
    if not data:
        raise ValueError("empty_source_list")
    first = data[0]
    if not isinstance(first, Mapping) or first.get("success") is False:
        raise ValueError("unsuccessful_list_row")
    identifier = first.get(id_key)
    if not isinstance(identifier, str) or not identifier.strip():
        raise ValueError("missing_identifier")
    return identifier


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-read-only", action="store_true", help="Allow four read-only Core API calls")
    args = parser.parse_args()
    if not args.execute_read_only:
        parser.error("Pass --execute-read-only to authorize BEAM reads")

    from app.clients.core_api_client import CoreApiClient

    client = CoreApiClient()
    try:
        users = safe_call(lambda: client.list_users(page=1, page_size=1, search="", status="all"))
        groups = safe_call(lambda: client.list_groups(page=1, page_size=1, search="", status="all"))
        user_id = first_identifier(users, "user_id")
        group_id = first_identifier(groups, "group_id")
    except Exception as exc:
        print(json.dumps({"stage": "choose_first_user_and_group", "error_type": type(exc).__name__, "detail_suppressed": True}))
        return 1

    actions = (
        ("CoreUserGroupGet", lambda: client.get_user_groups(user_id)),
        ("CoreGroupMenuGet", lambda: client.get_group_menus(group_id)),
    )
    for mode, action in actions:
        try:
            response = safe_call(action)
            if not isinstance(response, Mapping):
                raise ValueError("unexpected_response_envelope")
            print(json.dumps({"mode": mode, "response_shape": shape(response)}, indent=2, ensure_ascii=False))
        except Exception as exc:
            print(json.dumps({"mode": mode, "error_type": type(exc).__name__, "detail_suppressed": True}))
            return 1
    print("PASS: BEAM membership/menu response-shape read-only probe complete; no response values printed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
