-- Keep imported schedules inactive until their verified BEAM copy is disabled.
-- The check also fences a dispatch transaction when advancing an enabled slot.
CREATE FUNCTION ca_studio.c1_require_beam_schedule_handoff()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $guard$
BEGIN
    IF NEW.enabled AND (
        EXISTS (
            SELECT 1 FROM ca_studio.beam_verified_object proof
            WHERE proof.object_type='SCHEDULE' AND proof.object_id=NEW.schedule_id
        ) OR EXISTS (
            SELECT 1 FROM ca_studio.object_document original
            WHERE original.object_type='SCHEDULE' AND original.object_id=NEW.schedule_id
              AND original.document->>'source'='BEAM'
        )
    ) AND NOT EXISTS (
        SELECT 1 FROM ca_studio.beam_verified_object proof
        WHERE proof.object_type='SCHEDULE' AND proof.object_id=NEW.schedule_id
          AND proof.source_payload->'source_enabled'='false'::jsonb
          AND proof.source_payload ? 'access'
    ) THEN
        RAISE EXCEPTION USING ERRCODE='P7S01', MESSAGE='SCHEDULER_BEAM_HANDOFF_PENDING';
    END IF;
    RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION ca_studio.c1_require_beam_schedule_handoff()
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE TRIGGER c1_require_beam_schedule_handoff
BEFORE INSERT OR UPDATE OF enabled,next_fire_at ON ca_studio.scheduler_state
FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_require_beam_schedule_handoff();
