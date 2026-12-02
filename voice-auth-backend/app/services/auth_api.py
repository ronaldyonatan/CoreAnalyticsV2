from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

from flask import Blueprint, jsonify, request

from app.clients.core_api_client import core_api
from app.services.identity_provider import (
    pg_password_enabled, pg_reset_enabled, pg_reset_production_enabled, pg_voice_enabled,
)
from app.services.identity_pg_repository import identity_pg
from app.services.session_security import (
    _same_origin, issue_session, current_session, clear_session, valid_csrf,
    revoke_current_session, SESSION_COOKIE,
)
from app.services.duplicate_voice_guard import VoiceDuplicateError
from app.services.enrollment_service import enrollment_service

from app.services.auth_service import (
    change_password,
    normalize_user_access_response,
    login_with_password,
    request_password_reset,
    reset_password_with_token,
    verify_password_reset_code,
)


auth_bp = Blueprint(
    "auth",
    __name__,
    url_prefix="/api/auth",
)


@auth_bp.before_request
def _guard_unported_pg_identity_routes():
    # Stay on the configured identity provider for every identity operation.
    if request.endpoint in {'auth.password_login', 'auth.session_status', 'auth.session_logout', 'auth.password_change'}:
        return None
    if request.endpoint in {'auth.forgot_password_request', 'auth.forgot_password_verify', 'auth.forgot_password_reset'}:
        try:
            if pg_password_enabled() and not pg_reset_enabled():
                return jsonify({'success': False, 'code': 'PG_PASSWORD_RESET_DISABLED'}), 503
            if pg_reset_production_enabled() and not _same_origin():
                return jsonify({'success': False, 'code': 'RESET_ORIGIN_REJECTED'}), 403
        except RuntimeError:
            return jsonify({'success': False, 'code': 'IDENTITY_CONFIG_ERROR'}), 503
        return None
    try:
        if pg_password_enabled():
            if request.endpoint in {'auth.voice_profile_self', 'auth.voice_enroll_self'} and pg_voice_enabled():
                return None
            return jsonify({'success': False, 'code': 'PG_IDENTITY_ROUTE_NOT_MIGRATED',
                            'message': 'This identity operation is not yet available in PostgreSQL preview.'}), 503
    except RuntimeError:
        return jsonify({'success': False, 'code': 'IDENTITY_CONFIG_ERROR'}), 503
    return None


def _client_ip() -> str | None:
    # Backend is expected to be reached through the trusted Nginx container.
    forwarded = str(
        request.headers.get("X-Forwarded-For")
        or ""
    ).strip()

    if forwarded:
        return forwarded.split(",", 1)[0].strip() or None

    return request.remote_addr


def _first_data_row(response: Any) -> dict[str, Any] | None:
    if not isinstance(response, dict):
        return None

    data = response.get("data")
    if isinstance(data, list):
        if data and isinstance(data[0], dict):
            return data[0]
        return None
    if isinstance(data, dict):
        return data
    return None


def _self_service_login(username: str, current_password: str):
    return login_with_password(
        username,
        current_password,
        ip_address=_client_ip(),
        user_agent=(
            str(request.headers.get("User-Agent") or "")[:1000]
            or None
        ),
    )


def _credential_error_response(result):
    payload = {
        "success": False,
        "code": result.code,
        "message": result.message,
    }
    if result.code == "ACCOUNT_LOCKED":
        return jsonify(payload), 423
    if result.code == "USER_INACTIVE":
        return jsonify(payload), 403
    if result.code in {"INVALID_CREDENTIALS", "PASSWORD_HASH_NOT_FOUND"}:
        return jsonify(payload), 401
    if result.code in {"USERNAME_REQUIRED", "PASSWORD_REQUIRED"}:
        return jsonify(payload), 400
    return jsonify(payload), 503


def _voice_session_or_error():
    if not valid_csrf():
        return jsonify(success=False, code="CSRF_INVALID",
                       message="Sesi tidak dapat diverifikasi. Silakan masuk kembali."), 403
    if pg_password_enabled() and not request.cookies.get(SESSION_COOKIE, "").startswith("pg."):
        return jsonify(success=False, code="SESSION_INVALID",
                       message="Silakan masuk kembali untuk mengelola profil suara."), 401
    try:
        session = current_session()
    except Exception:
        return jsonify(success=False, code="SESSION_UNAVAILABLE",
                       message="Sesi tidak dapat diperiksa saat ini."), 503
    if not session or not session.get("user_id"):
        return jsonify(success=False, code="SESSION_INVALID",
                       message="Silakan masuk kembali untuk mengelola profil suara."), 401
    return session


