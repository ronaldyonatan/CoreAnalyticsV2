from __future__ import annotations

import json
import time
from typing import Any, Optional

import requests

from app.config import settings


class CoreApiError(RuntimeError):
    pass


class RevenueDatabaseConnectionError(CoreApiError):
    """BEAM reported a database connectivity failure for this read."""


class CoreApiClient:
    def __init__(self) -> None:
        self.url = settings.core_api_url
        self.timeout = settings.core_api_timeout

        self.session = requests.Session()
        self.session.headers.update(
            {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-connection": settings.beam_x_connection,
                "x-token": settings.beam_x_token,
            }
        )

    def revenue_composition(self, healthcare_id: str, period: str) -> dict[str, Any]:
        if not healthcare_id:
            raise ValueError("Revenue Composition requires a scoped Healthcare ID")
        for delay in (0.4, 1.0):
            try:
                return self._post_mode("RevenueComposition", healthcare_id=healthcare_id, period=period)
            except RevenueDatabaseConnectionError:
                time.sleep(delay)
        return self._post_mode("RevenueComposition", healthcare_id=healthcare_id, period=period)

    def _post_mode(
        self,
        mode: str,
        payload: Optional[dict[str, Any]] = None,
        *,
        healthcare_id: str | None = None,
        period: str | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "Mode": mode,
        }

        if healthcare_id is not None:
            body["HealthcareID"] = healthcare_id
        if period is not None:
            body["Periode"] = period

        if payload is not None:
            body["Payload"] = json.dumps(
                payload,
                ensure_ascii=False,
                separators=(",", ":"),
            )

        print()
        print("=== BEAM REQUEST DEBUG ===")
        print("Mode:", mode)

        if payload is not None:
            debug_payload = dict(payload)

            if "EncryptedPasswordBase64" in debug_payload:
                debug_payload["EncryptedPasswordBase64"] = "<HIDDEN>"

            if "SessionTokenHash" in debug_payload:
                debug_payload["SessionTokenHash"] = "<HIDDEN>"

            if "PasswordHash" in debug_payload:
                debug_payload["PasswordHash"] = "<HIDDEN>"

            if "ResetTokenHash" in debug_payload:
                debug_payload["ResetTokenHash"] = "<HIDDEN>"

            if "ResetSessionHash" in debug_payload:
                debug_payload["ResetSessionHash"] = "<HIDDEN>"

            if "EmbeddingBase64" in debug_payload:
                value = payload.get("EmbeddingBase64") or ""
                debug_payload["EmbeddingBase64"] = (
                    f"<BASE64 {len(value)} chars>"
                )

            if "CentroidEmbeddingBase64" in debug_payload:
                value = payload.get(
                    "CentroidEmbeddingBase64"
                ) or ""
                debug_payload["CentroidEmbeddingBase64"] = (
                    f"<BASE64 {len(value)} chars>"
                )

            if mode == "CoreVoiceProfileSaveSelf":
                debug_payload.pop("Samples", None)

            print(
                "Payload:",
                json.dumps(
                    debug_payload,
                    indent=2,
                    ensure_ascii=False,
                    default=str,
                ),
            )

        try:
            response = self.session.post(
                self.url,
                json=body,
                timeout=self.timeout,
            )
        except requests.RequestException as exc:
            raise CoreApiError(
                f"Gagal menghubungi BEAM API: {exc}"
            ) from exc

        if not response.ok:
            try:
                detail = response.json()
            except ValueError:
                detail = response.text

            if (mode == "RevenueComposition" and response.status_code == 500
                and isinstance(detail, dict) and detail.get("error") == "database connection error"):
                raise RevenueDatabaseConnectionError("BEAM reported a database connection error")

            raise CoreApiError(
                f"BEAM API {response.status_code}: {detail}"
            )

        try:
            result = response.json()
        except ValueError as exc:
            raise CoreApiError(
                "BEAM API mengembalikan response non-JSON: "
                f"{response.text[:1000]}"
            ) from exc

        print("BEAM HTTP:", response.status_code)

        return result

    # =========================================================
    # USER
    # =========================================================

    def register_user(
        self,
        username: str,
        display_name: str,
        email: str,
        password_hash: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserRegister",
            {
                "Username": username,
                "DisplayName": display_name,
                "Email": email,
                "PasswordHash": password_hash,
            },
        )

    def get_user_auth(
        self,
        username: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserAuthGet",
            {
                "Username": username,
            },
        )

    def change_user_password(
        self,
        *,
        user_id: str,
        password_hash: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserPasswordChange",
            {
                "UserID": str(user_id),
                "PasswordHash": password_hash,
            },
        )

    def lookup_password_reset(
        self,
        identifier: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CorePasswordResetLookup",
            {
                "Identifier": str(identifier or ""),
            },
        )

    def issue_password_reset(
        self,
        *,
        user_id: str,
        token_hash: str,
        ip_address: Optional[str] = None,
        ttl_minutes: int = 10,
        max_requests: int = 3,
        window_minutes: int = 15,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CorePasswordResetIssue",
            {
                "UserID": str(user_id),
                "ResetTokenHash": str(token_hash),
                "IPAddress": ip_address,
                "ResetTTLMinutes": int(ttl_minutes),
                "ResetMaxRequests": int(max_requests),
                "ResetWindowMinutes": int(window_minutes),
            },
        )

    def verify_password_reset(
        self,
        *,
        user_id: str,
        token_hash: str,
        reset_token_hash: str,
        max_attempts: int = 5,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CorePasswordResetVerify",
            {
                "UserID": str(user_id),
                "ResetTokenHash": str(token_hash),
                "ResetSessionHash": str(reset_token_hash),
                "ResetMaxAttempts": int(max_attempts),
            },
        )

    def apply_password_reset(
        self,
        *,
        reset_token_hash: str,
        password_hash: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CorePasswordResetApply",
            {
                "ResetSessionHash": str(reset_token_hash),
                "PasswordHash": password_hash,
            },
        )

    def revoke_password_reset(
        self,
        *,
        reset_token_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CorePasswordResetRevoke",
            {
                "ResetTokenID": str(reset_token_id),
            },
        )

    def get_user(
        self,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserGet",
            {
                "UserID": str(user_id),
            },
        )

    def update_user_profile(
        self,
        *,
        user_id: str,
        display_name: str,
        email: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserUpdate",
            {
                "UserID": str(user_id),
                "DisplayName": str(display_name or "").strip(),
                "Email": str(email or "").strip(),
            },
        )

    def list_users(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
        search: str = "",
        status: str = "all",
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserList",
            {
                "Page": int(page),
                "PageSize": int(page_size),
                "Search": str(search or ""),
                "Status": str(status or "all"),
            },
        )

    def set_user_active(
        self,
        *,
        user_id: str,
        is_active: bool,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserSetActive",
            {
                "UserID": str(user_id),
                "IsActive": bool(is_active),
            },
        )

    def record_login_failure(
        self,
        *,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserLoginFailure",
            {
                "UserID": str(user_id),
            },
        )

    def record_login_success(
        self,
        *,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserLoginSuccess",
            {
                "UserID": str(user_id),
            },
        )

    def unlock_user(
        self,
        *,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserUnlock",
            {
                "UserID": str(user_id),
            },
        )

    def add_login_log(
        self,
        *,
        username: Optional[str],
        auth_method: str,
        is_success: bool,
        user_id: Optional[str] = None,
        session_id: Optional[str] = None,
        failure_code: Optional[str] = None,
        failure_detail: Optional[str] = None,
        ip_address: Optional[str] = None,
        user_agent: Optional[str] = None,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreLoginLogAdd",
            {
                "UserID": str(user_id) if user_id else None,
                "SessionID": str(session_id) if session_id else None,
                "Username": username,
                "AuthMethod": str(auth_method or "PASSWORD").upper(),
                "IsSuccess": bool(is_success),
                "FailureCode": failure_code,
                "FailureDetail": failure_detail,
                "IPAddress": ip_address,
                "UserAgent": user_agent,
            },
        )

    # =========================================================
    # SERVER-SIDE SESSION (BEAM API CONTRACT - MUST IMPLEMENT)
    # =========================================================

    def create_user_session(self, *, user_id: str, token_hash: str,
                            auth_method: str, ip_address: Optional[str] = None,
                            user_agent: Optional[str] = None,
                            ttl_minutes: int = 480) -> dict[str, Any]:
        if auth_method not in ("PASSWORD", "VOICE"):
            raise ValueError("Invalid auth_method")
        return self._post_mode("CoreUserSessionCreate", {
            "UserID": str(user_id), "SessionTokenHash": token_hash,
            "AuthMethod": auth_method, "IPAddress": ip_address,
            "UserAgent": user_agent, "TTLMinutes": int(ttl_minutes),
        })

    def validate_user_session(self, *, token_hash: str) -> dict[str, Any]:
        return self._post_mode("CoreUserSessionValidate", {
            "SessionTokenHash": token_hash,
        })

    def revoke_user_session(self, *, token_hash: str,
                            reason: str = "LOGOUT") -> dict[str, Any]:
        return self._post_mode("CoreUserSessionRevoke", {
            "SessionTokenHash": token_hash, "RevokedReason": reason,
        })

    # =========================================================
    # USER GROUP / EFFECTIVE ACCESS
    # =========================================================

    def get_user_groups(
        self,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserGroupGet",
            {
                "UserID": str(user_id),
            },
        )

    def save_user_groups(
        self,
        *,
        user_id: str,
        group_ids: list[str],
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserGroupSave",
            {
                "UserID": str(user_id),
                "GroupIDs": [
                    str(group_id)
                    for group_id in group_ids
                ],
            },
        )

    def get_user_access(
        self,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreUserAccessGet",
            {
                "UserID": str(user_id),
            },
        )

    # =========================================================
    # GROUP MANAGEMENT / MENU ACCESS
    # =========================================================

    def list_groups(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
        search: str = "",
        status: str = "all",
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupList",
            {
                "Page": int(page),
                "PageSize": int(page_size),
                "Search": str(search or ""),
                "Status": str(status or "all"),
            },
        )

    def get_group(
        self,
        group_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupGet",
            {
                "GroupID": str(group_id),
            },
        )

    def create_group(
        self,
        *,
        group_code: str,
        group_name: str,
        description: str = "",
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupCreate",
            {
                "GroupCode": str(group_code),
                "GroupName": str(group_name),
                "Description": str(description or ""),
            },
        )

    def update_group(
        self,
        *,
        group_id: str,
        group_name: str,
        description: str = "",
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupUpdate",
            {
                "GroupID": str(group_id),
                "GroupName": str(group_name),
                "Description": str(description or ""),
            },
        )

    def set_group_active(
        self,
        *,
        group_id: str,
        is_active: bool,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupSetActive",
            {
                "GroupID": str(group_id),
                "IsActive": bool(is_active),
            },
        )

    def list_menus(
        self,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreMenuList",
            {},
        )

    def get_group_menus(
        self,
        group_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupMenuGet",
            {
                "GroupID": str(group_id),
            },
        )

    def save_group_menus(
        self,
        *,
        group_id: str,
        menu_ids: list[str],
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreGroupMenuSave",
            {
                "GroupID": str(group_id),
                "MenuIDs": [
                    str(menu_id)
                    for menu_id in menu_ids
                ],
            },
        )

    # =========================================================
    # VOICE PROFILE
    # =========================================================

    def save_self_voice_profile(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._post_mode("CoreVoiceProfileSaveSelf", payload)

    def create_voice_profile(
        self,
        user_id: str,
        model_name: str,
        model_version: str,
        embedding_dimension: int,
        threshold: float,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceProfileCreate",
            {
                "UserID": str(user_id),
                "ModelName": model_name,
                "ModelVersion": model_version,
                "EmbeddingDimension": int(
                    embedding_dimension
                ),
                "Threshold": float(threshold),
            },
        )

    def finalize_voice_profile(
        self,
        voice_profile_id: str,
        centroid_embedding_base64: str,
        sample_count: int,
        threshold: float,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceProfileFinalize",
            {
                "VoiceProfileID": str(
                    voice_profile_id
                ),
                "CentroidEmbeddingBase64": (
                    centroid_embedding_base64
                ),
                "SampleCount": int(sample_count),
                "Threshold": float(threshold),
            },
        )

    def get_active_voice_profiles(
        self,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceProfileActive"
        )

    def get_voice_profile(
        self,
        user_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceProfileGet",
            {
                "UserID": str(user_id),
            },
        )

    # =========================================================
    # VOICE SAMPLE
    # =========================================================

    def add_voice_sample(
        self,
        voice_profile_id: str,
        sample_no: int,
        storage_path: str,
        duration_ms: int,
        quality_score: float,
        embedding_base64: str,
        is_valid: bool = True,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceSampleAdd",
            {
                "VoiceProfileID": str(
                    voice_profile_id
                ),
                "SampleNo": int(sample_no),
                "StoragePath": storage_path,
                "DurationMs": int(duration_ms),
                "QualityScore": float(
                    quality_score
                ),
                "EmbeddingBase64": embedding_base64,
                "IsValid": bool(is_valid),
            },
        )

    def get_voice_samples(
        self,
        voice_profile_id: str,
    ) -> dict[str, Any]:
        return self._post_mode(
            "CoreVoiceSampleList",
            {
                "VoiceProfileID": str(
                    voice_profile_id
                ),
            },
        )

    # =========================================================
    # VOICE AUTH LOG
    # =========================================================

    def log_voice_auth(
        self,
        detected_user_id: Optional[str],
        best_score: Optional[float],
        second_best_score: Optional[float],
        score_margin: Optional[float],
        threshold_used: Optional[float],
        decision: str,
        model_name: str,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "DetectedUserID": (
                str(detected_user_id)
                if detected_user_id
                else None
            ),
            "BestScore": best_score,
            "SecondBestScore": second_best_score,
            "ScoreMargin": score_margin,
            "ThresholdUsed": threshold_used,
            "Decision": decision,
            "ModelName": model_name,
        }

        return self._post_mode(
            "CoreVoiceAuthLogAdd",
            payload,
        )


    # DATA STUDIO METADATA - BEAM API
    def list_studio_connections(self, *, user_id: str):
        return self._post_mode("CoreStudioConnectionList", {"UserID": str(user_id)})

    def create_studio_connection(self, *, user_id: str, record: dict):
        return self._post_mode("CoreStudioTypesenseConnection" if record.get("connector_type") == "typesense" else "CoreStudioConnectionCreate", {
            "Action": "CREATE",
            "UserID": str(user_id),
            "ConnectionType": record.get("connector_type", "sqlserver").upper(),
            "AuthType": "PASSWORD" if record.get("connector_type") == "postgresql" else "SQL_LOGIN",
            "ConnectionName": record["connection_name"],
            "ServerHost": record["server_host"],
            "ServerPort": record.get("server_port", 1433),
            "DatabaseName": record["database_name"],
            "LoginUsername": record["login_username"],
            "EncryptedPasswordBase64": record["encrypted_password_base64"],
            "EncryptionKeyVersion": record["encryption_key_version"],
            "EncryptTransport": record.get("encrypt_transport", True),
            "TrustServerCertificate": record.get("trust_server_certificate", False),
            "ConnectionTimeoutSeconds": record.get("connection_timeout_seconds", 10),
        })

    def update_studio_connection(self, *, user_id: str, connection_id: str, record: dict):
        payload = {
            'UserID': str(user_id), 'ConnectionID': str(connection_id),
            'ConnectionType': record['connector_type'].upper(),
            'ConnectionName': record['connection_name'],
            'ServerHost': record['server_host'], 'ServerPort': record['server_port'],
            'DatabaseName': record['database_name'], 'LoginUsername': record['login_username'],
            'EncryptTransport': record['encrypt_transport'],
            'TrustServerCertificate': record['trust_server_certificate'],
            'ConnectionTimeoutSeconds': record['connection_timeout_seconds'],
        }
        if 'encrypted_password_base64' in record:
            payload['EncryptedPasswordBase64'] = record['encrypted_password_base64']
            payload['EncryptionKeyVersion'] = record['encryption_key_version']
        return self._post_mode('CoreStudioTypesenseConnection' if record['connector_type'] == 'typesense' else 'CoreStudioConnectionUpdate', {**payload, 'Action':'UPDATE'})

    def set_studio_connection_active(self, *, user_id: str, connection_id: str, active: bool):
        return self._post_mode("CoreStudioConnectionSetActive", {
            "UserID": str(user_id), "ConnectionID": str(connection_id), "IsActive": bool(active),
        })


# IMPORTANT:
# enrollment_service.py imports this singleton:
#
#     from app.clients.core_api_client import core_api
#
# Jadi baris ini WAJIB ada.
core_api = CoreApiClient()
