"""Session-authorized, healthcare-scoped Legacy BEAM revenue composition."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from decimal import Decimal, InvalidOperation
import json
import os
import re
from zoneinfo import ZoneInfo

from flask import Blueprint, jsonify, request
from requests import Timeout
from app.clients.core_api_client import CoreApiError, core_api
from app.services.auth_service import get_user_access_profile
from app.services.identity_provider import password_backend, pg_password_enabled
from app.services.session_security import SESSION_COOKIE, current_session

revenue_composition_bp = Blueprint("revenue_composition", __name__)
CATEGORIES = ("PP", "B2B", "BPJS")
ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,3}")
PERIOD_PATTERN = re.compile(r"[1-9][0-9]{3}-(0[1-9]|1[0-2])")


def healthcare_scope(user_id):
    scopes = json.loads(os.getenv("CORE_REVENUE_COMPOSITION_HEALTHCARE_SCOPE", "{}"))
    if not isinstance(scopes, dict):
        raise ValueError("Invalid scope configuration")
    ids = scopes.get(user_id, [])
    if not isinstance(ids, list) or any(
        not isinstance(item, str) or not ID_PATTERN.fullmatch(item) for item in ids
    ):
        raise ValueError("Invalid healthcare IDs")
    return tuple(dict.fromkeys(ids))


def number(value):
    try:
        result = Decimal(str(value))
        if result.is_finite() and abs(result) < Decimal("1e30"):
            return result
    except (InvalidOperation, ValueError):
        pass
    raise ValueError("Invalid BEAM numeric field")


def response_row(healthcare_id, period, years):
    response = core_api.revenue_composition(healthcare_id, period)
    if not isinstance(response, dict) or response.get("success") is False:
        raise ValueError("Invalid BEAM envelope")
    rows = response.get("data")
    if not isinstance(rows, list):
        raise ValueError("Missing BEAM result set")
    detail = None
    for row in rows:
        if not isinstance(row, dict) or row.get("success") is False:
            raise ValueError("Invalid BEAM result")
        is_total = row.get("IsTotal")
        if is_total in (1, True, "1"):
            continue
        if is_total not in (0, False, "0") or detail is not None:
            raise ValueError("Unexpected BEAM detail")
        if str(row.get("HealthcareID", "")).strip() != healthcare_id:
            raise ValueError("BEAM returned data outside the requested healthcare")
        if str(row.get("AsOfPeriod", "")).strip() != period:
            raise ValueError("BEAM returned a different period")
        if tuple(number(row.get(f"Year{i}")) for i in range(1, 4)) != years:
            raise ValueError("BEAM returned unexpected years")
        name = row.get("HealthcareName")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Missing healthcare name")
        amounts = []
        for i in range(1, 4):
            total = number(row.get(f"Y{i}_Total"))
            amounts.append({
                "total": total,
                "values": {key: number(row.get(f"Y{i}_{key}")) for key in CATEGORIES},
                "contributions": {
                    key: number(row.get(f"Y{i}_{key}_Pct")) if total != 0 else None
                    for key in CATEGORIES
                },
            })
        detail = {"id": healthcare_id, "name": name.strip(), "years": amounts}
    return detail


def authorized_total(rows):
    years = []
    for index in range(3):
        total = sum((row["years"][index]["total"] for row in rows), Decimal(0))
        values = {
            key: sum((row["years"][index]["values"][key] for row in rows), Decimal(0))
            for key in CATEGORIES
        }
        years.append({
            "total": total,
            "values": values,
            "contributions": {key: value * 100 / total if total else None for key, value in values.items()},
        })
    return years


@revenue_composition_bp.get("/api/dashboards/revenue-composition")
def revenue_composition():
    try:
        if pg_password_enabled() and not request.cookies.get(SESSION_COOKIE, "").startswith("pg."):
            return jsonify(message="Sign in to view Revenue Composition."), 401
        session = current_session()
        if not session or not session.get("user_id"):
            return jsonify(message="Sign in to view Revenue Composition."), 401
        user_id = str(session["user_id"])
        access = get_user_access_profile(user_id, backend=password_backend())
    except Exception:
        return jsonify(message="Your dashboard access could not be verified."), 503
    if not any(
        menu.get("menu_code") == "REVENUE_COMPOSITION" and menu.get("route_key") == "revenue_composition"
        for menu in access["menus"]
    ):
        return jsonify(message="You do not have access to Revenue Composition."), 403

    try:
        scope = healthcare_scope(user_id)
    except (ValueError, TypeError):
        return jsonify(message="Healthcare access is not configured correctly. Contact your administrator."), 503
    if not scope:
        return jsonify(message="No approved Healthcare scope is configured for this account. Contact your administrator."), 403

    latest = datetime.now(ZoneInfo("Asia/Jakarta")).strftime("%Y-%m")
    period = request.args.get("period", latest)
    healthcare_id = request.args.get("healthcare_id", "")
    if not PERIOD_PATTERN.fullmatch(period) or period > latest:
        return jsonify(message="Choose a valid period up to the current month."), 400
    if healthcare_id and healthcare_id not in scope:
        return jsonify(message="You do not have access to the selected Healthcare."), 403

    year = int(period[:4])
    years = (year - 2, year - 1, year)
    ids = (healthcare_id,) if healthcare_id else scope
    try:
        with ThreadPoolExecutor(max_workers=min(len(ids), 6)) as executor:
            rows = [row for row in executor.map(lambda id_: response_row(id_, period, years), ids) if row]
    except (CoreApiError, Timeout) as error:
        if isinstance(error, Timeout) or isinstance(error.__cause__, Timeout):
            return jsonify(message="BEAM RevenueComposition timed out. Please retry."), 504
        return jsonify(message="BEAM RevenueComposition is unavailable. Confirm that the SQL mode is installed, then retry."), 502
    except (ValueError, TypeError):
        return jsonify(message="BEAM RevenueComposition returned unexpected data. Confirm that the RevenueComposition SQL mode is installed, then retry."), 502

    return jsonify(
        period=period,
        years=years,
        scope=scope,
        rows=rows,
        total=authorized_total(rows) if rows else None,
    )


@revenue_composition_bp.after_request
def disable_cache(response):
    response.headers["Cache-Control"] = "private, no-store"
    return response
