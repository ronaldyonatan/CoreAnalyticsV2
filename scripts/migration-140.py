"""Emit the native Studio migration as a single transaction for psql."""
from pathlib import Path
import hashlib

root = Path(__file__).resolve().parents[1]/'voice-auth-backend/migrations'
print(r"""\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_advisory_xact_lock(hashtext('coreanalytics-134-windows'));
DO $guard$
BEGIN
 IF current_database()<>'coreanalytics' OR NOT EXISTS (
 SELECT FROM ca_identity.menu WHERE menu_code='DATA_STUDIO_CONNECTIONS' AND route_key='data_studio')
 THEN RAISE EXCEPTION 'Expected CoreAnalytics Menu Access baseline'; END IF;
END $guard$;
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
""")
for n in range(126,133):
    path, = root.glob(f'{n}_*.sql')
    source = path.read_text()
    assert source.count('\nBEGIN;')==source.count('\nCOMMIT;')==1 and source.rstrip().endswith('COMMIT;')
    body = source.split('\nBEGIN;')[1].split('\nCOMMIT;')[0]
    sha = hashlib.sha256(source.encode()).hexdigest()
    print(fr"""SELECT EXISTS (SELECT FROM ca_studio.native_release_migration
 WHERE release='1.4.0-{n}' AND checksum='{sha}') AS installed \gset
\if :installed
\echo Skipping {n}
\else
INSERT INTO ca_studio.native_release_migration(release,checksum) VALUES ('1.4.0-{n}','{sha}');
{body}
\endif""")
print("""DO $guard$
BEGIN
 IF NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.dataset_health_claim()', 'EXECUTE')
    OR has_function_privilege('coreanalytics_app','ca_studio.dataset_health_claim()', 'EXECUTE')
    OR NOT has_function_privilege('coreanalytics_app','ca_studio.maintain_alert_history()', 'EXECUTE')
    OR NOT has_table_privilege('coreanalytics_app','ca_studio.presentation_revision','INSERT')
    OR NOT has_table_privilege('coreanalytics_app','ca_studio.saved_analysis','SELECT')
    OR NOT has_table_privilege('coreanalytics_app','ca_studio.lineage_kpi','SELECT')
 THEN RAISE EXCEPTION 'Check native 1.4 permissions'; END IF;
END $guard$;
COMMIT;""")
