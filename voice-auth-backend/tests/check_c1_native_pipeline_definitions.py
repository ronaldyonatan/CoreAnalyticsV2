"""Validate imported pipeline documents without executing or printing them."""
import sys

from app.services.studio_pipelines import validate_document


def check(documents):
    result = {"valid": 0, "invalid": 0, "runnable_graph": 0, "draft": 0}
    for document in documents:
        try:
            definition = validate_document(document)
        except (ValueError, TypeError, KeyError, OverflowError):
            result["invalid"] += 1
            continue
        result["valid"] += 1
        result["runnable_graph" if definition["graph"] is not None else "draft"] += 1
    return result


if __name__ == "__main__":
    import json
    try:
        report = check(json.load(sys.stdin))
    except Exception:
        print("BLOCKED PIPELINE_DEFINITION_VALIDATION_FAILED")
        sys.exit(2)
    label = "NATIVE_STAGED_JOB_DEFINITIONS" if sys.argv[1:] == ["--candidates"] else "PIPELINE_DEFINITIONS"
    print(label, " ".join(f"{key}={value}" for key, value in report.items()))
    sys.exit(0 if report["invalid"] == 0 else 2)
