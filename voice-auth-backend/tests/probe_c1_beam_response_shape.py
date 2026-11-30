#!/usr/bin/env python3
"""Read-only BEAM response-shape probe. Prints keys/types, never response values."""
from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping
from typing import Any


def summarize(value: Any, depth: int = 0) -> dict[str, Any]:
    if depth >= 5:
        return {"type": type(value).__name__, "detail": "depth_limit"}
    if isinstance(value, Mapping):
        result: dict[str, Any] = {"type": "object", "keys": sorted(str(k) for k in value.keys())}
        result["fields"] = {str(k): summarize(v, depth + 1) for k, v in value.items()}
        return result
    if isinstance(value, (list, tuple)):
        return {"type": "array", "length": len(value), "first_item_shape": summarize(value[0], depth + 1) if value else None}
    if value is None:
        return {"type": "null"}
    return {"type": type(value).__name__}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-read-only", action="store_true", help="Explicitly authorize three read-only Core API calls")
    args = parser.parse_args()
    if not args.execute_read_only:
        parser.error("Pass --execute-read-only to authorize calls to configured BEAM API")

    from app.clients.core_api_client import CoreApiClient

    client = CoreApiClient()
    actions = (
        ("CoreUserList", lambda: client.list_users(page=1, page_size=2, search="", status="all")),
        ("CoreGroupList", lambda: client.list_groups(page=1, page_size=2, search="", status="all")),
        ("CoreMenuList", lambda: client.list_menus()),
    )
    for mode, call in actions:
        try:
            response = call()
            result = summarize(response)
            print(json.dumps({"mode": mode, "response_shape": result}, ensure_ascii=False, indent=2))
        except Exception as exc:
            # Exception messages can contain URLs, response bodies, or personal data.
            print(json.dumps({"mode": mode, "error_type": type(exc).__name__, "error_message_suppressed": True}))
            return 1
    print("PASS: BEAM read-only response-shape probe completed; no response values printed by probe")
    return 0


if __name__ == "__main__":
    sys.exit(main())
