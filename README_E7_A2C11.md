# E7-A2C11 — HBA SCRAM Cutover (postgres-db only)

New file: `voice-auth-backend/tools/e7a2c11_hba_cutover.py`.

Prerequisite: E7-A2C10 staged files in `~/e7a2c10-hba-stage/` and three previously successful non-loopback SCRAM password probes.

## First (no changes)

```bash
cd ~/CoreAnalyticsV2/voice-auth-backend
python tools/e7a2c11_hba_cutover.py --preflight
```

## Apply (changes live authentication for ALL databases in postgres-db)

Only proceed after verifying other clients using `postgres-db` won't depend on local `trust`, and you have an administrator recovery path. The container `airflow-etl-postgres-1` and `superset_db` are not touched.

```bash
python tools/e7a2c11_hba_cutover.py --apply --ack-shared-cluster-hba-change
```

The script validates that the live HBA is byte-identical to the staged original, saves a backup in the DB container, atomically installs the staged candidate, validates HBA syntax before reload, reloads with `pg_ctl`, then performs negative authentication checks on Unix socket, IPv4 and IPv6 loopback. An automatic rollback is attempted if any phase after replacement fails. Positive password auth still requires manual confirmation; automatic rollback cannot account for external client failures or a crashed/unreachable Docker daemon.

## Postapply positive test (interactive)

```bash
docker exec -it postgres-db psql -h 127.0.0.1 -U postgres -d coreanalytics_c1_test -W -c 'SELECT current_user, inet_client_addr();'
```

Expected: prompts for password and succeeds. Do not share passwords.

## Manual rollback after a successful apply, if needed

Replace `BACKUP_FULL_PATH` with the exact backup path printed by the script (do not include placeholder brackets):

```bash
# BACKUP_FULL_PATH is an example placeholder; substitute the actual path first
BACKUP_FULL_PATH='/var/lib/postgresql/data/pg_hba.conf.e7a2c11-backup-REPLACE_ME'
docker exec -u 0 postgres-db sh -c 'cp -p "$1" "$2"' sh "$BACKUP_FULL_PATH" \
  "$(docker exec postgres-db sh -c 'printf %s "$PGDATA"')/pg_hba.conf"
docker exec -u postgres postgres-db sh -c 'pg_ctl reload -D "$PGDATA"'
```

If `SHOW hba_file` points somewhere other than `$PGDATA/pg_hba.conf`, use the actual `SHOW hba_file` path for rollback. Avoid changing HBA outside `postgres-db`.

**Caution:** Existing PostgreSQL replication TRUST records are preserved, so this step does not remove *all* trust rules or guarantee full cluster security.
