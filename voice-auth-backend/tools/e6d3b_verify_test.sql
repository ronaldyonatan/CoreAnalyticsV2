\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
\echo 'STOP: require -v snapshot_id=<uuid>'
\quit 3
\endif
BEGIN READ ONLY;
DO $$ BEGIN IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'Wrong DB'; END IF; END $$;
WITH sid AS (SELECT :'snapshot_id'::uuid AS id)
SELECT
 (SELECT count(*) FROM ca_studio.e6d_promotion_batch b,sid WHERE b.snapshot_id=sid.id) AS committed_batches,
 (SELECT count(*) FROM ca_studio.object_owner) AS live_owner,
 (SELECT count(*) FROM ca_studio.object_share) AS live_share,
 (SELECT count(*) FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\' AND NOT is_active AND password_hash IS NULL) AS inactive_fixtures_user,
 (SELECT count(*) FROM ca_identity.user_group WHERE group_code LIKE 'E6D3B\_%' ESCAPE '\' AND NOT is_active) AS inactive_fixtures_group;
ROLLBACK;
