"""Emit one transaction. The integration test embeds the same body and rolls back."""
from pathlib import Path
import hashlib
import sys

root = Path(__file__).resolve().parents[1]/'voice-auth-backend/migrations'
blocks = []
for number in (120,121,122):
    path, = root.glob(f'{number}_*.sql')
    blocks.append('\n'.join(line for line in path.read_text().splitlines()
                            if line not in ('BEGIN;', 'COMMIT;')))
sql = '\n'.join(blocks)
checksum = hashlib.sha256(sql.encode()).hexdigest()
candidate_sql = (root/'123_local_oss_candidates.sql').read_text()
candidate_checksum = hashlib.sha256(candidate_sql.encode()).hexdigest()
if __name__ == '__main__':
    if sys.argv[1:] not in ([], ['--body']):
        raise SystemExit('Invalid arguments')
    if len(sys.argv)==1:
        print(r'\set ON_ERROR_STOP on')
        print('BEGIN;')
    print(r"""
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='90s';
SELECT pg_advisory_xact_lock(hashtext('coreanalytics-134-windows'));
DO $pre$
BEGIN
 IF current_database()<>'coreanalytics'
    OR to_regclass('ca_studio.historical_validation_materialization') IS NULL
    OR to_regprocedure('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)') IS NULL
    OR to_regprocedure('ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text)') IS NULL
    OR to_regprocedure('ca_studio.c1_native_stored_snapshot(uuid)') IS NULL THEN
   RAISE EXCEPTION 'Missing SQL Query or Data Forensics baseline';
 END IF;
END $pre$;
LOCK TABLE ca_studio.job_run, ca_studio.historical_validation_policy,
 ca_studio.historical_validation_setup, ca_studio.historical_validation_retired_candidate,
 ca_ea.meeting_invitation IN SHARE ROW EXCLUSIVE MODE;
DO $idle$
BEGIN
 IF EXISTS (SELECT FROM ca_studio.job_run WHERE run_status IN ('RUNNING','QUEUED'))
    OR EXISTS (SELECT FROM ca_studio.historical_validation_policy WHERE lease_expires_at>now() OR state='checking')
    OR EXISTS (SELECT FROM ca_studio.historical_validation_setup WHERE status IN ('queued','checking'))
    OR EXISTS (SELECT FROM ca_studio.historical_validation_retired_candidate WHERE lease_expires_at>now())
    OR EXISTS (SELECT FROM ca_ea.meeting_invitation WHERE state='sending')
 THEN RAISE EXCEPTION 'Worker busy. Retry in a quiet period.'; END IF;
END $idle$;
CREATE TABLE IF NOT EXISTS ca_studio.native_release_migration (
 release text PRIMARY KEY, checksum text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.native_release_migration FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
SELECT EXISTS(SELECT FROM ca_studio.native_release_migration WHERE release='1.3.4-windows' AND checksum='CHECKSUM') AS installed \gset
\if :installed
\echo Migrasi sudah terpasang
\else
INSERT INTO ca_studio.native_release_migration(release,checksum) VALUES('1.3.4-windows','CHECKSUM');
""".replace('CHECKSUM',checksum))
    print(sql)
    print(r"""
\endif
SELECT EXISTS(SELECT FROM ca_studio.native_release_migration
 WHERE release='1.3.4-oss-candidates' AND checksum='CANDIDATE_SUM') AS candidates_installed \gset
\if :candidates_installed
\echo Migrasi kandidat OSS sudah terpasang
\else
INSERT INTO ca_studio.native_release_migration(release,checksum)
 VALUES('1.3.4-oss-candidates','CANDIDATE_SUM');
""".replace('CANDIDATE_SUM',candidate_checksum))
    print(candidate_sql)
    print(r"""
\endif
DO $check$
BEGIN
 IF NOT has_function_privilege('coreanalytics_app','ca_studio.oss_candidate_activation(uuid,boolean)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.oss_candidate_activation(uuid,boolean)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.oss_candidate_stage(uuid,uuid,bigint,text)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.oss_candidate_digest(uuid)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.oss_candidate_cleanup()','EXECUTE')
    OR has_function_privilege('coreanalytics_app','ca_studio.oss_candidate_cleanup()','EXECUTE')
    OR has_table_privilege('coreanalytics_app','ca_studio.oss_candidate_run','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('coreanalytics_pipeline_worker','ca_studio.oss_candidate_run','SELECT,INSERT,UPDATE,DELETE')
    OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('A','O') AND (
      (tgrelid='ca_studio.pipeline_output'::regclass AND tgname='oss_candidate_pinned' AND tginitdeferred)
      OR (tgrelid='ca_studio.historical_validation_policy'::regclass AND tgname='oss_candidate_release')
      OR (tgrelid='ca_studio.oss_candidate_run'::regclass AND tgname='oss_candidate_verified' AND tginitdeferred))) <> 3
 THEN RAISE EXCEPTION 'Check OSS candidate grants or triggers'; END IF;
 IF NOT has_function_privilege('coreanalytics_app','ca_studio.dataset_refresh_control(uuid,uuid,bigint,uuid,text,text)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_app','ca_studio.forensic_window_control(uuid,uuid,bigint,uuid,text,text)','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.forensic_tick()','EXECUTE')
    OR NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.forensic_window_step(uuid,uuid,bigint,text,integer,bigint,jsonb)','EXECUTE')
    OR has_table_privilege('coreanalytics_app','ca_studio.dataset_refresh_config','INSERT,UPDATE,DELETE')
    OR has_table_privilege('coreanalytics_pipeline_worker','ca_studio.forensic_window_run','INSERT,UPDATE,DELETE')
    OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='ca_studio.pipeline_output'::regclass
                  AND tgname='forensic_output_guard' AND tgenabled IN ('A','O'))
 THEN RAISE EXCEPTION 'Check grants or publication trigger'; END IF;
END $check$;
""")
    if len(sys.argv)==1:
        print('COMMIT;')
