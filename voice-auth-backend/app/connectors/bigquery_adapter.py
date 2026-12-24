"""Google BigQuery service-account connector (read-only, bounded API preview).

Never use ADC fallback.  OAuth tokens are minted only from an explicitly supplied
service account credential encrypted in the existing native connection vault.
No arbitrary SQL is executed and no query job is created by this connector.
"""
import json
import re
from dataclasses import dataclass, field

from app.connectors.registry import ConnectorSpec, register

_PROJECT = re.compile(r"[a-z][a-z0-9-]{4,61}[a-z0-9]\Z")
_DATASET = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}\Z")
_SERVICE_EMAIL = re.compile(r"[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.iam\.gserviceaccount\.com\Z")
_TOKEN_URI = "https://oauth2.googleapis.com/token"
_SCALAR = {"STRING", "INTEGER", "INT64", "FLOAT", "FLOAT64", "NUMERIC", "BIGNUMERIC",
           "BOOLEAN", "BOOL", "DATE", "DATETIME", "TIME", "TIMESTAMP", "GEOGRAPHY"}


@dataclass(frozen=True)
class BigQueryTarget:
    project: str
    dataset: str
    service_email: str
    credential_json: str = field(repr=False)
    timeout: int = 10
    encrypt: bool = True


def make_target(body):
    return BigQueryTarget(body["server_host"], body["database_name"], body["login_username"],
                          body.get("password", ""), body.get("connection_timeout_seconds", 10),
                          body.get("encrypt_transport", True))


def _credential_info(target):
    validate_target(target)
    try:
        info = json.loads(target.credential_json)
    except (TypeError, ValueError):
        raise ValueError("BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID") from None
    if not isinstance(info, dict) or info.get("type") != "service_account" or \
       info.get("token_uri") != _TOKEN_URI or \
       info.get("client_email") != target.service_email or \
       not isinstance(info.get("private_key"), str) or not info["private_key"].startswith("-----BEGIN PRIVATE KEY-----") or \
       not isinstance(info.get("private_key_id"), str):
        raise ValueError("BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID")
    # Do not allow Google OAuth JWTs to be sent to an attacker-chosen endpoint.
    if info.get("universe_domain", "googleapis.com") != "googleapis.com":
        raise ValueError("BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID")
    return info


def validate_target(target):
    if not isinstance(target, BigQueryTarget) or not _PROJECT.fullmatch(target.project) or \
       (target.dataset != "" and not _DATASET.fullmatch(target.dataset)) or not _SERVICE_EMAIL.fullmatch(target.service_email) or \
       not isinstance(target.credential_json, str) or not 1 <= len(target.credential_json) <= 10000 or \
       type(target.timeout) is not int or not 1 <= target.timeout <= 60 or target.encrypt is not True:
        raise ValueError("BIGQUERY_CONNECTION_INVALID")
    return target


def _client(target):
    info = _credential_info(target)
    try:
        from google.cloud import bigquery
        from google.oauth2 import service_account
    except ImportError:
        raise ValueError("BIGQUERY_DRIVER_NOT_INSTALLED") from None
    try:
        credentials = service_account.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/bigquery.readonly"])
    except (TypeError, ValueError):
        raise ValueError("BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID") from None
    # BigQuery's built-in Google HTTPS endpoint; never use user-defined URL.
    return bigquery.Client(project=target.project, credentials=credentials)


def test_connection(target):
    client = _client(target)
    try:
        if not target.dataset:
            first = next(iter(client.list_datasets(project=target.project, max_results=1,
                                                   timeout=target.timeout)), None)
            return {"success": True, "data": {"project": target.project, "dataset": "",
                                               "has_datasets": first is not None}}
        dataset = client.get_dataset(f"{target.project}.{target.dataset}", timeout=target.timeout)
        return {"success": True, "data": {"project": target.project, "dataset": dataset.dataset_id,
                                            "location": dataset.location}}
    except Exception as exc:
        return {"success": False, "code": _error_code(exc)}
    finally:
        client.close()


def _error_code(exc):
    try:
        from google.api_core import exceptions as errors
    except ImportError:
        return "BIGQUERY_CONNECTION_FAILED"
    if isinstance(exc, (errors.Forbidden, errors.Unauthorized)):
        return "BIGQUERY_PERMISSION_DENIED"
    if isinstance(exc, errors.NotFound):
        return "BIGQUERY_DATASET_NOT_FOUND"
    if isinstance(exc, (errors.DeadlineExceeded, errors.ServiceUnavailable)):
        return "BIGQUERY_UNAVAILABLE"
    return "BIGQUERY_CONNECTION_FAILED"


