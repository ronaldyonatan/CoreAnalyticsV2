# Phase 3G-C1-A — dormant PostgreSQL User Management repository

**Scope:** exactly two NEW files: `app/services/management_pg_write_repository.py` and `tools/phase3gc1a_offline_test.py` (plus this README). No existing files are overwritten. No DB migration or grants.

The repository implements `update_user_profile`, `set_user_active`, and `unlock_user` using atomic user mutation + activity audit; deactivation also revokes the user's non-revoked sessions. It uses legacy-shaped `{ "data": [...] }` envelopes. The existing 3G-B route gate still returns HTTP 503 for ALL mutations, and **no existing route imports this repository**. `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` is deliberately unset; do not enable it in C1-A.

## Install and verify

```bash
cd ~/CoreAnalyticsV2
unzip -o ~/Downloads/CoreAnalyticsV2-Phase3GC1A-Dormant-Repository.zip
cd voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3gc1a_offline_test.py
PYTHONPATH=. python tools/phase3gb_management_security_gate_test.py
```

**C1-B prerequisites (not included):** confirm HTTP mutation RBAC, CSRF behavior, protect against inadvertent BEAM fallback, verify activity audit contract and uniqueness error mapping, add negative/integration tests with dedicated test user, review cross-service effects of deactivation, narrowly scoped grants `UPDATE` on `user_account` (relevant columns) and `user_session` (revocation columns). No grants until C1-B is tested.

**Important:** repository methods assume the *caller* has already independently authenticated a session, checked the user's Management permission and CSRF, and passed the verified actor/session UUID. This is not yet wired; **do not use the repository directly** or set C1 flags outside isolated tests. Source does not store email in the audit metadata. Sequence identity handles `activity_event.activity_log_id`.
