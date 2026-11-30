-- Exercise the same transaction used by the live runner.
CREATE TEMP TABLE rehearsal_before AS SELECT ca_studio.c1_catalog_handoff_digest() AS digest;

CREATE EXTENSION dblink;
SELECT public.dblink_connect('local_ui',
    format('host=%s dbname=%s',current_setting('unix_socket_directories'),current_database()));
SELECT public.dblink_exec('local_ui','DO $$BEGIN PERFORM pg_advisory_lock_shared(1264110); END$$');
DO $test$
BEGIN
    PERFORM ca_studio.c1_apply_catalog_handoff((SELECT plan FROM rehearsal_input));
    RAISE EXCEPTION 'CATALOG_HANDOFF_ACCEPTED_WITH_LOCAL_SESSION';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'CATALOG_HANDOFF_LOCAL_SESSION_RUNNING' THEN RAISE; END IF;
END
$test$;
SELECT public.dblink_disconnect('local_ui');

BEGIN;
DO $test$
BEGIN
    ASSERT ca_studio.c1_apply_catalog_handoff((SELECT plan FROM rehearsal_input))=31;
    ASSERT (SELECT count(*) FROM ca_studio.catalog_provider_handoff)=1;
    ASSERT NOT EXISTS (
        SELECT 1 FROM ca_studio.object_catalog c
        JOIN ca_studio.scheduler_state s ON c.object_id=s.schedule_id
        WHERE c.object_type='SCHEDULE' AND c.object_status='NATIVE_SCHEDULE'
          AND (s.enabled OR s.next_fire_at IS NOT NULL OR s.last_fire_at IS NOT NULL)
    );
END
$test$;
ROLLBACK;

DO $test$
BEGIN
    ASSERT ca_studio.c1_catalog_handoff_digest()=(SELECT digest FROM rehearsal_before);
    ASSERT NOT EXISTS (TABLE ca_studio.catalog_provider_handoff);
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_apply_catalog_handoff(jsonb)','EXECUTE');
    ASSERT NOT has_function_privilege('coreanalytics_pipeline_worker','ca_studio.c1_cutback_catalog_handoff()','EXECUTE');
END
$test$;

SELECT ca_studio.c1_apply_catalog_handoff(plan) FROM rehearsal_input;
DO $test$
BEGIN
    ASSERT ca_studio.c1_apply_catalog_handoff((SELECT plan FROM rehearsal_input))=0;
END
$test$;

BEGIN;
INSERT INTO ca_studio.dashboard_publication(fixture) VALUES (1);
DO $test$
BEGIN
    PERFORM ca_studio.c1_cutback_catalog_handoff();
    RAISE EXCEPTION 'CATALOG_HANDOFF_UNSAFE_CUTBACK_ACCEPTED';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'CATALOG_HANDOFF_CUTBACK_RECONCILIATION_REQUIRED' THEN RAISE; END IF;
    ASSERT (SELECT count(*) FROM ca_studio.catalog_provider_handoff)=1;
    ASSERT (SELECT count(*) FROM ca_studio.dashboard_publication)=1;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
    ASSERT ca_studio.c1_cutback_catalog_handoff()=31;
    ASSERT ca_studio.c1_catalog_handoff_digest()=(SELECT digest FROM rehearsal_before);
    ASSERT ca_studio.c1_cutback_catalog_handoff()=0;
END
$test$;