def _source(target, source):
    if not isinstance(source, dict) or set(source) != {"schema", "name", "type"} or \
       not isinstance(source.get("schema"), str) or not _DATASET.fullmatch(source["schema"]) or \
       (target.dataset and source["schema"] != target.dataset) or source.get("type") not in ("BASE TABLE", "VIEW") or \
       not isinstance(source.get("name"), str) or not _DATASET.fullmatch(source["name"]):
        raise ValueError("DATASET_SOURCE_INVALID")
    return f"{target.project}.{source['schema']}.{source['name']}"


def browse(target, query="", offset=0, limit=50, *, dataset=""):
    if not isinstance(query, str) or len(query) > 128 or type(offset) is not int or not 0 <= offset <= 2000 or \
       type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("DATASET_SEARCH_INVALID")
    client = _client(target)
    try:
        if dataset and (not _DATASET.fullmatch(dataset) or target.dataset and dataset != target.dataset):
            raise ValueError("DATASET_SOURCE_INVALID")
        selected = target.dataset or dataset
        if not selected:
            datasets = client.list_datasets(project=target.project, max_results=2101,
                                            page_size=100, timeout=target.timeout)
            items = sorted(({"schema": d.dataset_id, "name": d.dataset_id, "type": "DATASET"}
                            for d in datasets if _DATASET.fullmatch(d.dataset_id)
                            and query.casefold() in d.dataset_id.casefold()), key=lambda d: d["name"])
            return {"items": items[offset:offset+limit], "has_more": offset < 2000 and len(items)>offset+limit,
                    "offset": offset}
        # Client-side filter over a bounded metadata listing. No query job/billing.
        iterator = client.list_tables(f"{target.project}.{selected}", max_results=2101,
                                      page_size=100, timeout=target.timeout)
        items = []
        for table in iterator:
            if table.table_type not in ("TABLE", "VIEW"):
                continue
            if query.casefold() in table.table_id.casefold():
                items.append({"schema": selected, "name": table.table_id,
                              "type": "VIEW" if table.table_type == "VIEW" else "BASE TABLE"})
        items.sort(key=lambda item: (item["schema"], item["name"]))
        return {"items": items[offset:offset + limit], "has_more": offset < 2000 and len(items) > offset + limit,
                "offset": offset}
    finally:
        client.close()


def _table(client, target, source):
    table = client.get_table(_source(target, source), timeout=target.timeout)
    typ = "VIEW" if table.table_type == "VIEW" else "BASE TABLE"
    if typ != source["type"] or table.table_type not in ("TABLE", "VIEW"):
        raise ValueError("DATASET_SOURCE_INVALID")
    return table


def object_exists(target, source):
    client = _client(target)
    try:
        _table(client, target, source)
        return True
    finally:
        client.close()


def _printable(value):
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)[:256]


def preview(target, source, page=1, filters=None, sort=None, *, row_access=None):
    if type(page) is not int or not 1 <= page <= 2000:
        raise ValueError("DATASET_PAGE_INVALID")
    # Never bypass CoreAnalytics row access or charge for an arbitrary query job.
    if filters or sort or row_access is not None:
        raise ValueError("BIGQUERY_FILTER_OR_POLICY_UNSUPPORTED")
    client = _client(target)
    try:
        table = _table(client, target, source)
        if table.table_type == "VIEW":
            raise ValueError("BIGQUERY_VIEW_PREVIEW_UNSUPPORTED")
        if len(table.schema) > 512:
            raise ValueError("DATASET_TOO_MANY_COLUMNS")
        columns = [{"name": field.name, "type": field.field_type} for field in table.schema]
        supported = [field for field in table.schema if field.mode != "REPEATED" and field.field_type in _SCALAR][:30]
        if not supported:
            return {"columns": columns, "preview_columns": [], "rows": [], "has_more": False,
                    "omitted_columns": len(columns), "page": page, "stable_order": False}
        rows = list(client.list_rows(table, selected_fields=supported, start_index=(page-1)*50,
                                     max_results=51, timeout=target.timeout))
        return {"columns": columns,
                "preview_columns": [{"name": field.name, "type": field.field_type} for field in supported],
                "rows": [[_printable(cell) for cell in row] for row in rows[:50]],
                "has_more": len(rows) > 50, "omitted_columns": len(columns)-len(supported),
                "page": page, "stable_order": False}
    finally:
        client.close()


def bind_source(*args):
    # Pipeline execution is NOT enabled until a bounded BigQuery worker contract
    # and row-access/cost-control policies are implemented and tested.
    raise ValueError("BIGQUERY_PIPELINE_NOT_SUPPORTED")


def install():
    register(ConnectorSpec(kind="bigquery", capabilities=frozenset({"test", "browse", "preview", "read"}),
                           bind_source=bind_source, make_target=make_target, validate_target=validate_target,
                           test_connection=test_connection, browse=browse,
                           object_exists=object_exists, preview=preview))
