# Phase 3G-C1-G Source Audit (read-only)

No existing files changed. Does not run SQL, HTTP, or import application code.

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
PYTHONPATH=. python tools/phase3gc1g_auth_contract_audit.py
```

The output is only an inventory of code locations and string matches. It cannot prove permission parity with BEAM. Review BEAM permission contract before implementing C1-G authorization and request-token CSRF protection. Do NOT enable `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE`.
