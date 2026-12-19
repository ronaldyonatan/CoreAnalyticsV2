from __future__ import annotations

import json
import os
import re
import hmac
from urllib.parse import urlparse
import tempfile
from pathlib import Path
from typing import Any

from flask import (
    Blueprint,
    jsonify,
    request,
    g,
)

from app.clients.core_api_client import (
    core_api,
)
from app.services.management_pg_read_repository import (
    pg_management_reads,
    pg_management_reads_enabled,
)
from app.services.duplicate_voice_guard import (
    VoiceDuplicateError,
)
from app.services.enrollment_service import (
    enrollment_service,
)
from app.services.password_service import (
    hash_password,
    validate_password_policy,
)


from app.services.management_pg_group_candidate import (
    GroupCandidateDisabled, GroupCandidateDenied, GroupCandidateInvalid,
)

management_bp = Blueprint(
    "management",
    __name__,
    url_prefix="/api/management",
)


# PG preview security gate; BEAM/default behavior is deliberately unchanged.
_MANAGEMENT_PG_READ_PERMISSIONS = {
    'management.list_users': 'USER_MANAGEMENT',
    'management.get_user_groups': 'USER_MANAGEMENT',
    'management.get_user_access': 'USER_MANAGEMENT',
    'management.list_groups': 'GROUP_MANAGEMENT',
    'management.get_group': 'GROUP_MANAGEMENT',
    'management.get_group_menus': 'GROUP_MANAGEMENT',
}


# Phase 3G-C1-B is opt-in and localhost only. No frontend write is enabled
# until a suitable Origin + confidential CSRF header are provided.
_C1_ENDPOINTS = {
    'management.update_user_profile',
    'management.set_user_status',
    'management.unlock_user',
}


def _c1_http_guard(session):
    from app.services.management_pg_write_repository import c1_write_enabled, production_profile_write_enabled
    production_profile = (request.endpoint == 'management.update_user_profile'
                          and production_profile_write_enabled())
    if not production_profile and not c1_write_enabled():
        return jsonify({'success': False, 'code': 'PG_MANAGEMENT_WRITE_DISABLED'}), 503
    if not production_profile and (
        request.host not in (
            '127.0.0.1:5011',
            'localhost:5173',
            '127.0.0.1:5173',
        )
        or request.remote_addr not in ('127.0.0.1', '::1')
    ):
        return jsonify({'success': False, 'code': 'PG_C1_LOCAL_ONLY'}), 403
    # Reuse normal session-cookie CSRF validation and explicit origin allowlist.
    # request.host / remote_addr localhost restriction above remains intact.
    from app.services.session_security import valid_csrf
    if not valid_csrf():
        return jsonify({'success': False, 'code': 'PG_C1_CSRF_DENIED'}), 403
    g.pg_c1_actor_id = str(session['user_id'])
    g.pg_c1_session_id = str(session.get('session_id') or '')
    return None


def _c1_call(operation, **kwargs):
    from app.services.management_pg_write_repository import (
        pg_management_writes, C1InvalidInput, C1WriteDisabled,
    )
    try:
        result = getattr(pg_management_writes, operation)(
            **kwargs,
            actor_id=g.pg_c1_actor_id,
            session_id=g.pg_c1_session_id or None,
        )
    except C1WriteDisabled:
        return {'data': [{'success': False, 'code': 'PG_MANAGEMENT_WRITE_DISABLED'}]}
    except C1InvalidInput as exc:
        return {'data': [{'success': False, 'code': str(exc)}]}
    except Exception as exc:
        # PostgreSQL unique-violation code, without leaking DB exception details.
        if getattr(exc, 'sqlstate', None) == '23505':
            return {'data': [{'success': False, 'code': 'EMAIL_EXISTS'}]}
        raise RuntimeError('PG_C1_WRITE_FAILED') from None
    return result


# C1 GROUP ROUTING TEST ONLY BEGIN
# Independent database and session domain. Not a production migration.
_C1_GROUP_ROUTE_ENDPOINTS = frozenset({
    'management.save_user_groups', 'management.create_group',
    'management.update_group', 'management.set_group_status',
    'management.save_group_menus',
    'management.list_groups', 'management.get_group',
    'management.get_group_menus',
})


def _c1_group_test_requested():
    return (os.getenv('CORE_C1_GROUP_CANDIDATE') == 'YES_LOCAL_TEST_ONLY'
            and request.method in ('GET', 'POST', 'PUT', 'PATCH')
            and request.endpoint in _C1_GROUP_ROUTE_ENDPOINTS)


def _c1_group_test_guard():
    from app.services.management_pg_group_candidate import _candidate_enabled
    from app.services.management_pg_group_test_session_verifier import verify_pg_test_session
    from app.services.session_security import valid_csrf
    if not _candidate_enabled():
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    if (request.host not in ('localhost:5011', '127.0.0.1:5011')
            or request.remote_addr not in ('127.0.0.1', '::1')):
        return jsonify({'success': False, 'code': 'C1_GROUP_LOCAL_ONLY'}), 403
    if request.method != 'GET' and not valid_csrf():
        return jsonify({'success': False, 'code': 'C1_GROUP_CSRF_DENIED'}), 403
    cookie = request.cookies.get('core_session', '')
    if not cookie.startswith('pg.'):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    try:
        identity = verify_pg_test_session(cookie)
    except Exception:
        return jsonify({'success': False, 'code': 'SESSION_UNAVAILABLE'}), 503
    if (not isinstance(identity, dict)
            or identity.get('database') != os.environ['CORE_C1_GROUP_PG_DATABASE']
            or not identity.get('user_id') or not identity.get('session_id')):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    g.c1_group_test_verified = True
    g.c1_group_test_actor_id = identity['user_id']
    g.c1_group_test_session_id = identity['session_id']
    if request.method == 'GET':
        from app.services.management_pg_group_read_candidate import can_read_group_management
        try:
            allowed = can_read_group_management(identity['user_id'], identity['session_id'])
        except Exception:
            return jsonify({'success': False, 'code': 'C1_GROUP_READ_UNAVAILABLE'}), 503
        if not allowed:
            return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_READ_DENIED'}), 403
    return None


