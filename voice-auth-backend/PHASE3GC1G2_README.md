# CoreAnalyticsV2 Phase 3G-C1-G2 — PG authorization only

Modified existing file: app/routes/management_api.py (complete replacement based on user-provided source paste). New file: app/services/management_pg_authorization.py.

Only C1 routes receive an additional server-side `can_edit` check after the existing session, write gate, origin/preview CSRF and `can_view` checks. All non-C1 routes unchanged. No frontend/DB/BEAM/5001 changes. C1 CSRF remains preview-only; do not enable C1 write flag.

Source was supplied as Markdown with HTML indentation and Markdown escapes. It was decoded and two obvious paste-format artifacts were repaired: literal backslash before `http://` and email regex sequences mangled into `**\.**`. Review diff against your original before replacing in DEV.

Install via: `unzip -o CoreAnalyticsV2-Phase3GC1G2-Backend-Authorization.zip -d ~/CoreAnalyticsV2` after backing up file and reviewing diff.

Verify in DEV: `python -m py_compile app/routes/management_api.py app/services/management_pg_authorization.py`; `PYTHONPATH=. python -c 'from app.services.management_pg_authorization import can_edit_user_management; assert can_edit_user_management("invalid") is False; print("PASS")'`.

Still needed: G3 CSRF, G4 regression, permission revocation concurrency safety, verified positive HTTP write with disposable account. Keep `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` unset.