def _safe_voice_profile(user_id: str) -> dict[str, Any] | None:
    if pg_password_enabled():
        from app.services.voice_pg_enrollment import get_voice_profile

        return get_voice_profile(user_id)
    result = core_api.get_voice_profile(str(user_id))
    row = _first_data_row(result)
    if not row:
        return None
    if row.get("success") is False:
        code = str(row.get("code") or "")
        if code in {"VOICE_PROFILE_NOT_FOUND", "NOT_FOUND", "NO_DATA"}:
            return None
        raise RuntimeError(str(row.get("message") or "Voice profile tidak dapat dibaca."))

    safe = dict(row)
    safe.pop("centroid_embedding_base64", None)
    safe.pop("embedding_base64", None)
    return safe


@auth_bp.route("/login", methods=["POST"])
def password_login():
    body = request.get_json(silent=True) or {}

    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")

    try:
        result = login_with_password(
            username, password,
            ip_address=_client_ip(),
            user_agent=(str(request.headers.get("User-Agent") or "")[:1000] or None),
        )
    except Exception:
        return jsonify({'success': False, 'code': 'IDENTITY_BACKEND_UNAVAILABLE'}), 503

    payload = {
        "success": result.success,
        "code": result.code,
        "message": result.message,
        "user": result.user,
        "access": result.access,
        "failed_login_count": result.failed_login_count,
        "is_locked": result.is_locked,
    }

    if result.success:
        user_id = str((result.user or {}).get("user_id") or "")
        if not user_id:
            return jsonify({"success": False, "code": "SESSION_USER_MISSING"}), 503
        response = jsonify(payload)
        try:
            if not issue_session(response, user_id, "PASSWORD"):
                return jsonify({"success": False, "code": "SESSION_CREATE_FAILED"}), 503
        except Exception:
            return jsonify({"success": False, "code": "SESSION_CREATE_FAILED"}), 503
        return response, 200

    if result.code == "ACCOUNT_LOCKED":
        return jsonify(payload), 423

    if result.code == "USER_INACTIVE":
        return jsonify(payload), 403

    if result.code in {
        "USERNAME_REQUIRED",
        "PASSWORD_REQUIRED",
    }:
        return jsonify(payload), 400

    return jsonify(payload), 401

@auth_bp.route("/change-password", methods=["POST"])
def password_change():
    # Native PostgreSQL change-password requires a valid PG browser session,
    # matching identity and double-submit CSRF. BEAM behavior is unchanged.
    pg_preview = pg_password_enabled()
    session_identity = None
    if pg_preview:
        if os.getenv('CORE_IDENTITY_PG_CHANGE_PASSWORD_ENABLED') != 'YES_LOCAL_ONLY':
            return jsonify({'success': False, 'code': 'PG_PASSWORD_CHANGE_DISABLED'}), 503
        if not request.cookies.get('core_session', '').startswith('pg.'):
            return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
        if not valid_csrf():
            return jsonify({'success': False, 'code': 'CSRF_INVALID'}), 403
        try:
            session_identity = current_session()
        except Exception:
            return jsonify({'success': False, 'code': 'SESSION_UNAVAILABLE'}), 503
        if not session_identity:
            return jsonify({'success': False, 'code': 'SESSION_INVALID'}), 401
    body = request.get_json(silent=True) or {}
    if pg_preview:
        # Session identity is authoritative. Never let body.username choose another user.
        if str(body.get('username') or '').strip().casefold() != str(session_identity.get('username') or '').casefold():
            return jsonify({'success': False, 'code': 'SESSION_USER_MISMATCH'}), 403

    username = str(body.get("username") or "").strip()
    current_password = str(body.get("current_password") or "")
    new_password = str(body.get("new_password") or "")

    result = change_password(
        username,
        current_password,
        new_password,
    )

    payload = {
        "success": result.success,
        "code": result.code,
        "message": result.message,
    }

    if result.success:
        response = jsonify(payload)
        if pg_preview:
            # The repository revoked all PG sessions atomically with the hash update.
            clear_session(response)
        return response, 200

    if result.code == "ACCOUNT_LOCKED":
        return jsonify(payload), 423

    if result.code == "USER_INACTIVE":
        return jsonify(payload), 403

    if result.code == "CURRENT_PASSWORD_INVALID":
        return jsonify(payload), 401

    if result.code in {
        "USERNAME_REQUIRED",
        "CURRENT_PASSWORD_REQUIRED",
        "PASSWORD_REQUIRED",
        "PASSWORD_TOO_SHORT",
        "PASSWORD_TOO_LONG",
        "PASSWORD_UPPERCASE_REQUIRED",
        "PASSWORD_LOWERCASE_REQUIRED",
        "PASSWORD_NUMBER_REQUIRED",
        "PASSWORD_SPECIAL_REQUIRED",
        "NEW_PASSWORD_SAME",
    }:
        return jsonify(payload), 400

    return jsonify(payload), 500


