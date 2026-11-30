# E7-A2C13 — Identity Mapping Probe

Read-only diagnostic of BEAM active Voice profile owner UUIDs against `ca_identity.user_account` in the isolated PostgreSQL TEST database. Outputs **counts only**, never UUIDs, embeddings, audio, tokens or passwords. Does not migrate users or biometrics. No changes to live CoreAnalytics, BEAM or PostgreSQL privileges.

## Install

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C13-Identity-Mapping-Probe.zip -d .
cd voice-auth-backend
```

## Run

This reuses a throwaway runtime with `--network container:postgres-db`. The backend source (including `.env`) is mounted read-only. Run only in an authorized environment. The temporary container needs access to BEAM and PyPI for the temporary dependency install.

```bash
docker run --rm -it --platform linux/amd64 \
  --network container:postgres-db \
  --entrypoint sh \
  --mount "type=bind,source=$PWD,target=/work,readonly" \
  -w /work \
  172.16.20.178/coreanalytics/voice-auth:v1.1.0 \
  -c '
    set -e
    python -m pip install --disable-pip-version-check --no-cache-dir \
      --target /tmp/e7a2c13-deps "psycopg[binary]>=3,<4" >/dev/null
    PYTHONPATH=/tmp/e7a2c13-deps:/work \
      python tools/e7a2c13_identity_mapping_probe.py
  '
```

Input: password for the restricted transfer login, via hidden terminal prompt. If expired, re-provision it using the previously vetted E7-A2C12 procedure before running this probe. Do not post secrets.

Result `IDENTITY_MAPPING_INCOMPLETE` means the users must be migrated/mapped with preserved UUIDs before attempting Voice transfer. No placeholder accounts or constraint removal. The probe reports only aggregate counts and does not request voice samples or audio. The BEAM profile API may include centroid embeddings in its response; the probe ignores these fields and does not print or persist them.