def _c1_group_route_call(method, **kwargs):
    if _c1_group_test_requested():
        from app.services.management_pg_group_candidate import (
            GroupCandidateDenied, pg_group_candidate,
        )
        if not getattr(g, 'c1_group_test_verified', False):
            raise GroupCandidateDenied('GROUP_MANAGEMENT_WRITE_DENIED')
        return getattr(pg_group_candidate, method)(
            **kwargs, actor_id=g.c1_group_test_actor_id,
            session_id=g.c1_group_test_session_id,
        )
    return getattr(core_api, method)(**kwargs)


# C1 GROUP READ ROUTING TEST ONLY (part of C1 GROUP routing guard)
def _c1_group_read_client():
    if _c1_group_test_requested():
        if not getattr(g, 'c1_group_test_verified', False):
            from app.services.management_pg_group_candidate import GroupCandidateDenied
            raise GroupCandidateDenied('GROUP_MANAGEMENT_READ_DENIED')
        from app.services.management_pg_group_read_candidate import GroupPgReadCandidate
        return GroupPgReadCandidate(g.c1_group_test_actor_id, g.c1_group_test_session_id)
    return _management_read_client()


# C1 GROUP ROUTING TEST ONLY END


@management_bp.before_request
def _guard_pg_management():
    if _c1_group_test_requested():
        return _c1_group_test_guard()
    # Fail closed if PG preview is explicitly requested but misconfigured.
    if os.getenv('CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER', '').strip().lower() != 'postgres':
        return None
    if not pg_management_reads_enabled():
        return jsonify({'success': False, 'code': 'PG_MANAGEMENT_CONFIG_INVALID'}), 503

    from app.services.session_security import current_session
    from app.services.identity_pg_repository import identity_pg

    if not request.cookies.get('core_session', '').startswith('pg.'):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    try:
        session = current_session()
    except Exception:
        return jsonify({'success': False, 'code': 'SESSION_UNAVAILABLE'}), 503
    if not session or not session.get('user_id'):
        return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401

    native_membership_write = request.method == 'PUT' and request.endpoint == 'management.save_user_groups'
    native_group_write = (request.method, request.endpoint) in (
        ('PUT', 'management.save_group_menus'),
        ('POST', 'management.create_group'),
    )
    if native_membership_write or native_group_write:
        from app.services.session_security import valid_csrf

        if not valid_csrf():
            return jsonify(success=False, code='PG_C1_CSRF_DENIED',
                           message='Sesi tidak dapat diverifikasi. Silakan masuk kembali.'), 403
        if not session.get('session_id'):
            return jsonify(success=False, code='SESSION_INVALID'), 401
        g.pg_group_write_session_id = session['session_id']

    is_c1 = request.method != 'GET' and request.endpoint in globals().get('_C1_ENDPOINTS', ())
    if request.method != 'GET' and not (is_c1 or native_membership_write or native_group_write):
        return jsonify({'success': False, 'code': 'PG_MANAGEMENT_WRITE_DISABLED'}), 503
    if is_c1:
        # CSRF and local-only checks must precede permission checks and SQL.
        check = _c1_http_guard(session)
        if check is not None:
            return check

    required = ('USER_MANAGEMENT' if is_c1 or native_membership_write else
                'GROUP_MANAGEMENT' if native_group_write else
                _MANAGEMENT_PG_READ_PERMISSIONS.get(request.endpoint))
    if required is None:
        return jsonify({'success': False, 'code': 'PG_MANAGEMENT_ROUTE_NOT_MIGRATED'}), 503
    try:
        access = identity_pg.get_user_access(str(session['user_id']))
        rows = _data_rows(access)
        row = rows[0] if rows else None
        if not row or row.get('success') is not True:
            return jsonify({'success': False, 'code': 'ACCESS_UNAVAILABLE'}), 503
        raw = row.get('menus_json')
        menus = json.loads(raw) if isinstance(raw, str) else raw
        if not isinstance(menus, list):
            return jsonify({'success': False, 'code': 'ACCESS_UNAVAILABLE'}), 503
        allowed = any(
            isinstance(menu, dict) and menu.get('menu_code') == required
            for menu in menus
        )
    except Exception:
        return jsonify({'success': False, 'code': 'ACCESS_UNAVAILABLE'}), 503
    if not allowed:
        return jsonify({'success': False, 'code': 'MANAGEMENT_ACCESS_DENIED'}), 403

    if is_c1:
        from app.services.management_pg_authorization import (
            can_edit_user_management,
        )

        try:
            permitted = can_edit_user_management(
                str(session['user_id'])
            )
        except Exception:
            return jsonify({
                'success': False,
                'code': 'MANAGEMENT_WRITE_ACCESS_UNAVAILABLE'
            }), 503

        if not permitted:
            return jsonify({
                'success': False,
                'code': 'MANAGEMENT_WRITE_ACCESS_DENIED'
            }), 403

    return None


def _management_read_client():
    """Opt-in PG only for six GET methods; all mutations still call core_api."""
    return pg_management_reads if pg_management_reads_enabled() else core_api


def _data_rows(
    response: Any,
) -> list[dict[str, Any]]:
    if not isinstance(
        response,
        dict,
    ):
        return []

    data = response.get("data")

    if isinstance(data, list):
        return [
            row
            for row in data
            if isinstance(row, dict)
        ]

    if isinstance(data, dict):
        return [data]

    return []


def _first_data_row(
    response: Any,
) -> dict[str, Any] | None:
    if not isinstance(
        response,
        dict,
    ):
        return None

    data = response.get("data")

    if isinstance(data, list):
        if (
            data
            and isinstance(
                data[0],
                dict,
            )
        ):
            return data[0]

        return None

    if isinstance(data, dict):
        return data

    return None


