# C1 Native Read Preview — SQLSTATE 42501 Security-Safe Fix

**Scope:** replace ONLY `scripts/c1_studio_final_native_one_pass.py`. No SQL migration changes; leave SQL 037 hash, HMAC key, previously installed schema, and imported 41 objects untouched. Do not run migration 037 or imports again.

Previous run: `PASS_C1_NATIVE_PREVIEW_INSTALLED_READ_ONLY` then `POSTGRES_SQLSTATE_42501` during app-role verification. Root-cause candidate: name-based check of `ca_studio_preview.signing_secret` under the app role, which is intentionally barred from that schema. The patch uses `pg_catalog` OIDs to check privileges without demanding schema USAGE. It also reports the exact failing stage if 42501 remains.

Run on the Mac after stopping old Flask/Vite runners; PostgreSQL Docker stays running:

```bash
cd ~/CoreAnalyticsV2 && \
cp scripts/c1_studio_final_native_one_pass.py scripts/c1_studio_final_native_one_pass.py.before_42501_fix && \
unzip -o ~/Downloads/C1-Native-Preview-42501-Privilege-Fix.zip -d . && \
voice-auth-backend/.venv-local-full/bin/python scripts/c1_studio_final_native_one_pass.py --apply --local
```

Expected rerun (if permissions are right): `PASS_C1_NATIVE_PREVIEW_ALREADY_INSTALLED`, `PASS_C1_NATIVE_APP_ACL_OID_CHECKS`, `PASS_C1_NATIVE_APP_ROLE_READ_PARITY: objects=41`, `PASS_C1_NATIVE_LOCAL_HTTP_AND_VITE_PROXY_ANONYMOUS_GUARDS`.

No new DDL, no backup, no approval is needed if the previous SQL 037 installation and local private signing key match. The script will fail closed on mismatched keys, hashes, access control, missing schema USAGE or any other SQLSTATE. Do **not** grant `USAGE` to `ca_studio_preview`, `SELECT` to metadata tables, or disable the write fence. Do not share private backup or signing key.

If the runner stops with `BLOCKED_C1_NATIVE_PRIVILEGE_SIGNED_READ_*` or a schema privilege code, send only that safe diagnostic line, not DB error details. This patch is statically tested only; the PostgreSQL MAIN is not accessible from the sandbox.