# =============================================================
# SELF-SERVICE VOICE PROFILE
# Browser identity is re-verified with the current password.
# =============================================================
@auth_bp.route("/voice-profile-self", methods=["POST"])
def voice_profile_self():
    body = request.get_json(silent=True) or {}
    username = str(body.get("username") or "").strip()
    current_password = str(body.get("current_password") or "")

    session = _voice_session_or_error()
    if not isinstance(session, dict):
        return session
    if username.casefold() != str(session.get("username") or "").casefold():
        return jsonify(success=False, code="SESSION_USER_MISMATCH",
                       message="Profil suara hanya dapat dikelola dari akun sendiri."), 403

    verified = _self_service_login(username, current_password)
    if not verified.success or not verified.user:
        return _credential_error_response(verified)
    if str(verified.user["user_id"]).casefold() != str(session["user_id"]).casefold():
        return jsonify(success=False, code="SESSION_USER_MISMATCH",
                       message="Profil suara hanya dapat dikelola dari akun sendiri."), 403

    try:
        profile = _safe_voice_profile(str(verified.user["user_id"]))
        return jsonify({
            "success": True,
            "code": "VOICE_PROFILE_READ",
            "message": "Voice profile berhasil dibaca.",
            "voice_profile": profile,
        }), 200
    except Exception:
        return jsonify({
            "success": False,
            "code": "VOICE_PROFILE_GET_ERROR",
            "message": "Voice profile tidak dapat dibaca saat ini.",
        }), 503


@auth_bp.route("/voice-enroll-self", methods=["POST"])
def voice_enroll_self():
    username = str(request.form.get("username") or "").strip()
    current_password = str(request.form.get("current_password") or "")
    files = request.files.getlist("samples")

    session = _voice_session_or_error()
    if not isinstance(session, dict):
        return session
    if username.casefold() != str(session.get("username") or "").casefold():
        return jsonify(success=False, code="SESSION_USER_MISMATCH",
                       message="Profil suara hanya dapat dikelola dari akun sendiri."), 403

    verified = _self_service_login(username, current_password)
    if not verified.success or not verified.user:
        return _credential_error_response(verified)
    if str(verified.user["user_id"]).casefold() != str(session["user_id"]).casefold():
        return jsonify(success=False, code="SESSION_USER_MISMATCH",
                       message="Profil suara hanya dapat dikelola dari akun sendiri."), 403

    if len(files) != 5:
        return jsonify({
            "success": False,
            "code": "EXACTLY_5_SAMPLES_REQUIRED",
            "message": "Enrollment self-service membutuhkan tepat 5 sample suara.",
        }), 400

    user_id = str(verified.user["user_id"])

    replace_profile_id = request.form.get("replace_profile_id") or None

    temp_paths: list[str] = []

    try:
        for index, audio_file in enumerate(files, start=1):
            original_name = audio_file.filename or f"sample_{index}.webm"
            suffix = Path(original_name).suffix or ".webm"
            fd, temp_path = tempfile.mkstemp(
                prefix=f"core_self_enroll_{index:03d}_",
                suffix=suffix,
            )
            os.close(fd)
            temp_paths.append(temp_path)
            audio_file.save(temp_path)

        result = enrollment_service.enroll_from_files(
            user_id=user_id,
            audio_paths=temp_paths,
            self_service=True,
            postgres=pg_password_enabled(),
            replace_profile_id=replace_profile_id,
        )

        if result.get("success") is False:
            return jsonify(result), 409

        profile = {
            key: result[key]
            for key in ("voice_profile_id", "model_name", "model_version",
                        "sample_count", "updated_at", "is_active")
            if key in result
        }
        return jsonify(success=True, code="VOICE_ENROLLED", voice_profile=profile), 200

    except VoiceDuplicateError:
        # Do not expose another user's identity in self-service responses.
        return jsonify({
            "success": False,
            "code": "VOICE_ALREADY_REGISTERED",
            "message": "Voice identity terdeteksi sudah terdaftar pada account lain.",
        }), 409
    except ValueError as exc:
        return jsonify({
            "success": False,
            "code": "VOICE_ENROLL_INVALID",
            "message": str(exc),
        }), 400
    except Exception:
        return jsonify({
            "success": False,
            "code": "VOICE_ENROLL_ERROR",
            "message": "Voice enrollment tidak dapat diproses saat ini.",
        }), 500
    finally:
        for temp_path in temp_paths:
            try:
                Path(temp_path).unlink(missing_ok=True)
            except Exception:
                pass