# =============================================================
# USER DIRECTORY
# GET /api/management/users
#
# Query:
#   page=1
#   page_size=20
#   search=
#   status=all|active|inactive
# =============================================================
@management_bp.route(
    "/users",
    methods=["GET"],
)
def list_users():
    try:
        try:
            page = max(
                1,
                int(
                    request.args.get(
                        "page",
                        "1",
                    )
                ),
            )
        except (TypeError, ValueError):
            page = 1

        try:
            page_size = int(
                request.args.get(
                    "page_size",
                    "20",
                )
            )
        except (TypeError, ValueError):
            page_size = 20

        page_size = min(
            100,
            max(
                1,
                page_size,
            ),
        )

        search = str(
            request.args.get(
                "search",
                "",
            )
            or ""
        ).strip()

        status = str(
            request.args.get(
                "status",
                "all",
            )
            or "all"
        ).strip().lower()

        if status not in {
            "all",
            "active",
            "inactive",
        }:
            return jsonify({
                "success": False,
                "code": "INVALID_STATUS_FILTER",
                "message": (
                    "Status harus all, active, "
                    "atau inactive."
                ),
            }), 400

        result = (
            _management_read_client().list_users(
                page=page,
                page_size=page_size,
                search=search,
                status=status,
            )
        )

        rows = _data_rows(
            result
        )

        if not rows:
            return jsonify({
                "success": True,
                "page": page,
                "page_size": page_size,
                "total_items": 0,
                "total_pages": 0,
                "summary": {
                    "total_users": 0,
                    "active_users": 0,
                    "inactive_users": 0,
                    "voice_enrolled": 0,
                },
                "items": [],
            }), 200

        metadata = rows[0]

        items: list[
            dict[str, Any]
        ] = []

        for row in rows:
            user_id = row.get(
                "user_id"
            )

            # SQL can return a metadata-only row for an empty filter.
            if not user_id:
                continue

            items.append({
                "user_id":
                    user_id,
                "username":
                    row.get("username"),
                "display_name":
                    row.get(
                        "display_name"
                    ),
                "email":
                    row.get(
                        "email"
                    ),
                "is_active":
                    bool(
                        row.get(
                            "is_active"
                        )
                    ),
                "is_locked":
                    bool(
                        row.get(
                            "is_locked"
                        )
                    ),
                "failed_login_count":
                    int(
                        row.get(
                            "failed_login_count"
                        )
                        or 0
                    ),
                "locked_at":
                    row.get(
                        "locked_at"
                    ),
                "lock_reason":
                    row.get(
                        "lock_reason"
                    ),
                "last_failed_login_at":
                    row.get(
                        "last_failed_login_at"
                    ),
                "created_at":
                    row.get(
                        "created_at"
                    ),
                "updated_at":
                    row.get(
                        "updated_at"
                    ),
                "voice_enrolled":
                    bool(
                        row.get(
                            "voice_enrolled"
                        )
                    ),
                "voice_profile_id":
                    row.get(
                        "voice_profile_id"
                    ),
                "voice_sample_count":
                    row.get(
                        "voice_sample_count"
                    ),
                "voice_threshold":
                    row.get(
                        "voice_threshold"
                    ),
                "voice_model_name":
                    row.get(
                        "voice_model_name"
                    ),
                "voice_model_version":
                    row.get(
                        "voice_model_version"
                    ),
            })

        return jsonify({
            "success": True,
            "page":
                int(
                    metadata.get(
                        "page"
                    )
                    or page
                ),
            "page_size":
                int(
                    metadata.get(
                        "page_size"
                    )
                    or page_size
                ),
            "total_items":
                int(
                    metadata.get(
                        "total_items"
                    )
                    or 0
                ),
            "total_pages":
                int(
                    metadata.get(
                        "total_pages"
                    )
                    or 0
                ),
            "summary": {
                "total_users":
                    int(
                        metadata.get(
                            "summary_total_users"
                        )
                        or 0
                    ),
                "active_users":
                    int(
                        metadata.get(
                            "summary_active_users"
                        )
                        or 0
                    ),
                "inactive_users":
                    int(
                        metadata.get(
                            "summary_inactive_users"
                        )
                        or 0
                    ),
                "voice_enrolled":
                    int(
                        metadata.get(
                            "summary_voice_enrolled"
                        )
                        or 0
                    ),
            },
            "items":
                items,
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code":
                "USER_LIST_ERROR",
            "message":
                str(exc),
        }), 500


# =============================================================
# USER PROFILE UPDATE
# PATCH /api/management/users/<user_id>/profile
#
# JSON:
#   {"display_name": "...", "email": "..."}
# Username and UserID intentionally remain immutable in this endpoint.
# =============================================================
@management_bp.route(
    "/users/<user_id>/profile",
    methods=["PATCH"],
)
def update_user_profile(
    user_id: str,
):
    body = request.get_json(silent=True) or {}

    display_name = str(
        body.get("display_name") or ""
    ).strip()
    email = str(
        body.get("email") or ""
    ).strip()

    if not display_name:
        return jsonify({
            "success": False,
            "code": "DISPLAY_NAME_REQUIRED",
            "message": "Display name wajib diisi.",
        }), 400

    if len(display_name) > 200:
        return jsonify({
            "success": False,
            "code": "DISPLAY_NAME_TOO_LONG",
            "message": "Display name maksimal 200 karakter.",
        }), 400

    if not email:
        return jsonify({
            "success": False,
            "code": "EMAIL_REQUIRED",
            "message": "Email wajib diisi.",
        }), 400

    if (
        len(email) > 320
        or re.fullmatch(
            r"[^\s@]+@[^\s@]+\.[^\s@]+",
            email,
        ) is None
    ):
        return jsonify({
            "success": False,
            "code": "EMAIL_INVALID",
            "message": "Format email tidak valid.",
        }), 400

    try:
        result = (_c1_call('update_user_profile', user_id=user_id,
                           display_name=display_name, email=email)
                  if os.getenv('CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER', '').lower() == 'postgres'
                  else core_api.update_user_profile(user_id=user_id,
                                                    display_name=display_name, email=email))
        row = _first_data_row(result)

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": "Core API tidak mengembalikan data user.",
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            if code == "USER_NOT_FOUND":
                status_code = 404
            elif code in {"EMAIL_EXISTS", "USER_DUPLICATE"}:
                status_code = 409
            else:
                status_code = 400
            return jsonify(row), status_code

        return jsonify({
            "success": True,
            "code": row.get("code", "USER_UPDATED"),
            "message": row.get(
                "message",
                "Profil user berhasil diperbarui.",
            ),
            "user": {
                "user_id": row.get("user_id"),
                "username": row.get("username"),
                "display_name": row.get("display_name"),
                "email": row.get("email"),
                "is_active": bool(row.get("is_active")),
                "is_locked": bool(row.get("is_locked")),
                "failed_login_count": int(
                    row.get("failed_login_count") or 0
                ),
                "locked_at": row.get("locked_at"),
                "lock_reason": row.get("lock_reason"),
                "last_failed_login_at": row.get(
                    "last_failed_login_at"
                ),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            },
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code": "USER_UPDATE_ERROR",
            "message": str(exc),
        }), 500


