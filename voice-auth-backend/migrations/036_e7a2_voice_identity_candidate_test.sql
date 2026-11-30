\set ON_ERROR_STOP on
-- E7-A2A: dormant voice identity storage candidate. TEST/STAGING ONLY.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $$ BEGIN
  IF current_database() NOT IN ('coreanalytics_c1_test','coreanalytics_c1_staging') THEN
    RAISE EXCEPTION 'STOP: refuse database %', current_database();
  END IF;
  IF to_regclass('ca_identity.user_account') IS NULL THEN
    RAISE EXCEPTION 'STOP: missing ca_identity.user_account';
  END IF;
  IF to_regclass('ca_identity.e7a2_voice_profile_candidate') IS NOT NULL
     OR to_regclass('ca_identity.e7a2_voice_sample_candidate') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: candidate tables already exist; inspect before rerunning';
  END IF;
END $$;

CREATE TABLE ca_identity.e7a2_voice_profile_candidate (
  voice_profile_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
  model_name text NOT NULL CHECK (length(btrim(model_name)) BETWEEN 1 AND 200),
  model_version text NOT NULL CHECK (length(btrim(model_version)) BETWEEN 1 AND 100),
  embedding_dimension integer NOT NULL CHECK (embedding_dimension BETWEEN 1 AND 65536),
  threshold double precision NOT NULL CHECK (threshold BETWEEN -1 AND 1),
  centroid_embedding bytea,
  sample_count integer NOT NULL DEFAULT 0 CHECK (sample_count BETWEEN 0 AND 1000),
  profile_status text NOT NULL DEFAULT 'ENROLLING'
    CHECK (profile_status IN ('ENROLLING','ACTIVE','REVOKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT e7a2_centroid_dimension_valid CHECK (
    centroid_embedding IS NULL OR octet_length(centroid_embedding) = embedding_dimension * 4
  ),
  CONSTRAINT e7a2_active_has_centroid CHECK (
    profile_status <> 'ACTIVE' OR (centroid_embedding IS NOT NULL AND sample_count > 0)
  )
);
-- Prevent concurrent active profiles for a user; historical/revoked permitted.
CREATE UNIQUE INDEX e7a2_voice_active_user_candidate_idx
  ON ca_identity.e7a2_voice_profile_candidate(user_id)
  WHERE profile_status = 'ACTIVE';

CREATE TABLE ca_identity.e7a2_voice_sample_candidate (
  voice_sample_id uuid PRIMARY KEY,
  voice_profile_id uuid NOT NULL REFERENCES ca_identity.e7a2_voice_profile_candidate(voice_profile_id)
    ON DELETE RESTRICT,
  sample_no integer NOT NULL CHECK (sample_no BETWEEN 1 AND 1000),
  storage_path text NOT NULL CHECK (length(btrim(storage_path)) BETWEEN 1 AND 1024),
  duration_ms integer NOT NULL CHECK (duration_ms > 0),
  quality_score double precision NOT NULL CHECK (quality_score BETWEEN -1000000000 AND 1000000000),
  embedding bytea NOT NULL CHECK (octet_length(embedding) > 0 AND octet_length(embedding) % 4 = 0),
  is_valid boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT e7a2_sample_number_unique UNIQUE(voice_profile_id, sample_no)
);
CREATE INDEX e7a2_voice_sample_profile_idx
  ON ca_identity.e7a2_voice_sample_candidate(voice_profile_id);

-- Embeddings are biometric data: no implicit reader access at this stage.
REVOKE ALL ON TABLE ca_identity.e7a2_voice_profile_candidate,
                    ca_identity.e7a2_voice_sample_candidate FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coreanalytics_app') THEN
    REVOKE ALL ON TABLE ca_identity.e7a2_voice_profile_candidate,
                        ca_identity.e7a2_voice_sample_candidate FROM coreanalytics_app;
  END IF;
END $$;
DO $$ BEGIN
  IF has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','SELECT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','SELECT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_profile_candidate','INSERT')
    OR has_table_privilege('coreanalytics_app','ca_identity.e7a2_voice_sample_candidate','INSERT') THEN
    RAISE EXCEPTION 'STOP: app access remains on sensitive voice candidate tables';
  END IF;
  RAISE NOTICE 'PASS: E7-A2A voice candidate schema created; application access denied';
END $$;
COMMIT;
