-- Opt-in OSS storage. Legacy snapshots stay at their original keys without a backfill.
CREATE TABLE IF NOT EXISTS ca_studio.oss_candidate_run (
    run_id uuid PRIMARY KEY REFERENCES ca_studio.job_run(run_id) ON DELETE CASCADE,
    digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
    activation xid8,
    verified boolean NOT NULL DEFAULT false,
    released boolean NOT NULL DEFAULT false
);
REVOKE ALL ON ca_studio.oss_candidate_run FROM PUBLIC, coreanalytics_app, coreanalytics_pipeline_worker;

-- The dispatcher selects the namespace from the leased job, never the submitted graph.
-- A second call pins the immutable manifest before recording a successful output.
CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_stage(r uuid,w uuid,g bigint,seal text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j ca_studio.job_run%ROWTYPE;
BEGIN
    SELECT * INTO j FROM ca_studio.job_run WHERE run_id=r AND worker_id=w AND lease_generation=g
      AND run_status='RUNNING' AND NOT cancel_requested AND lease_expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PIPELINE_LEASE_LOST'; END IF;
    IF j.object_type <> 'DATASET' THEN RETURN false; END IF;
    IF seal IS NULL THEN
        IF EXISTS(SELECT FROM ca_studio.oss_candidate_run WHERE run_id=r) THEN RETURN true; END IF;
        IF NOT EXISTS(SELECT FROM ca_studio.historical_validation_policy WHERE dataset_id=j.object_id) THEN
            RETURN false;
        END IF;
        INSERT INTO ca_studio.oss_candidate_run(run_id) VALUES(r);
    ELSE
        UPDATE ca_studio.oss_candidate_run SET digest=seal
          WHERE run_id=r AND (digest IS NULL OR digest=seal) AND NOT released;
        IF NOT FOUND THEN RAISE EXCEPTION 'OSS_CANDIDATE_CONFLICT'; END IF;
    END IF;
    RETURN true;
END $$;

CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_digest(r uuid)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT digest FROM ca_studio.oss_candidate_run WHERE run_id=r
$$;

-- A staged output must enter Forensics in the same transaction, never the normal direct path.
CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_pinned()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF EXISTS (SELECT FROM ca_studio.oss_candidate_run WHERE run_id=NEW.run_id)
       AND NOT EXISTS (SELECT FROM ca_studio.oss_candidate_run c
          JOIN ca_studio.historical_validation_policy p ON p.candidate_output_id=NEW.output_version_id
          WHERE c.run_id=NEW.run_id AND c.digest IS NOT NULL AND NOT c.released)
    THEN RAISE EXCEPTION 'OSS_CANDIDATE_NOT_PINNED'; END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS oss_candidate_pinned ON ca_studio.pipeline_output;
CREATE CONSTRAINT TRIGGER oss_candidate_pinned AFTER INSERT ON ca_studio.pipeline_output
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ca_studio.oss_candidate_pinned();

-- Superseded runs remain subject to the existing pin-aware retention queue.
-- Final decisions make the temporary copy collectible only at COMMIT.
CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_release()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    UPDATE ca_studio.oss_candidate_run c SET released=true,
      activation=CASE WHEN NEW.active_output_id=OLD.candidate_output_id THEN pg_current_xact_id() END
    FROM ca_studio.pipeline_output o WHERE o.output_version_id=OLD.candidate_output_id AND o.run_id=c.run_id;
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER oss_candidate_release AFTER UPDATE OF candidate_output_id
    ON ca_studio.historical_validation_policy FOR EACH ROW
    WHEN (OLD.candidate_output_id IS NOT NULL AND NEW.candidate_output_id IS NULL)
    EXECUTE FUNCTION ca_studio.oss_candidate_release();

-- Only the transaction that just won the signed PIC decision or worker CAS can acknowledge it.
CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_activation(o_id uuid,confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item jsonb;
BEGIN
    UPDATE ca_studio.oss_candidate_run c SET verified=c.verified OR confirm
      FROM ca_studio.pipeline_output o WHERE o.output_version_id=o_id AND o.run_id=c.run_id
        AND c.activation=pg_current_xact_id() AND c.digest IS NOT NULL
      RETURNING jsonb_build_object('run',c.run_id,'digest',c.digest) INTO item;
    RETURN item;
END $$;

CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_require_verification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NOT EXISTS(SELECT FROM ca_studio.oss_candidate_run
                  WHERE run_id=NEW.run_id AND verified AND activation=pg_current_xact_id())
    THEN RAISE EXCEPTION 'OSS_CANDIDATE_UNVERIFIED'; END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS oss_candidate_verified ON ca_studio.oss_candidate_run;
CREATE CONSTRAINT TRIGGER oss_candidate_verified AFTER UPDATE ON ca_studio.oss_candidate_run
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (NEW.activation IS NOT NULL AND OLD.activation IS NULL)
    EXECUTE FUNCTION ca_studio.oss_candidate_require_verification();

-- Lock one committed decision. Rollback after an OSS error keeps the cleanup retryable.
CREATE OR REPLACE FUNCTION ca_studio.oss_candidate_cleanup()
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    DELETE FROM ca_studio.oss_candidate_run WHERE run_id=(
        SELECT c.run_id FROM ca_studio.oss_candidate_run c JOIN ca_studio.job_run j USING(run_id)
        WHERE (c.released AND (c.activation IS NULL OR (c.verified AND c.activation<>pg_current_xact_id())))
           OR (j.run_status IN ('FAILED','CANCELLED') AND NOT EXISTS (
                 SELECT FROM ca_studio.pipeline_output o WHERE o.run_id=c.run_id))
        ORDER BY c.run_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED
    ) RETURNING run_id
$$;
REVOKE ALL ON FUNCTION ca_studio.oss_candidate_stage(uuid,uuid,bigint,text),
    ca_studio.oss_candidate_digest(uuid), ca_studio.oss_candidate_pinned(),
    ca_studio.oss_candidate_release(), ca_studio.oss_candidate_activation(uuid,boolean),
    ca_studio.oss_candidate_require_verification(), ca_studio.oss_candidate_cleanup()
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.oss_candidate_stage(uuid,uuid,bigint,text),
    ca_studio.oss_candidate_digest(uuid), ca_studio.oss_candidate_cleanup()
    TO coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.oss_candidate_activation(uuid,boolean)
    TO coreanalytics_pipeline_worker,coreanalytics_app;