# =============================================================
# USER ACTIVE / INACTIVE
# PATCH /api/management/users/<user_id>/status
#
# JSON:
#   {"is_active": true}
# =============================================================
@management_bp.route(
    "/users/<user_id>/status",
    methods=["PATCH"],
)
def set_user_status(
    user_id: str,
):
    body = (
        request.get_json(
            silent=True
        )
        or {}
    )

    if "is_active" not in body:
        return jsonify({
            "success": False,
            "code":
                "IS_ACTIVE_REQUIRED",
            "message":
                "is_active wajib diisi.",
        }), 400

    raw_value = body.get(
        "is_active"
    )

    if isinstance(
        raw_value,
        bool,
    ):
        is_active = raw_value
    elif raw_value in (
        0,
        1,
        "0",
        "1",
    ):
        is_active = (
            str(raw_value)
            == "1"
        )
    else:
        return jsonify({
            "success": False,
            "code":
                "INVALID_IS_ACTIVE",
            "message":
                (
                    "is_active harus "
                    "boolean."
                ),
        }), 400

    try:
        result = (_c1_call('set_user_active', user_id=user_id, is_active=is_active)
                  if os.getenv('CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER', '').lower() == 'postgres'
                  else core_api.set_user_active(user_id=user_id, is_active=is_active))

        row = _first_data_row(
            result
        )

        if not row:
            return jsonify({
                "success": False,
                "code":
                    "INVALID_CORE_RESPONSE",
                "message":
                    (
                        "Core API tidak "
                        "mengembalikan data."
                    ),
            }), 502

        if row.get(
            "success"
        ) is False:
            code = str(
                row.get("code")
                or ""
            )

            status_code = (
                404
                if code
                == "USER_NOT_FOUND"
                else 400
            )

            return jsonify(
                row
            ), status_code

        return jsonify({
            "success": True,
            "code":
                row.get(
                    "code"
                ),
            "message":
                row.get(
                    "message"
                ),
            "user": {
                "user_id":
                    row.get(
                        "user_id"
                    ),
                "username":
                    row.get(
                        "username"
                    ),
                "display_name":
                    row.get(
                        "display_name"
                    ),
                "email":
                    row.get(
                        "email"
                    ),
                "is_active":
                    bool(
                        row.get(
                            "is_active"
                        )
                    ),
                "is_locked":
                    bool(
                        row.get(
                            "is_locked"
                        )
                    ),
                "failed_login_count":
                    int(
                        row.get(
                            "failed_login_count"
                        )
                        or 0
                    ),
                "locked_at":
                    row.get(
                        "locked_at"
                    ),
                "lock_reason":
                    row.get(
                        "lock_reason"
                    ),
                "created_at":
                    row.get(
                        "created_at"
                    ),
                "updated_at":
                    row.get(
                        "updated_at"
                    ),
            },
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code":
                "USER_STATUS_UPDATE_ERROR",
            "message":
                str(exc),
        }), 500


# =============================================================
# USER UNLOCK
# POST /api/management/users/<user_id>/unlock
#
# This endpoint belongs to Management Center. When session/RBAC
# is enabled, protect it with the administrator permission.
# =============================================================
@management_bp.route(
    "/users/<user_id>/unlock",
    methods=["POST"],
)
def unlock_user(
    user_id: str,
):
    try:
        result = (_c1_call('unlock_user', user_id=user_id)
                  if os.getenv('CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER', '').lower() == 'postgres'
                  else core_api.unlock_user(user_id=user_id))
        row = _first_data_row(result)

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": "Core API tidak mengembalikan data.",
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "USER_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "code": row.get("code", "USER_UNLOCKED"),
            "message": row.get(
                "message",
                "Account berhasil di-unlock.",
            ),
            "user": {
                "user_id": row.get("user_id"),
                "username": row.get("username"),
                "display_name": row.get("display_name"),
                "email": row.get("email"),
                "is_active": bool(row.get("is_active")),
                "is_locked": bool(row.get("is_locked")),
                "failed_login_count": int(
                    row.get("failed_login_count") or 0
                ),
                "locked_at": row.get("locked_at"),
                "lock_reason": row.get("lock_reason"),
            },
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code": "USER_UNLOCK_ERROR",
            "message": str(exc),
        }), 500


# =============================================================
# USER GROUP ACCESS
# GET /api/management/users/<user_id>/groups
# PUT /api/management/users/<user_id>/groups
# GET /api/management/users/<user_id>/access
# =============================================================
@management_bp.route(
    "/users/<user_id>/groups",
    methods=["GET"],
)
def get_user_groups(
    user_id: str,
):
    try:
        rows = _data_rows(
            _management_read_client().get_user_groups(user_id)
        )

        if rows and rows[0].get("success") is False:
            first = rows[0]
            code = str(first.get("code") or "")
            return jsonify(first), (
                404 if code == "USER_NOT_FOUND" else 400
            )

        items: list[dict[str, Any]] = []
        for row in rows:
            if not row.get("group_id"):
                continue

            items.append({
                "group_id": row.get("group_id"),
                "group_code": row.get("group_code"),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "is_assigned": bool(row.get("is_assigned")),
            })

        return jsonify({
            "success": True,
            "user_id": user_id,
            "items": items,
            "assigned_count": sum(
                1 for item in items
                if item["is_assigned"]
            ),
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code": "USER_GROUP_GET_ERROR",
            "message": str(exc),
            "items": [],
        }), 500


