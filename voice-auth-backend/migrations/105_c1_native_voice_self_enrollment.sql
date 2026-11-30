\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE UNIQUE INDEX IF NOT EXISTS c1_voice_profile_active_user_idx
    ON ca_identity.voice_profile (user_id) WHERE is_active;

GRANT SELECT ON ca_identity.voice_profile, ca_identity.voice_sample TO coreanalytics_app;
GRANT INSERT (
    voice_profile_id, user_id, model_name, model_version, embedding_dimension,
    centroid_embedding, threshold, sample_count, is_active, created_at, updated_at
) ON ca_identity.voice_profile TO coreanalytics_app;
GRANT UPDATE (is_active, updated_at) ON ca_identity.voice_profile TO coreanalytics_app;
GRANT INSERT (
    voice_sample_id, voice_profile_id, sample_no, storage_path, duration_ms,
    quality_score, embedding, is_valid, created_at
) ON ca_identity.voice_sample TO coreanalytics_app;

COMMIT;
