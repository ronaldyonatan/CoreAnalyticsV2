-- Test DB ONLY. Promote candidates and inactive fixture identities in ONE transaction.
-- Usage: psql ... -v snapshot_id=<uuid> < this_file
\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
\echo 'STOP: require -v snapshot_id=<uuid>'
\quit 3
\endif
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(130028, 3);
CREATE TEMP TABLE e6d3b_ctx ON COMMIT DROP AS SELECT :'snapshot_id'::uuid AS snapshot_id;
DO $$
DECLARE sid uuid; n int; u int; g int;
BEGIN
 SELECT snapshot_id INTO sid FROM e6d3b_ctx;
 IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: wrong database'; END IF;
 IF to_regclass('ca_studio.e6d_promotion_batch') IS NULL THEN RAISE EXCEPTION 'STOP: apply migration 028 first'; END IF;
 IF EXISTS(SELECT 1 FROM ca_studio.e6d_promotion_batch) THEN RAISE EXCEPTION 'STOP: another E6D3B batch already promoted'; END IF;
 IF EXISTS(SELECT 1 FROM ca_studio.object_owner) OR EXISTS(SELECT 1 FROM ca_studio.object_share) THEN RAISE EXCEPTION 'STOP: active tables not empty'; END IF;
 SELECT count(*) INTO n FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=sid;
 IF n<>42 THEN RAISE EXCEPTION 'STOP: ownership count %, expected 42',n; END IF;
 SELECT count(*) INTO n FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid;
 IF n<>3 THEN RAISE EXCEPTION 'STOP: share count %, expected 3',n; END IF;
 SELECT count(*) INTO n FROM ca_studio.e6d_admin_group_candidate WHERE snapshot_id=sid;
 IF n<>1 THEN RAISE EXCEPTION 'STOP: admin group count %, expected 1',n; END IF;
 -- Includes owners, actors who granted access, and individual recipients.
 SELECT count(*) INTO u FROM (
   SELECT owner_user_id AS id FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=sid
   UNION SELECT granted_by_user_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid
   UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid AND principal_type='USER'
 ) x;
 SELECT count(*) INTO g FROM (
   SELECT group_id AS id FROM ca_studio.e6d_admin_group_candidate WHERE snapshot_id=sid
   UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid AND principal_type='GROUP'
 ) x;
 IF u<>2 OR g<>1 THEN RAISE EXCEPTION 'STOP: identity ref counts users=% groups=%',u,g; END IF;
 IF EXISTS(SELECT 1 FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\') OR
    EXISTS(SELECT 1 FROM ca_identity.user_group WHERE group_code LIKE 'E6D3B\_%' ESCAPE '\') THEN
    RAISE EXCEPTION 'STOP: preexisting fixture name/code'; END IF;
 IF EXISTS(SELECT 1 FROM ca_identity.user_account WHERE user_id IN (
  SELECT owner_user_id FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=sid
  UNION SELECT granted_by_user_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid
  UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid AND principal_type='USER'
 )) THEN RAISE EXCEPTION 'STOP: fixture user ID already exists'; END IF;
 IF EXISTS(SELECT 1 FROM ca_identity.user_group WHERE group_id IN (
  SELECT group_id FROM ca_studio.e6d_admin_group_candidate WHERE snapshot_id=sid
  UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=sid AND principal_type='GROUP'
 )) THEN RAISE EXCEPTION 'STOP: fixture group ID already exists'; END IF;
END $$;
-- Create fixtures with no passwords/emails. All deliberately inactive.
WITH ids AS (
 SELECT owner_user_id AS id FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=:'snapshot_id'::uuid
 UNION SELECT granted_by_user_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=:'snapshot_id'::uuid
 UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=:'snapshot_id'::uuid AND principal_type='USER'
)
INSERT INTO ca_identity.user_account (user_id,username,display_name,password_hash,is_active)
SELECT id, 'e6d3b_'||replace(id::text,'-',''), 'E6D3B Inactive Fixture',NULL,FALSE FROM ids;
WITH ids AS (
 SELECT group_id AS id FROM ca_studio.e6d_admin_group_candidate WHERE snapshot_id=:'snapshot_id'::uuid
 UNION SELECT principal_id FROM ca_studio.e6d_share_candidate WHERE snapshot_id=:'snapshot_id'::uuid AND principal_type='GROUP'
)
INSERT INTO ca_identity.user_group(group_id,group_code,group_name,is_active)
SELECT id, 'E6D3B_'||replace(id::text,'-',''), 'E6D3B Inactive Fixture',FALSE FROM ids;
INSERT INTO ca_studio.object_owner (object_type,object_id,owner_user_id,created_at)
SELECT object_type,object_id,owner_user_id,COALESCE(created_at,now())
FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=:'snapshot_id'::uuid;
INSERT INTO ca_studio.object_share(object_type,object_id,principal_type,principal_id,access_role)
SELECT object_type,object_id,principal_type,principal_id,access_role
FROM ca_studio.e6d_share_candidate WHERE snapshot_id=:'snapshot_id'::uuid;
DO $$
DECLARE sid uuid; n int;
BEGIN
 SELECT snapshot_id INTO sid FROM e6d3b_ctx;
 IF (SELECT count(*) FROM ca_studio.object_owner)<>42 OR (SELECT count(*) FROM ca_studio.object_share)<>3 THEN
  RAISE EXCEPTION 'STOP: final count mismatch'; END IF;
 IF EXISTS (
  SELECT 1 FROM ca_studio.e6d_owner_candidate c
  LEFT JOIN ca_studio.object_owner o USING(object_type,object_id)
  WHERE c.snapshot_id=sid AND (o.owner_user_id IS DISTINCT FROM c.owner_user_id OR o.object_id IS NULL)
 ) OR EXISTS (
  SELECT 1 FROM ca_studio.e6d_share_candidate c
  LEFT JOIN ca_studio.object_share s USING(object_type,object_id,principal_type,principal_id)
  WHERE c.snapshot_id=sid AND (s.access_role IS DISTINCT FROM c.access_role OR s.object_id IS NULL)
 ) THEN RAISE EXCEPTION 'STOP: row-level mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM ca_identity.user_account WHERE username LIKE 'e6d3b\_%' ESCAPE '\' AND (is_active OR password_hash IS NOT NULL)) THEN
 RAISE EXCEPTION 'STOP: fixture not inactive'; END IF;
 INSERT INTO ca_studio.e6d_promotion_batch(snapshot_id,owner_count,share_count,fixture_user_count,fixture_group_count)
 VALUES (sid,42,3,2,1);
 RAISE NOTICE 'PASS: E6D3B test-only permanent promotion 42 owners/3 shares; fixtures inactive';
END $$;
COMMIT;