@management_bp.route(
    "/users/<user_id>/groups",
    methods=["PUT"],
)
def save_user_groups(
    user_id: str,
):
    body = request.get_json(silent=True) or {}

    if "group_ids" not in body:
        return jsonify({
            "success": False,
            "code": "GROUP_IDS_REQUIRED",
            "message": "group_ids wajib dikirim dalam bentuk array.",
        }), 400

    raw_group_ids = body.get("group_ids")
    if not isinstance(raw_group_ids, list):
        return jsonify({
            "success": False,
            "code": "INVALID_GROUP_IDS",
            "message": "group_ids harus berupa array.",
        }), 400

    group_ids: list[str] = []
    for value in raw_group_ids:
        group_id = str(value or "").strip()
        if not group_id:
            return jsonify({
                "success": False,
                "code": "INVALID_GROUP_ID",
                "message": (
                    "group_ids tidak boleh berisi nilai kosong."
                ),
            }), 400

        if group_id not in group_ids:
            group_ids.append(group_id)

    if getattr(g, 'pg_group_write_session_id', None):
        from uuid import UUID
        from app.services.identity_pg_repository import _connect

        try:
            target_id = UUID(user_id)
            groups = list(dict.fromkeys(UUID(group_id) for group_id in group_ids))
        except ValueError:
            return jsonify(success=False, code='INVALID_GROUP_IDS',
                           message='ID pengguna atau grup tidak valid.'), 400
        try:
            with _connect(write=True) as conn:
                row = conn.execute(
                    'SELECT ca_identity.save_user_group_memberships(%s, %s, %s::uuid[]) AS code',
                    (UUID(str(g.pg_group_write_session_id)), target_id, groups),
                ).fetchone()
        except Exception:
            return jsonify(success=False, code='PG_GROUP_WRITE_UNAVAILABLE',
                           message='Penyimpanan Group Access PostgreSQL belum tersedia.'), 503

        code = row['code']
        if code == 'USER_GROUP_SAVED':
            return jsonify(success=True, code=code, user_id=user_id, group_count=len(groups))
        messages = {
            'GROUP_MANAGEMENT_WRITE_DENIED': (403, 'Akun Anda memerlukan izin edit Group Management.'),
            'SELF_GROUP_CHANGE_DENIED': (403, 'Minta admin lain untuk mengubah grup akun Anda.'),
            'USER_NOT_FOUND': (404, 'Pengguna tidak ditemukan.'),
            'GROUP_INACTIVE_OR_NOT_FOUND': (400, 'Satu atau lebih grup baru sudah tidak aktif atau tidak ditemukan.'),
        }
        status, message = messages.get(code, (400, 'Daftar grup tidak valid.'))
        return jsonify(success=False, code=code, message=message), status

    try:
        row = _first_data_row(
            _c1_group_route_call("save_user_groups",
                user_id=user_id,
                group_ids=group_ids,
            )
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": (
                    "Core API tidak mengembalikan hasil "
                    "penyimpanan group access."
                ),
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "USER_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "code": row.get(
                "code",
                "USER_GROUP_SAVED",
            ),
            "message": row.get(
                "message",
                "User group access berhasil disimpan.",
            ),
            "user_id": row.get("user_id") or user_id,
            "group_count": int(
                row.get("group_count") or len(group_ids)
            ),
        }), 200

    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "USER_GROUP_SAVE_ERROR",
            "message": str(exc),
        }), 500


def _json_array(
    value: Any,
) -> list[dict[str, Any]]:
    if isinstance(value, list):
        return [
            item for item in value
            if isinstance(item, dict)
        ]

    if not isinstance(value, str) or not value.strip():
        return []

    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return []

    if not isinstance(parsed, list):
        return []

    return [
        item for item in parsed
        if isinstance(item, dict)
    ]


@management_bp.route(
    "/users/<user_id>/access",
    methods=["GET"],
)
def get_user_access(
    user_id: str,
):
    try:
        row = _first_data_row(
            _management_read_client().get_user_access(user_id)
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": "Core API tidak mengembalikan access profile.",
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "USER_NOT_FOUND" else 400
            )

        groups = _json_array(row.get("groups_json"))
        menus = _json_array(row.get("menus_json"))

        return jsonify({
            "success": True,
            "user_id": row.get("user_id") or user_id,
            "access": {
                "groups": groups,
                "menus": menus,
            },
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code": "USER_ACCESS_GET_ERROR",
            "message": str(exc),
        }), 500


# =============================================================
# USER REGISTER
# POST /api/management/users/register
# =============================================================
@management_bp.route(
    "/users/register",
    methods=["POST"],
)
def register_user():
    body = (
        request.get_json(
            silent=True
        )
        or {}
    )

    username = str(
        body.get("username")
        or ""
    ).strip()

    display_name = str(
        body.get("display_name")
        or ""
    ).strip()

    email = str(
        body.get("email")
        or ""
    ).strip()

    password = str(
        body.get("password")
        or ""
    )

    if not username:
        return jsonify({
            "success": False,
            "code":
                "USERNAME_REQUIRED",
            "message":
                "Username wajib diisi.",
        }), 400

    if not display_name:
        return jsonify({
            "success": False,
            "code":
                "DISPLAY_NAME_REQUIRED",
            "message":
                "Display name wajib diisi.",
        }), 400

    if not email:
        return jsonify({
            "success": False,
            "code":
                "EMAIL_REQUIRED",
            "message":
                "Email wajib diisi.",
        }), 400

    if (
        len(email) > 320
        or re.fullmatch(
            r"[^\s@]+@[^\s@]+\.[^\s@]+",
            email,
        ) is None
    ):
        return jsonify({
            "success": False,
            "code":
                "EMAIL_INVALID",
            "message":
                "Format email tidak valid.",
        }), 400

    (
        password_is_valid,
        password_policy_code,
        password_policy_message,
    ) = validate_password_policy(
        password
    )

    if not password_is_valid:
        return jsonify({
            "success": False,
            "code":
                password_policy_code,
            "message":
                password_policy_message,
        }), 400

    try:
        password_hash = (
            hash_password(
                password
            )
        )

        result = (
            core_api
            .register_user(
                username=username,
                display_name=(
                    display_name
                ),
                email=email,
                password_hash=(
                    password_hash
                ),
            )
        )

        row = _first_data_row(
            result
        )

        if not row:
            return jsonify({
                "success": False,
                "code":
                    "INVALID_CORE_RESPONSE",
                "message":
                    (
                        "Core API tidak "
                        "mengembalikan data user."
                    ),
            }), 502

        if row.get("success") is False:
            return jsonify(
                row
            ), 400

        # IMPORTANT:
        # Never expose password_hash to React.
        return jsonify({
            "success": True,
            "code":
                row.get(
                    "code",
                    "USER_REGISTERED",
                ),
            "message":
                row.get(
                    "message",
                    (
                        "User berhasil "
                        "didaftarkan."
                    ),
                ),
            "user": {
                "user_id":
                    row.get("user_id"),
                "username":
                    row.get("username"),
                "display_name":
                    row.get(
                        "display_name"
                    ),
                "email":
                    row.get(
                        "email"
                    ),
                "is_active":
                    row.get(
                        "is_active"
                    ),
            },
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code":
                "USER_REGISTER_ERROR",
            "message":
                str(exc),
        }), 500


