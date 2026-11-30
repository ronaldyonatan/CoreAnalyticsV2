# Phase 3E — session authorization shape fix (local preview)

Modified existing files: `app/services/auth_service.py`, `app/services/auth_api.py`.
New offline test: `tools/phase3e_session_contract_test.py`.

- `GET /api/auth/session` now includes `access: {groups: [...], menus: [...]}` in the same shape as `POST /api/auth/login`.
- Keeps `access_raw` for backward compatibility during local preview.
- Uses a shared access response normalizer: no second DB query needed.
- Invalid/absent grants fail closed; valid empty lists are allowed.
- Default BEAM path remains available; this does NOT complete cutover of management, reset or voice endpoints.

Install from `~/CoreAnalyticsV2` using `unzip -o <archive>`. Back up or commit your current work before overwriting files, and review diff first.

Run:

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
source ~/CoreAnalyticsV2/.venv/bin/activate
PYTHONPATH=. python tools/phase3e_session_contract_test.py
PYTHONPATH=. python tools/phase3c_provider_contract_test.py
PYTHONPATH=. python tools/phase3e_authorization_audit.py
```

The contract and authorization tests are read-only. For HTTP tests, restart only local Flask 5011 (Ctrl+C in its terminal, then start with the same explicit test environment). Do not change port 5001, Docker, or production. Never print login cookies or credentials.
