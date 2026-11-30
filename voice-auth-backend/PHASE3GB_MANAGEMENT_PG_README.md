# Phase 3G-B — local PostgreSQL Management GET preview

Changes ONLY the GET-side calls of six existing endpoint handlers. Legacy is the DEFAULT. No migration or DB write is performed; POST/PUT/PATCH handlers still call legacy Core API. Thus, management edits made against legacy will **not** appear in PG until synchronized; do not test CRUD during the PG preview.

## Installation
Unzip from `~/CoreAnalyticsV2`; changed files are `app/routes/management_api.py`, new `app/services/management_pg_read_repository.py`, new `tools/phase3gb_management_read_contract_test.py`, and this README.

## Safe tests
Run static test first:

```
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3gb_management_read_contract_test.py
```

In a dedicated terminal for local PG *only*, set existing `CORE_IDENTITY_PG_HOST=127.0.0.1`, `CORE_IDENTITY_PG_PORT=5433`, `CORE_IDENTITY_PG_DATABASE=coreanalytics`, `CORE_IDENTITY_PG_USER=coreanalytics_app`, `CORE_IDENTITY_PG_PASSWORD` securely, `CORE_IDENTITY_PASSWORD_PROVIDER=postgres` plus:

```
export CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER=postgres
PYTHONPATH=. python tools/phase3gb_management_read_contract_test.py --live
```

When read-only smoke passes, restart ONLY the Flask trial process on localhost:5011 with the same environment:

```
PYTHONPATH=. python - <<'PY'
from server import app
app.run(host='127.0.0.1', port=5011, debug=False, use_reloader=False)
PY
```

Do NOT enable this in Flask 5001 or production. Reset flags must remain disabled. To revert, stop 5011, `unset CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER`, restart 5011. Existing API URLs, JSON shapes and frontend remain unchanged.

## Important limitations
- This is a read-only trial, not a full access-control or HTTP parity certification.
- SQL assumes local schema created during Phase 3A includes `group_menu_access.group_id/menu_id`, `voice_profile.user_id/voice_profile_id/created_at`, and `user_group_member.user_id/group_id`. The live smoke test checks SQL against local DB before HTTP testing.
- `get_user_access` reports only active groups and active menus with access. An authorization parity audit against Phase 3E is required before production use.
- The existing management blueprint does not gain new authentication guards in this patch. Do not expose Flask trial 5011 outside 127.0.0.1.
- No response body/account details are logged by the smoke script.