# =============================================================
# VOICE ENROLLMENT
# POST /api/management/voice/enroll
#
# multipart/form-data:
#   user_id
#   samples = 5 audio files
# =============================================================
@management_bp.route(
    "/voice/enroll",
    methods=["POST"],
)
def enroll_voice():
    user_id = str(
        request.form.get(
            "user_id"
        )
        or ""
    ).strip()

    files = (
        request.files
        .getlist("samples")
    )

    if not user_id:
        return jsonify({
            "success": False,
            "code":
                "USER_ID_REQUIRED",
            "message":
                "User ID wajib diisi.",
        }), 400

    if len(files) < 5:
        return jsonify({
            "success": False,
            "code":
                "MINIMUM_5_SAMPLES",
            "message":
                (
                    "Minimal 5 sample "
                    "suara diperlukan."
                ),
        }), 400

    temp_paths: list[str] = []

    try:
        # Save browser blobs temporarily.
        for index, audio_file in enumerate(
            files,
            start=1,
        ):
            original_name = (
                audio_file.filename
                or (
                    f"sample_"
                    f"{index}.webm"
                )
            )

            suffix = (
                Path(
                    original_name
                ).suffix
                or ".webm"
            )

            fd, temp_path = (
                tempfile.mkstemp(
                    prefix=(
                        "core_ui_enroll_"
                        f"{index:03d}_"
                    ),
                    suffix=suffix,
                )
            )

            os.close(fd)

            audio_file.save(
                temp_path
            )

            temp_paths.append(
                temp_path
            )

        result = (
            enrollment_service
            .enroll_from_files(
                user_id=user_id,
                audio_paths=temp_paths,
            )
        )

        return jsonify(
            result
        ), 200

    # =========================================================
    # DUPLICATE VOICE
    #
    # This MUST be before generic Exception.
    # =========================================================
    except VoiceDuplicateError as exc:
        return jsonify({
            "success": False,
            "code":
                "VOICE_ALREADY_REGISTERED",
            "message":
                (
                    "Voice identity sudah "
                    "terdaftar pada account lain."
                ),
            # Useful for Admin Center.
            # If you later expose this endpoint outside admin,
            # you may remove conflict details.
            "conflict":
                exc.conflict,
        }), 409

    except ValueError as exc:
        return jsonify({
            "success": False,
            "code":
                "VOICE_ENROLL_INVALID",
            "message":
                str(exc),
        }), 400

    except Exception as exc:
        return jsonify({
            "success": False,
            "code":
                "VOICE_ENROLL_ERROR",
            "message":
                str(exc),
        }), 500

    finally:
        # Browser upload temporary files.
        # Permanent enrollment WAVs are already copied
        # by voice_storage into storage/voice/...
        for temp_path in temp_paths:
            try:
                Path(
                    temp_path
                ).unlink(
                    missing_ok=True
                )
            except Exception:
                pass


# =============================================================
# GET ACTIVE VOICE PROFILE FOR ONE USER
# GET /api/management/users/<user_id>/voice-profile
# =============================================================
@management_bp.route(
    "/users/<user_id>/voice-profile",
    methods=["GET"],
)
def get_voice_profile(
    user_id: str,
):
    try:
        result = (
            core_api
            .get_voice_profile(
                user_id
            )
        )

        row = _first_data_row(
            result
        )

        if not row:
            return jsonify({
                "success": True,
                "voice_profile": None,
            }), 200

        if row.get(
            "success"
        ) is False:
            return jsonify(
                row
            ), 400

        # Embedding is backend-only.
        row.pop(
            "centroid_embedding_base64",
            None,
        )

        return jsonify({
            "success": True,
            "voice_profile":
                row,
        }), 200

    except Exception as exc:
        return jsonify({
            "success": False,
            "code":
                "VOICE_PROFILE_GET_ERROR",
            "message":
                str(exc),
        }), 500

# =============================================================
# GROUP MANAGEMENT
# =============================================================

def _make_group_code(
    group_name: str,
) -> str:
    """Create the CoreGroupCreate code when the UI sends only a name."""
    code = re.sub(
        r"[^A-Z0-9]+",
        "_",
        str(group_name or "").upper(),
    ).strip("_")

    # SQL @CoreGroupCode is varchar(50).
    code = code[:50].rstrip("_")
    return code or "GROUP"


@management_bp.route(
    "/groups",
    methods=["GET"],
)
def list_groups():
    try:
        try:
            page = max(
                1,
                int(request.args.get("page", "1")),
            )
        except (TypeError, ValueError):
            page = 1

        try:
            page_size = int(
                request.args.get("page_size", "20")
            )
        except (TypeError, ValueError):
            page_size = 20

        page_size = min(
            100,
            max(1, page_size),
        )
        search = str(
            request.args.get("search", "") or ""
        ).strip()
        status = str(
            request.args.get("status", "all") or "all"
        ).strip().lower()

        if status not in {
            "all",
            "active",
            "inactive",
        }:
            return jsonify({
                "success": False,
                "code": "INVALID_STATUS_FILTER",
                "message": (
                    "Status harus all, active, atau inactive."
                ),
            }), 400

        rows = _data_rows(
            _c1_group_read_client().list_groups(
                page=page,
                page_size=page_size,
                search=search,
                status=status,
            )
        )

        if not rows:
            return jsonify({
                "success": True,
                "page": page,
                "page_size": page_size,
                "total_items": 0,
                "total_pages": 0,
                "summary": {
                    "total_groups": 0,
                    "active_groups": 0,
                    "inactive_groups": 0,
                },
                "items": [],
            }), 200

        metadata = rows[0]
        items: list[dict[str, Any]] = []

        for row in rows:
            if not row.get("group_id"):
                continue

            items.append({
                "group_id": row.get("group_id"),
                "group_code": row.get("group_code"),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "user_count": int(
                    row.get("user_count") or 0
                ),
                "menu_count": int(
                    row.get("menu_count") or 0
                ),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            })

        return jsonify({
            "success": True,
            "page": int(
                metadata.get("page") or page
            ),
            "page_size": int(
                metadata.get("page_size") or page_size
            ),
            "total_items": int(
                metadata.get("total_items") or 0
            ),
            "total_pages": int(
                metadata.get("total_pages") or 0
            ),
            "summary": {
                "total_groups": int(
                    metadata.get("summary_total_groups") or 0
                ),
                "active_groups": int(
                    metadata.get("summary_active_groups") or 0
                ),
                "inactive_groups": int(
                    metadata.get("summary_inactive_groups") or 0
                ),
            },
            "items": items,
        }), 200

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_READ_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_LIST_ERROR",
            "message": str(exc),
        }), 500


