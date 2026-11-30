# Phase 3F — Password Management Preflight (LOCAL)

**This is a read-only preflight, not an authentication cutover.** It adds one tool and does not overwrite any existing backend file.

Checks real PostgreSQL schema, password reset token integrity/expiry statistics (aggregates only), minimum column-level permissions, and existing API/service entrypoints. It never prints credentials or user identities, never sends email, creates OTPs, changes password or writes to PostgreSQL.

Run from `~/CoreAnalyticsV2/voice-auth-backend` after extracting from `~/CoreAnalyticsV2`:

```bash
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3f_password_preflight.py
```

Expected last line `RESULT: PASS (preflight only; endpoints NOT migrated)`.

**Important for implementing Phase 3F runtime**:
- `POST /api/auth/change-password` currently relies on BEAM; require a valid session, origin and CSRF, verify current Argon2 hash, atomically update password and revoke relevant sessions. Bind target identity to session, not caller-supplied username.
- `POST /api/auth/forgot-password/request`, `/verify`, `/reset` have OTP, HMAC SHA-256, SMTP and rate-limiting semantics: must be ported as a group with atomic DB updates; user enumeration remains hidden on request endpoint.
- Use `CORE_PASSWORD_RESET_SECRET` from existing local dev configuration. Do **not** rotate/create a new secret casually, or old OTP/token digests become invalid.
- Reset and password change should revoke sessions per security policy; ensure `revoked_at` grants remain column-limited.
- Existing SQL Server snapshot contains historical reset challenges. They must not become unexpectedly usable after enabling native reset.
- **Until implemented, the PG preview deliberately returns 503 for all password management endpoints. Do not remove these safeguards.**
- The original BEAM remains exclusive to the two intended legacy dashboards after full cutover, but current other routes are not all migrated yet.

No production deployment. No frontend changes. No SQL grants applied by this patch.
