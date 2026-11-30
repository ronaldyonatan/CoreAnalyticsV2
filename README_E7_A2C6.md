# E7-A2C6 — Shared-cluster HBA guard (restricted voice transfer login)

**Purpose:** Restrict the *future* test-only biometric transfer login to `coreanalytics_c1_test` on local socket/loopback with SCRAM authentication and reject it elsewhere. No password provisioning and no transfer is performed. This patch adds **one new Python file** only.

**Preconditions:** Existing `postgres-db` container is the correct shared cluster, current `coreanalytics_e7a2_voice_transfer_login` is `NOLOGIN`, `NOINHERIT`, no password, and you have reviewed the security implications with the cluster administrator. The tool refuses to proceed otherwise. Run on the Mac with Docker CLI available. Docker container `postgres-db` must have `psql`, `stat`, `cp`, `chown`, `chmod` and permit Docker copy and reload.

**Important limitation:** Existing HBA `trust` entries for all OTHER roles (including `postgres`) are still dangerous! This guard is *not* sufficient to make this shared cluster appropriate for storing real voice biometrics. Do not provision the transfer login password or perform sensitive transfer until ALL local/loopback `trust` rules have been replaced with tested authentication or access to the cluster has been otherwise strongly isolated. Protect production data and arrange maintenance approval for full HBA hardening.

## Installation

```sh
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C6-Shared-Cluster-HBA-Guard.zip -d .
cd voice-auth-backend
python -m py_compile tools/e7a2c6_hba_guard.py
python tools/e7a2c6_hba_guard.py --plan
```

`--plan` reads the database and displays the proposed first-match HBA rules without changing anything. These rules are scoped only to `coreanalytics_e7a2_voice_transfer_login`.

## Applying (ONLY after reviewing the plan and maintenance implications)

```sh
python tools/e7a2c6_hba_guard.py --apply --ack-shared-cluster-hba-change
python tools/e7a2c6_hba_guard.py --verify
```

`--apply` backs up the current HBA file to `<hba_path>.e7a2c6.prechange.bak` in the PostgreSQL container, prepends the five narrow rules, preserves ownership and file mode, validates PostgreSQL HBA parsing, reloads HBA, and verifies the first five parsed entries. On detection of failure after backup, attempts to restore and reload the original. It never restarts PostgreSQL. If your HBA file is externally managed (e.g. Kubernetes secret, read-only bind mount, config manager), do **not** run `--apply`; manage the file with its owner instead.

**Recovery** if you need to undo the changes (use the exact HBA path printed by `--plan`):

```sh
# inspect path from --plan first and replace <hba_path> below accordingly
# docker exec -u 0 postgres-db cp -p '<hba_path>.e7a2c6.prechange.bak' '<hba_path>'
# docker exec postgres-db psql -U postgres -d coreanalytics_c1_test -c 'SELECT pg_reload_conf()'
```

The tool prints no password or biometric values. Neither `coreanalytics` database nor BEAM are modified. Role remains `NOLOGIN`. The intended next task is assessing/test-planning full HBA hardening for local admin connections before any password or real biometric transfer.
