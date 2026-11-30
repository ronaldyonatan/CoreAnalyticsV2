from __future__ import annotations

import os
import tempfile
from pathlib import Path

from flask import (
    Blueprint,
    jsonify,
    request,
)

from app.services.auth_service import get_user_access_profile
from app.services.identity_provider import beam_voice_allowed, pg_voice_enabled
from app.services.session_security import issue_session
from app.services.session_security import current_session, valid_csrf
from app.services.identification_service import (
    identification_service,
)


voice_auth_bp = Blueprint(
    "voice_auth",
    __name__,
    url_prefix="/api/voice",
)


@voice_auth_bp.before_request
def _prevent_cross_provider_voice():
    # BEAM voice identity is never authoritative in PostgreSQL password preview.
    try:
        if request.endpoint in ('voice_auth.identify_voice', 'voice_auth.verify_archive_voice') and pg_voice_enabled():
            return None
        if not beam_voice_allowed():
            return jsonify(success=False, code='PG_VOICE_NOT_MIGRATED'), 503
    except RuntimeError:
        return jsonify(success=False, code='IDENTITY_CONFIG_ERROR'), 503
    return None


@voice_auth_bp.route('/verify-archive', methods=['POST'])
def verify_archive_voice():
    """Recheck the speaker against the current session without issuing a session."""
    if pg_voice_enabled():
        from app.services.native_voice_trial import native_identify
        return native_identify(archive=True)
    session = current_session()
    if not session or not session.get('user_id'):
        return jsonify(success=False, code='AUTH_REQUIRED'), 401
    if not valid_csrf():
        return jsonify(success=False, code='CSRF_ORIGIN_REJECTED'), 403
    request.max_content_length = 5_000_000
    audio = request.files.get('audio')
    if not audio:
        return jsonify(success=False, code='AUDIO_REQUIRED'), 400
    suffix = Path(audio.filename or '').suffix.lower()
    if suffix not in {'.webm', '.wav', '.m4a', '.mp4', '.ogg'}:
        return jsonify(success=False, code='AUDIO_FORMAT_INVALID'), 400
    path = None
    try:
        user_id = str(session['user_id']).strip().lower()
        access = get_user_access_profile(user_id)
        routes = {str(item.get('route_key', '')).lower() for item in access.get('menus', []) if isinstance(item, dict)}
        if 'executive_briefing' not in routes:
            return jsonify(success=False, code='ARCHIVE_FORBIDDEN'), 403
        fd, path = tempfile.mkstemp(prefix='core_archive_voice_', suffix=suffix)
        os.close(fd)
        audio.save(path)
        result = identification_service.identify_from_file(path)
        user = result.get('user')
        matched_id = str(user.get('user_id', '')).strip().lower() if isinstance(user, dict) else ''
        if result.get('success') is not True or result.get('decision') != 'VERIFIED' or matched_id != user_id:
            return jsonify(success=False, code='VOICE_NOT_VERIFIED'), 403
        response = jsonify(success=True)
        response.headers['Cache-Control'] = 'no-store'
        return response
    except Exception:
        return jsonify(success=False, code='VOICE_VERIFICATION_UNAVAILABLE'), 503
    finally:
        if path:
            Path(path).unlink(missing_ok=True)


# =============================================================
# VOICE IDENTIFICATION / LOGIN
#
# POST /api/voice/identify
#
# multipart/form-data:
#   audio = browser audio blob
# =============================================================
@voice_auth_bp.route(
    "/identify",
    methods=["POST"],
)
def identify_voice():
    if pg_voice_enabled():
        from app.services.native_voice_trial import native_identify
        return native_identify()
    audio_file = request.files.get(
        "audio"
    )

    if not audio_file:
        return jsonify({
            "success": False,
            "decision":
                "REJECTED_QUALITY",
            "message":
                "Audio wajib diisi.",
            "user": None,
        }), 400

    original_name = (
        audio_file.filename
        or "voice.webm"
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
                "core_voice_login_upload_"
            ),
            suffix=suffix,
        )
    )

    os.close(fd)

    try:
        audio_file.save(
            temp_path
        )

        result = (
            identification_service
            .identify_from_file(
                temp_path
            )
        )

        decision = result.get(
            "decision"
        )

        if decision == "VERIFIED":
            try:
                user = result.get("user")
                user_id = (
                    user.get("user_id")
                    if isinstance(user, dict)
                    else None
                )
                if (
                    result.get("success") is not True
                    or not isinstance(user_id, str)
                    or not user_id.strip()
                ):
                    raise ValueError("Verified voice identity is invalid.")

                result["access"] = get_user_access_profile(user_id.strip())
            except Exception:
                return jsonify({
                    "success": False,
                    "decision": "ERROR",
                    "code": "AUTH_ACCESS_ERROR",
                    "message": "User authorization profile could not be loaded.",
                    "user": None,
                    "access": None,
                }), 502

            # A verified identity must also obtain a server-side session.
            # Do not return a successful login if session creation fails.
            response = jsonify(result)
            try:
                if not issue_session(response, user_id.strip(), "VOICE"):
                    return jsonify({
                        "success": False,
                        "decision": "ERROR",
                        "code": "SESSION_CREATE_FAILED",
                        "message": "Login session could not be created.",
                        "user": None,
                        "access": None,
                    }), 503
            except Exception:
                return jsonify({
                    "success": False,
                    "decision": "ERROR",
                    "code": "SESSION_CREATE_FAILED",
                    "message": "Login session could not be created.",
                    "user": None,
                    "access": None,
                }), 503
            return response, 200

        elif decision in {
            "UNKNOWN",
            "AMBIGUOUS",
        }:
            status_code = 401

        elif decision == (
            "REJECTED_QUALITY"
        ):
            status_code = 400

        else:
            status_code = 400

        return jsonify(
            result
        ), status_code

    except Exception as exc:
        return jsonify({
            "success": False,
            "decision":
                "ERROR",
            "message":
                str(exc),
            "user":
                None,
        }), 500

    finally:
        try:
            Path(
                temp_path
            ).unlink(
                missing_ok=True
            )
        except Exception:
            pass