@management_bp.route(
    "/groups/<group_id>",
    methods=["GET"],
)
def get_group(
    group_id: str,
):
    try:
        row = _first_data_row(
            _c1_group_read_client().get_group(group_id)
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "GROUP_NOT_FOUND",
                "message": "Group tidak ditemukan.",
            }), 404

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "GROUP_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "group": {
                "group_id": row.get("group_id"),
                "group_code": row.get("group_code"),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "user_count": int(
                    row.get("user_count") or 0
                ),
                "menu_count": int(
                    row.get("menu_count") or 0
                ),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            },
        }), 200

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_READ_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_GET_ERROR",
            "message": str(exc),
        }), 500


@management_bp.route(
    "/groups",
    methods=["POST"],
)
def create_group():
    body = request.get_json(silent=True) or {}
    native_session = getattr(g, 'pg_group_write_session_id', None)
    if native_session and (not isinstance(body, dict) or any(
        not isinstance(body.get(key, ''), str) or '\x00' in body.get(key, '')
        for key in ('group_name', 'group_code', 'description')
    )):
        return jsonify(success=False, code='INVALID_GROUP_INPUT',
                       message='Nama, kode, dan deskripsi grup harus berupa teks.'), 400
    group_name = str(
        body.get("group_name") or ""
    ).strip()
    description = str(
        body.get("description") or ""
    ).strip()
    group_code = str(
        body.get("group_code") or ""
    ).strip().upper()

    if not group_name:
        return jsonify({
            "success": False,
            "code": "GROUP_NAME_REQUIRED",
            "message": "Group name wajib diisi.",
        }), 400

    # Support clients that omit the code, but never silently rewrite a supplied native code.
    if not group_code:
        group_code = _make_group_code(group_name)
    elif not native_session:
        group_code = re.sub(
            r"[^A-Z0-9]+",
            "_",
            group_code,
        ).strip("_")[:50].rstrip("_")

    if not group_code:
        return jsonify({
            "success": False,
            "code": "GROUP_CODE_INVALID",
            "message": "Group code tidak valid.",
        }), 400

    if native_session:
        from uuid import UUID
        from app.services.identity_pg_repository import _connect

        try:
            with _connect(write=True) as conn:
                result = conn.execute(
                    'SELECT ca_identity.create_access_group(%s, %s, %s, %s) AS result',
                    (UUID(str(native_session)), group_code, group_name, description),
                ).fetchone()['result']
        except Exception:
            return jsonify(success=False, code='PG_GROUP_WRITE_UNAVAILABLE',
                           message='Layanan pembuatan grup belum tersedia. Silakan coba lagi.'), 503

        code = result['code']
        if code == 'GROUP_CREATED':
            return jsonify(success=True, code=code, group=result['group'],
                           message='Grup berhasil dibuat.'), 201
        errors = {
            'GROUP_MANAGEMENT_WRITE_DENIED': (403, 'Akun Anda memerlukan izin edit Group Management.'),
            'GROUP_CODE_EXISTS': (409, 'Kode grup sudah digunakan. Pilih kode lain.'),
            'GROUP_CODE_INVALID': (400, 'Gunakan maksimal 50 huruf A–Z, angka, atau garis bawah antar kata.'),
            'GROUP_NAME_INVALID': (400, 'Nama grup harus terdiri dari 1 hingga 100 karakter.'),
            'DESCRIPTION_TOO_LONG': (400, 'Deskripsi grup maksimal 500 karakter.'),
        }
        status, message = errors.get(code, (503, 'Grup belum dapat dibuat. Silakan coba lagi.'))
        return jsonify(success=False, code=code, message=message), status

    try:
        row = _first_data_row(
            _c1_group_route_call("create_group",
                group_code=group_code,
                group_name=group_name,
                description=description,
            )
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": (
                    "Core API tidak mengembalikan data group."
                ),
            }), 502

        if row.get("success") is False:
            return jsonify(row), 400

        return jsonify({
            "success": True,
            "code": row.get(
                "code",
                "GROUP_CREATED",
            ),
            "message": row.get(
                "message",
                "Group berhasil dibuat.",
            ),
            "group": {
                "group_id": row.get("group_id"),
                "group_code": row.get(
                    "group_code",
                    group_code,
                ),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            },
        }), 201

    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_CREATE_ERROR",
            "message": str(exc),
        }), 500


@management_bp.route(
    "/groups/<group_id>",
    methods=["PUT"],
)
def update_group(
    group_id: str,
):
    body = request.get_json(silent=True) or {}
    group_name = str(
        body.get("group_name") or ""
    ).strip()
    description = str(
        body.get("description") or ""
    ).strip()

    if not group_name:
        return jsonify({
            "success": False,
            "code": "GROUP_NAME_REQUIRED",
            "message": "Group name wajib diisi.",
        }), 400

    try:
        row = _first_data_row(
            _c1_group_route_call("update_group",
                group_id=group_id,
                group_name=group_name,
                description=description,
            )
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": (
                    "Core API tidak mengembalikan data group."
                ),
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "GROUP_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "code": row.get(
                "code",
                "GROUP_UPDATED",
            ),
            "message": row.get(
                "message",
                "Group berhasil diperbarui.",
            ),
            "group": {
                "group_id": row.get("group_id"),
                "group_code": row.get("group_code"),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            },
        }), 200

    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_UPDATE_ERROR",
            "message": str(exc),
        }), 500


@management_bp.route(
    "/groups/<group_id>/status",
    methods=["PATCH"],
)
def set_group_status(
    group_id: str,
):
    body = request.get_json(silent=True) or {}

    if "is_active" not in body:
        return jsonify({
            "success": False,
            "code": "IS_ACTIVE_REQUIRED",
            "message": "is_active wajib diisi.",
        }), 400

    raw = body.get("is_active")
    if isinstance(raw, bool):
        is_active = raw
    elif raw in (0, 1, "0", "1"):
        is_active = str(raw) == "1"
    else:
        return jsonify({
            "success": False,
            "code": "INVALID_IS_ACTIVE",
            "message": "is_active harus boolean.",
        }), 400

    try:
        row = _first_data_row(
            _c1_group_route_call("set_group_active",
                group_id=group_id,
                is_active=is_active,
            )
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": "Core API tidak mengembalikan data.",
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "GROUP_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "code": row.get("code"),
            "message": row.get("message"),
            "group": {
                "group_id": row.get("group_id"),
                "group_code": row.get("group_code"),
                "group_name": row.get("group_name"),
                "description": row.get("description"),
                "is_active": bool(row.get("is_active")),
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
            },
        }), 200

    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_STATUS_UPDATE_ERROR",
            "message": str(exc),
        }), 500


