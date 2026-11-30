#!/usr/bin/env python3
"""C1 Data Studio BEAM -> PostgreSQL Native: read-only inventory and source bundle.

No migrations, DDL, credential export, changes to services, or process restarts.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
BACK = ROOT / "voice-auth-backend"
FRONT = ROOT / "voice-dashboard"
OUTPUT = Path.home() / "CoreAnalyticsV2-private-backups" / "c1-studio-native-audit"
PG_PARAMS = {"host": "127.0.0.1", "port": 5433, "dbname": "coreanalytics", "user": "coreanalytics_app"}
MAX_FILES = 220
MAX_FILE = 500_000
MAX_TOTAL = 9_000_000
ALLOWED = {".py", ".ts", ".tsx", ".js", ".jsx", ".sql", ".css", ".json", ".txt"}
SKIP_PARTS = {
    ".git", "node_modules", ".venv", ".venv-local-full", ".venv-c1-reconcile",
    "dist", "build", "__pycache__", "c1_private_review", "voice-profiles",
    "tmp_model", "private", "data", "uploads", ".next", "coverage", "backups",
}
EXCLUDE_NAME = re.compile(r"(?:^\.|\.env|secret|password|token|credential|keypair|private.key|\.pem$|\.key$|\.p12$|\.pfx$)", re.I)


def permitted(p: Path) -> bool:
    try:
        rel = p.relative_to(ROOT)
    except ValueError:
        return False
    if p.is_symlink() or not p.is_file() or any(part in SKIP_PARTS or part.startswith(".venv") for part in rel.parts):
        return False
    if any(EXCLUDE_NAME.search(part) for part in rel.parts):
        return False
    return p.suffix.lower() in ALLOWED and p.stat().st_size <= MAX_FILE


def get_text(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace")


def collect_sources() -> tuple[list[Path], dict]:
    if not (BACK / "server.py").is_file() or not (FRONT / "src").is_dir():
        raise RuntimeError("CoreAnalyticsV2 repository not found at: " + str(ROOT))
    sources: set[Path] = set()
    skipped: list[str] = []

    def offer(p: Path):
        if permitted(p):
            sources.add(p)
        elif p.is_file():
            skipped.append(str(p.relative_to(ROOT)))

    offer(BACK / "server.py")
    offer(FRONT / "src/App.tsx")
    for p in sorted((BACK / "app/routes").glob("studio_*.py")):
        offer(p)
    for p in sorted((BACK / "app/services").glob("*.py")):
        if re.search(r"studio|beam|parquet|dataset|scheduler|pipeline|sqlserver|connection|dashboard|chart|object_access|metadata", p.stem, re.I):
            offer(p)
    for p in sorted((BACK / "app").rglob("*.py")):
        if len(sources) >= MAX_FILES:
            break
        if any(part in SKIP_PARTS or part.startswith('.') for part in p.relative_to(ROOT).parts):
            continue
        # Include Data Studio modules in nested packages outside routes/services.
        if re.search(r"studio|parquet|beam", p.name, re.I):
            offer(p)
    studio_ui = FRONT / "src/dataStudio"
    if studio_ui.is_dir():
        for p in sorted(studio_ui.rglob("*")):
            if p.is_file() and p.suffix in {".ts", ".tsx", ".js", ".jsx", ".css"}:
                offer(p)
    # Any other frontend module explicitly named for studio.
    for p in sorted((FRONT / "src").glob("*Studio*")):
        if p.is_file():
            offer(p)
    # Relevant schema/migration SQL only, never all SQL dumps/data.
    scanned = 0
    for base in (BACK / "migrations", BACK / "sql", ROOT / "database", ROOT / "migrations", ROOT / "scripts"):
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*.sql")):
            if scanned >= 400:
                break
            scanned += 1
            if not permitted(p):
                continue
            raw = get_text(p)
            if re.search(r"\bstudio\b|studio[._]|\b(?:pipeline|dataset|dashboard_designer|scheduler_schedule)\b", p.name + " " + raw[:30_000], re.I):
                offer(p)

    ordered = sorted(sources, key=lambda p: str(p.relative_to(ROOT)))
    total = 0
    kept = []
    for p in ordered:
        if len(kept) >= MAX_FILES or total + p.stat().st_size > MAX_TOTAL:
            skipped.append(str(p.relative_to(ROOT)) + " [bundle size limit]")
        else:
            kept.append(p)
            total += p.stat().st_size
    return kept, {"skipped": skipped, "bytes": total, "files": len(kept),
                  "studio_frontend_present": studio_ui.is_dir()}


ENV_PATTERNS = [re.compile(r"\bos\.(?:getenv|environ\.get)\s*\(\s*['\"]([A-Z][A-Z0-9_]+)['\"]"),
                re.compile(r"\bos\.environ\s*\[\s*['\"]([A-Z][A-Z0-9_]+)['\"]\s*\]")]
ROUTE_PATTERN = re.compile(r"@\w+\.(?:route|get|post|put|patch|delete)\(\s*['\"]([^'\"]+)['\"]")
TOKEN_PATTERNS = {
    "beam": re.compile(r"\bBEAM\b|\bbeam[_-]|beam[_-]?api", re.I),
    "sqlserver": re.compile(r"\bpyodbc\b|\bSQL\s*SERVER\b|\bMSSQL\b|\bODBC\b", re.I),
    "postgresql": re.compile(r"\bpsycopg\b|\bPostgreSQL\b|\bpostgres\b", re.I),
    "parquet": re.compile(r"\bparquet\b|\bpyarrow\b", re.I),
    "dispatcher": re.compile(r"\bdispatcher\b|\bdispatch\b", re.I),
    "ownership": re.compile(r"\bowner(?:ship)?\b|\bshare\b|\baccess[_-]control\b", re.I),
    "sql_write": re.compile(r"\bINSERT\s+INTO\b|\bUPDATE\s+\w|\bDELETE\s+FROM\b|\bCREATE\s+TABLE\b", re.I),
}


def source_inventory(files: list[Path]) -> dict:
    result = {}
    for p in files:
        rel = str(p.relative_to(ROOT))
        raw = get_text(p)
        env_names = sorted({m.group(1) for pat in ENV_PATTERNS for m in pat.finditer(raw)})
        route_list = sorted(set(ROUTE_PATTERN.findall(raw)))
        flags = {name: bool(pat.search(raw)) for name, pat in TOKEN_PATTERNS.items()}
        result[rel] = {
            "size_bytes": p.stat().st_size,
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "flags": flags,
            "environment_variable_NAMES_ONLY": env_names,
            "route_patterns": route_list[:120],
        }
    return result


def pg_metadata() -> dict:
    try:
        import psycopg
    except ImportError:
        return {"status": "SKIPPED_NO_PSYCOPG", "message": "Use .venv-local-full/bin/python"}
    print("PostgreSQL coreanalytics_app password for READ-ONLY inventory (Enter to skip): ", end="", flush=True)
    pwd = getpass.getpass("")
    if not pwd:
        return {"status": "SKIPPED_BY_USER"}
    try:
        with psycopg.connect(**PG_PARAMS, password=pwd, connect_timeout=8) as conn:
            conn.execute("SET TRANSACTION READ ONLY")
            info = conn.execute("SELECT current_database(), current_user").fetchone()
            if info != ("coreanalytics", "coreanalytics_app"):
                raise RuntimeError("Unexpected PostgreSQL target identity; inspection aborted")
            schemas = [r[0] for r in conn.execute("""
                SELECT schema_name FROM information_schema.schemata
                WHERE schema_name IN ('studio', 'ca_identity') ORDER BY schema_name
            """).fetchall()]
            tables = [dict(zip(("schema", "table", "type"), r)) for r in conn.execute("""
                SELECT table_schema, table_name, table_type
                  FROM information_schema.tables
                 WHERE table_schema IN ('studio', 'ca_identity')
                 ORDER BY table_schema, table_name
            """).fetchall()]
            conn.rollback()
            return {"status": "PASS_READ_ONLY", "database": info[0], "role": info[1],
                    "schemas_visible": schemas, "tables_visible_to_app_role": tables,
                    "studio_schema_visible": "studio" in schemas,
                    "warning": "Table visibility is role-dependent; lack of visibility is not proof of absence."}
    except Exception as exc:
        return {"status": "UNVERIFIED_CONNECTION", "error_type": type(exc).__name__,
                "message": "Could not verify role or schema metadata; no credentials logged."}


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only Data Studio migration audit; no writes")
    parser.add_argument("--skip-db", action="store_true", help="Inventory source only")
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    files, bundle_meta = collect_sources()
    details = source_inventory(files)
    pg = {"status": "SKIPPED_BY_FLAG"} if args.skip_db else pg_metadata()
    manifest = {
        "audit": "C1_DATA_STUDIO_NATIVE_MIGRATION_READ_ONLY",
        "generated_utc": stamp,
        "repo": "~/CoreAnalyticsV2",
        "target_db": "coreanalytics",
        "postgresql": pg,
        "source_bundle": bundle_meta,
        "source_details": details,
        "safety": {
            "writes_executed": False,
            "changes_to_app_config": False,
            "backend_frontend_restarted": False,
            "data_migration_performed": False,
            "application_containers_used": False,
            "credentials_exported": False,
        },
        "limits": ["Static source scan is heuristic; it does not prove API functional parity.",
                   "Only PostgreSQL metadata is queried, never user/voice records.",
                   "Code ZIP may still contain hard-coded test credentials: review before sharing.",
                   "No BEAM/SQL Server connection is attempted.",
                   "No Data Studio write fence is removed."],
    }
    report = OUTPUT / f"studio_native_readiness_{stamp}.json"
    report.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    bundle = OUTPUT / f"studio_native_sources_{stamp}.zip"
    with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for p in files:
            archive.write(p, str(p.relative_to(ROOT)))
    counts = Counter()
    for rec in details.values():
        for key, flag in rec["flags"].items():
            if flag:
                counts[key] += 1
    print("\nPASS_C1_STUDIO_READ_ONLY_SOURCE_AUDIT")
    print("Source files collected:", len(files))
    print("Indicator file counts:", json.dumps(dict(counts), sort_keys=True))
    print("PostgreSQL metadata:", pg.get("status"), "studio schema visible:", pg.get("studio_schema_visible", "unknown"))
    print("REPORT:", report)
    print("SOURCE_ZIP:", bundle)
    print("No writes, no application restarts, no BEAM access, no Docker app execution.")
    print("Review source ZIP for confidential strings before uploading both files to chat.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print("STOP_C1_STUDIO_READONLY_AUDIT:", type(exc).__name__, str(exc), file=sys.stderr)
        raise SystemExit(1)
