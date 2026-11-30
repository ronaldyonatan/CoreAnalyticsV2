-- DESTRUCTIVE for E6-D3B-promoted data in test DB only, never source snapshot.
-- Requires exact snapshot ID; aborts rather than erasing if rows drifted.
\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
\echo 'STOP: require -v snapshot_id=<uuid>'
\quit 3
\endif
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(130028,3);
CREATE TEMP TABLE e6d3b_ctx ON COMMIT DROP AS SELECT :'snapshot_id'::uuid AS snapshot_id;
DO $$
DECLARE sid uuid;
BEGIN
 SELECT snapshot_id INTO sid FROM e6d3b_ctx;
 IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: wrong database'; END IF;
 IF (SELECT count(*) FROM ca_studio.e6d_promotion_batch WHERE snapshot_id=sid)<>1 OR
    (SELECT count(*) FROM ca_studio.e6d_promotion_batch)<>1 THEN RAISE EXCEPTION 'STOP: batch marker missing or ambiguous'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_owner)<>42 OR (SELECT count(*) FROM ca_studio.object_share)<>3 THEN RAISE EXCEPTION 'STOP: unexpected active rows'; END IF;
 IF EXISTS (
 SELECT 1 FROM ca_studio.e6d_owner_candidate c
 LEFT JOIN ca_studio.object_owner o USING(object_type,object_id)
 WHERE c.snapshot_id=sid AND (o.owner_user_id IS DISTINCT FROM c.owner_user_id OR o.object_id IS NULL)
 ) OR EXISTS (
 SELECT 1 FROM ca_studio.e6d_share_candidate c
 LEFT JOIN ca_studio.object_share s USING(object_type,object_id,principal_type,principal_id)
 WHERE c.snapshot_id=sid AND (s.access_role IS DISTINCT FROM c.access_role OR s.object_id IS NULL)
 ) THEN RAISE EXCEPTION 'STOP: active metadata drift; manual review required'; END IF;
 IF (SELECT count(*) FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\')<>2 OR
    (SELECT count(*) FROM ca_identity.user_group WHERE group_code LIKE 'E6D3B\_%' ESCAPE '\')<>1 THEN
    RAISE EXCEPTION 'STOP: fixture count mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM ca_identity.user_account u WHERE u.username LIKE 'e6d3b\_%' ESCAPE '\'
  AND NOT EXISTS(SELECT 1 FROM ca_studio.e6d_owner_candidate c WHERE c.snapshot_id=sid AND c.owner_user_id=u.user_id))
  OR EXISTS(SELECT 1 FROM ca_identity.user_group g WHERE g.group_code LIKE 'E6D3B\_%' ESCAPE '\'
  AND NOT EXISTS(SELECT 1 FROM ca_studio.e6d_admin_group_candidate c WHERE c.snapshot_id=sid AND c.group_id=g.group_id))
  THEN RAISE EXCEPTION 'STOP: unknown fixture identity'; END IF;
 IF EXISTS (SELECT 1 FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\'
   AND (is_active OR password_hash IS NOT NULL OR email IS NOT NULL)) OR
    EXISTS (SELECT 1 FROM ca_identity.user_group WHERE group_code LIKE 'E6D3B\_%' ESCAPE '\' AND is_active) THEN
    RAISE EXCEPTION 'STOP: fixtures modified'; END IF;
 IF EXISTS (SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_account u ON u.user_id=m.user_id
     WHERE u.username LIKE 'e6d3b\_%' ESCAPE '\') OR
    EXISTS (SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g ON g.group_id=m.group_id
     WHERE g.group_code LIKE 'E6D3B\_%' ESCAPE '\') THEN
    RAISE EXCEPTION 'STOP: fixture membership exists'; END IF;
END $$;
DELETE FROM ca_studio.object_share s WHERE EXISTS (
 SELECT 1 FROM ca_studio.e6d_share_candidate c WHERE c.snapshot_id=:'snapshot_id'::uuid
 AND c.object_type=s.object_type AND c.object_id=s.object_id AND c.principal_type=s.principal_type AND c.principal_id=s.principal_id);
DELETE FROM ca_studio.object_owner o WHERE EXISTS (
 SELECT 1 FROM ca_studio.e6d_owner_candidate c WHERE c.snapshot_id=:'snapshot_id'::uuid
 AND c.object_type=o.object_type AND c.object_id=o.object_id);
DELETE FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\';
DELETE FROM ca_identity.user_group WHERE group_code LIKE 'E6D3B\_%' ESCAPE '\';
DELETE FROM ca_studio.e6d_promotion_batch WHERE snapshot_id=:'snapshot_id'::uuid;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM ca_studio.object_owner) OR EXISTS(SELECT 1 FROM ca_studio.object_share) OR
 EXISTS(SELECT 1 FROM ca_studio.e6d_promotion_batch) THEN RAISE EXCEPTION 'STOP: rollback incomplete'; END IF;
 RAISE NOTICE 'PASS: E6D3B rollback completed; source candidates/snapshot retained';
END $$;
COMMIT;