# =============================================================
# GROUP MENU ACCESS
# =============================================================
@management_bp.route(
    "/groups/<group_id>/menus",
    methods=["GET"],
)
def get_group_menus(
    group_id: str,
):
    try:
        rows = _data_rows(
            _c1_group_read_client().get_group_menus(group_id)
        )

        if not rows:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": (
                    "Core API tidak mengembalikan data menu access."
                ),
                "items": [],
            }), 502

        first = rows[0]
        if first.get("success") is False:
            code = str(first.get("code") or "")
            return jsonify(first), (
                404 if code == "GROUP_NOT_FOUND" else 400
            )

        items: list[dict[str, Any]] = []
        for row in rows:
            if not row.get("menu_id"):
                continue

            items.append({
                "menu_id": row.get("menu_id"),
                "menu_code": row.get("menu_code"),
                "menu_name": row.get("menu_name"),
                "parent_menu_id": row.get("parent_menu_id"),
                "parent_menu_code": row.get("parent_menu_code"),
                "parent_menu_name": row.get("parent_menu_name"),
                "route_key": row.get("route_key"),
                "icon_key": row.get("icon_key"),
                "sort_order": int(
                    row.get("sort_order") or 0
                ),
                "can_view": bool(row.get("can_view")),
            })

        return jsonify({
            "success": True,
            "group_id": first.get("group_id") or group_id,
            "group_code": first.get("group_code"),
            "group_name": first.get("group_name"),
            "items": items,
        }), 200

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_READ_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_MENU_GET_ERROR",
            "message": str(exc),
            "items": [],
        }), 500


@management_bp.route(
    "/groups/<group_id>/menus",
    methods=["PUT"],
)
def save_group_menus(
    group_id: str,
):
    body = request.get_json(silent=True) or {}

    if "menu_ids" not in body:
        return jsonify({
            "success": False,
            "code": "MENU_IDS_REQUIRED",
            "message": (
                "menu_ids wajib dikirim dalam bentuk array."
            ),
        }), 400

    raw_menu_ids = body.get("menu_ids")
    if not isinstance(raw_menu_ids, list):
        return jsonify({
            "success": False,
            "code": "INVALID_MENU_IDS",
            "message": "menu_ids harus berupa array.",
        }), 400

    menu_ids: list[str] = []
    for value in raw_menu_ids:
        menu_id = str(value or "").strip()
        if not menu_id:
            return jsonify({
                "success": False,
                "code": "INVALID_MENU_ID",
                "message": (
                    "menu_ids tidak boleh berisi nilai kosong."
                ),
            }), 400

        if menu_id not in menu_ids:
            menu_ids.append(menu_id)

    if getattr(g, 'pg_group_write_session_id', None):
        from uuid import UUID
        from app.services.identity_pg_repository import _connect

        try:
            target_id = UUID(group_id)
            menus = list(dict.fromkeys(UUID(menu_id) for menu_id in menu_ids))
        except ValueError:
            return jsonify(success=False, code='INVALID_MENU_IDS',
                           message='ID grup atau menu tidak valid.'), 400
        try:
            with _connect(write=True) as conn:
                row = conn.execute(
                    'SELECT ca_identity.save_group_menu_access(%s, %s, %s::uuid[]) AS code',
                    (UUID(str(g.pg_group_write_session_id)), target_id, menus),
                ).fetchone()
        except Exception:
            return jsonify(success=False, code='PG_GROUP_WRITE_UNAVAILABLE',
                           message='Penyimpanan izin menu PostgreSQL belum tersedia.'), 503

        code = row['code']
        if code == 'GROUP_MENU_SAVED':
            return jsonify(success=True, code=code, group_id=group_id, menu_count=len(menus))
        messages = {
            'GROUP_MANAGEMENT_WRITE_DENIED': (403, 'Akun Anda memerlukan izin edit Group Management.'),
            'SELF_GROUP_PERMISSION_REMOVAL_DENIED': (403, 'Perubahan ini akan mencabut izin edit Group Management dari akun Anda.'),
            'ACTIVE_GROUP_NOT_FOUND': (404, 'Grup tidak aktif atau tidak ditemukan.'),
            'MENU_INACTIVE_OR_NOT_FOUND': (400, 'Salah satu menu tidak aktif atau tidak ditemukan.'),
        }
        status, message = messages.get(code, (400, 'Daftar menu tidak valid.'))
        return jsonify(success=False, code=code, message=message), status

    try:
        row = _first_data_row(
            _c1_group_route_call("save_group_menus",
                group_id=group_id,
                menu_ids=menu_ids,
            )
        )

        if not row:
            return jsonify({
                "success": False,
                "code": "INVALID_CORE_RESPONSE",
                "message": (
                    "Core API tidak mengembalikan hasil "
                    "penyimpanan menu access."
                ),
            }), 502

        if row.get("success") is False:
            code = str(row.get("code") or "")
            return jsonify(row), (
                404 if code == "GROUP_NOT_FOUND" else 400
            )

        return jsonify({
            "success": True,
            "code": row.get(
                "code",
                "GROUP_MENU_SAVED",
            ),
            "message": row.get(
                "message",
                "Group menu access berhasil disimpan.",
            ),
            "group_id": row.get("group_id") or group_id,
            "menu_count": int(
                row.get("menu_count") or len(menu_ids)
            ),
        }), 200

    except GroupCandidateDisabled:
        return jsonify({'success': False, 'code': 'C1_GROUP_CANDIDATE_DISABLED'}), 503
    except GroupCandidateDenied:
        return jsonify({'success': False, 'code': 'GROUP_MANAGEMENT_WRITE_DENIED'}), 403
    except GroupCandidateInvalid as exc:
        return jsonify({'success': False, 'code': str(exc)}), 400

    except Exception as exc:
        if _c1_group_test_requested():
            return jsonify({'success': False, 'code': 'PG_GROUP_WRITE_UNAVAILABLE'}), 503
        return jsonify({
            "success": False,
            "code": "GROUP_MENU_SAVE_ERROR",
            "message": str(exc),
        }), 500

