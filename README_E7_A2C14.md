# E7-A2C14 — Voice Owner Identity Reconciliation (read-only)

Confirmed prior state: BEAM has 3 distinct owners; PostgreSQL has 2 users; only 1 UUID matches. No credential or biometric migration is performed here.

This patch adds only `voice-auth-backend/tools/e7a2c14_identity_reconcile_preflight.py`. No changes to existing code, production Docker image, database, HBA, or feature flags.

## Install

From `~/CoreAnalyticsV2`:

```bash
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C14-Identity-Reconciliation.zip -d .
cd voice-auth-backend
```

## Run in temporary container (shares postgres-db network namespace)

```bash
docker run --rm -it --platform linux/amd64 \
  --network container:postgres-db \
  --entrypoint sh \
  --mount "type=bind,source=$PWD,target=/work,readonly" \
  -w /work \
  172.16.20.178/coreanalytics/voice-auth:v1.1.0 \
  -c '
    set -e
    python -m pip install --quiet --disable-pip-version-check \
      --no-cache-dir --target /tmp/e7a2c14-deps "psycopg[binary]>=3,<4"
    PYTHONPATH=/tmp/e7a2c14-deps:/work \
      python tools/e7a2c14_identity_reconcile_preflight.py
  '
```

A password prompt appears for the restricted transfer login; do not paste password into chat.

## Meaning of output

- `missing_uuid`: BEAM owners absent by UUID from PG.
- `beam_user_lookup_failed`: `CoreUserGet` did not return exactly one user or request failed.
- `username_conflicts` and `email_conflicts`: different PG UUID already uses the source's identifier.
- `existing_uuid_metadata_drift`: same UUID exists, but username/email values differ (requires review; may include permissible email updates).
- `api_password_hash_unavailable`: API did not return a password hash; never invent/reset/copy a hash blindly.

Output deliberately contains only counts and stage/status. The BEAM user API may differ in field names; this tool refuses ambiguous records instead of assuming schema. It does not read Voice samples and does not modify database state. No import or cutover is authorized until the reconciliation and credential policy are reviewed.
