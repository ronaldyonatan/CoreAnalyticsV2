"""Internal subprocess for signed BEAM GET calls during query metadata import.

The runner captures stdout privately. SQL text is never printed by the runner
and is never executed by this subprocess.
"""
import json
import sys

from app.services.studio_dataset_query_metadata import read_script_definition
from app.services.studio_source_query_validation import validate_source_query


def extract(actor, bindings):
    definitions = []
    for binding in bindings:
        row = read_script_definition(actor, binding["dataset_id"])
        if (row["dataset_id"], row["connection_id"], row["dialect"]) != (
            binding["dataset_id"], binding["connection_id"], binding["connector_type"]
        ):
            raise ValueError("SOURCE_QUERY_BINDING_MISMATCH")
        definitions.append({
            **binding,
            "query_text": validate_source_query(row["query"], row["dialect"]),
        })
    return definitions


if __name__ == "__main__":
    try:
        request = json.load(sys.stdin)
        json.dump(extract(request["actor"], request["bindings"]), sys.stdout)
    except Exception:
        sys.exit(1)
