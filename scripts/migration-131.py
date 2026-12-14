"""Generate a single transactional psql migration for the 1.3.0 native release."""
import hashlib
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'voice-auth-backend/migrations'
parts = []
# SQL query editor (112–114) is still limited to the approved local connection.
for number in (110, 111, 115, 116, 117, 118, 119):
    path, = root.glob(f'{number}_*.sql')
    parts.append('-- ' + path.name)
    parts.extend(line for line in path.read_text().splitlines()
                 if line not in ('BEGIN;', 'COMMIT;', r'\set ON_ERROR_STOP on'))
sql = '\n'.join(parts) + """
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_worker_ping(uuid),
 ca_studio.historical_validation_claim(uuid,integer),ca_studio.historical_validation_setup_heartbeat(uuid,bigint,uuid,integer),
 ca_studio.historical_validation_setup_finish(uuid,bigint,uuid,boolean),ca_studio.historical_validation_heartbeat(uuid,uuid,bigint,uuid,integer),
 ca_studio.historical_validation_worker_fail(uuid,uuid,bigint,uuid),ca_studio.historical_validation_retire_claim(uuid),
 ca_studio.historical_validation_retire_finish(uuid,uuid),
 ca_studio.historical_validation_worker_complete(uuid,uuid,uuid,bigint,uuid,jsonb,uuid,text,bigint,uuid,uuid,bigint)
 TO coreanalytics_pipeline_worker;
"""
checksum = hashlib.sha256(sql.encode()).hexdigest()
print(r"""
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='90s';
SELECT pg_advisory_xact_lock(hashtext('coreanalytics-native-1.3.1'));
DO $check$
BEGIN
 IF current_database()<>'coreanalytics' OR to_regclass('ca_ea.workspace') IS NULL
 OR to_regclass('ca_studio.pipeline_output') IS NULL
 OR to_regclass('ca_studio.beam_stored_snapshot_source') IS NULL
 OR to_regclass('ca_studio.native_dataset_archive') IS NULL
 OR to_regprocedure('ca_studio.c1_native_stored_snapshot(uuid)') IS NULL
 OR to_regprocedure('public.hmac(bytea,bytea,text)') IS NULL THEN
   RAISE EXCEPTION 'Production database baseline mismatch';
 END IF;
END $check$;
CREATE TABLE IF NOT EXISTS ca_studio.native_release_migration (
 release text PRIMARY KEY, checksum text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.native_release_migration FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
SELECT EXISTS(SELECT FROM ca_studio.native_release_migration WHERE release='1.3.1' AND checksum='CHECKSUM') AS applied \gset
\if :applied
\echo Database 1.3.1 sudah terpasang.
\else
INSERT INTO ca_studio.native_release_migration(release,checksum) VALUES ('1.3.1','CHECKSUM');
""".replace('CHECKSUM', checksum))
print(sql)
print(r"""
\endif
DO $verify$
BEGIN
 IF NOT has_function_privilege('coreanalytics_app','ca_studio.data_forensics_overview(uuid,bigint,uuid,text)','EXECUTE')
 OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.historical_validation_claim(uuid,integer)','EXECUTE')
 OR has_table_privilege('coreanalytics_app','ca_studio.historical_validation_audit','SELECT')
 OR NOT has_table_privilege('coreanalytics_app','ca_ea.task_file','INSERT') THEN
    RAISE EXCEPTION 'Release permissions mismatch';
 END IF;
END $verify$;
COMMIT;
""")