@auth_bp.route("/forgot-password/request", methods=["POST"])
def forgot_password_request():
    body = request.get_json(silent=True) or {}
    identifier = str(body.get("identifier") or "").strip()

    result = request_password_reset(
        identifier,
        ip_address=_client_ip(),
    )

    payload = {
        "success": result.success,
        "code": result.code,
        "message": result.message,
    }

    if result.success:
        return jsonify(payload), 200
    if result.code == "IDENTIFIER_REQUIRED":
        return jsonify(payload), 400
    return jsonify(payload), 503


@auth_bp.route("/forgot-password/verify", methods=["POST"])
def forgot_password_verify():
    body = request.get_json(silent=True) or {}
    identifier = str(body.get("identifier") or "").strip()
    code = str(body.get("code") or "").strip()

    result = verify_password_reset_code(identifier, code)

    payload = {
        "success": result.success,
        "code": result.code,
        "message": result.message,
        "reset_token": result.reset_token,
    }

    if result.success:
        return jsonify(payload), 200
    if result.code in {"IDENTIFIER_REQUIRED", "RESET_CODE_INVALID"}:
        return jsonify(payload), 400
    if result.code in {"RESET_CODE_EXPIRED", "RESET_ATTEMPTS_EXCEEDED"}:
        return jsonify(payload), 410
    return jsonify(payload), 503


@auth_bp.route("/forgot-password/reset", methods=["POST"])
def forgot_password_reset():
    body = request.get_json(silent=True) or {}
    reset_token = str(body.get("reset_token") or "").strip()
    new_password = str(body.get("new_password") or "")

    result = reset_password_with_token(reset_token, new_password)

    payload = {
        "success": result.success,
        "code": result.code,
        "message": result.message,
    }

    if result.success:
        return jsonify(payload), 200

    if result.code in {
        "RESET_TOKEN_REQUIRED",
        "PASSWORD_REQUIRED",
        "PASSWORD_TOO_SHORT",
        "PASSWORD_TOO_LONG",
        "PASSWORD_UPPERCASE_REQUIRED",
        "PASSWORD_LOWERCASE_REQUIRED",
        "PASSWORD_NUMBER_REQUIRED",
        "PASSWORD_SPECIAL_REQUIRED",
    }:
        return jsonify(payload), 400

    if result.code in {
        "RESET_TOKEN_INVALID",
        "RESET_TOKEN_EXPIRED",
        "RESET_TOKEN_USED",
    }:
        return jsonify(payload), 410

    if result.code == "ACCOUNT_LOCKED":
        return jsonify(payload), 423
    if result.code == "USER_INACTIVE":
        return jsonify(payload), 403

    return jsonify(payload), 503


@auth_bp.route("/session", methods=["GET"])
def session_status():
    try:
        session = current_session()
        if not session:
            return jsonify({"success": False, "code": "SESSION_INVALID"}), 401
        source_token = request.cookies.get("core_session", "")
        backend = identity_pg if source_token.startswith("pg.") else core_api
        access_response = backend.get_user_access(str(session["user_id"]))
        access_row = _first_data_row(access_response)
        # Fail closed when an access profile is missing or explicitly rejected.
        if not access_row or access_row.get("success") is False:
            return jsonify({"success": False, "code": "ACCESS_UNAVAILABLE"}), 503
        # Reuse exactly the same normalization as POST /api/auth/login.
        # Keep access_raw temporarily for backward compatibility during preview.
        access = normalize_user_access_response(access_response)
        if not isinstance(access.get("groups"), list) or not isinstance(access.get("menus"), list):
            return jsonify({"success": False, "code": "ACCESS_UNAVAILABLE"}), 503
        return jsonify({"success": True, "code": "SESSION_VALID", "user": {
            "user_id": session["user_id"], "username": session.get("username"),
            "display_name": session.get("display_name"), "email": session.get("email"),
        }, "access": access, "access_raw": access_response}), 200
    except Exception:
        return jsonify({"success": False, "code": "SESSION_UNAVAILABLE"}), 503


@auth_bp.route("/logout", methods=["POST"])
def session_logout():
    if not valid_csrf():
        return jsonify({"success": False, "code": "CSRF_INVALID"}), 403
    try:
        if not revoke_current_session():
            return jsonify({"success": False, "code": "SESSION_REVOKE_FAILED"}), 503
    except Exception:
        return jsonify({"success": False, "code": "SESSION_REVOKE_FAILED"}), 503
    return clear_session(jsonify({"success": True, "code": "LOGGED_OUT"})), 200
