-- Run after migration 029. Actual SQL checks as coreanalytics_app with transient actor/member.
-- Entire test rolls back, leaving inactive fixtures and no membership.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '15s';
DO $$
BEGIN
 IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'STOP: wrong DB'; END IF;
 IF (SELECT count(*) FROM ca_studio.object_admin_group)<>1 THEN
  RAISE EXCEPTION 'STOP: runtime admin mapping not installed'; END IF;
END $$;
SELECT gen_random_uuid()::text AS test_actor, group_id::text AS test_admin_group
FROM ca_studio.object_admin_group \gset
-- New account has no password/email, used only inside uncommitted transaction.
INSERT INTO ca_identity.user_account(user_id,username,display_name,password_hash,is_active)
SELECT :'test_actor'::uuid, 'e6d4c_' || replace(:'test_actor','-',''), 'E6D4C Temp Actor',NULL,TRUE;
-- The promoted fixture group was deliberately inactive. Check that it grants nothing.
INSERT INTO ca_identity.user_group_member(user_id,group_id)
SELECT :'test_actor'::uuid, :'test_admin_group'::uuid;
-- Under app role and unchanged inactive group: must be FALSE.
SET LOCAL ROLE coreanalytics_app;
SELECT EXISTS(
 SELECT 1 FROM ca_identity.user_group_member ug
 JOIN ca_identity.user_group g ON g.group_id=ug.group_id
 JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
 WHERE ug.user_id=:'test_actor'::uuid AND g.is_active
) AS admin_while_group_inactive \gset
RESET ROLE;
\if :admin_while_group_inactive
 \echo 'STOP: inactive group unexpectedly grants admin'
 \quit 3
\endif
-- Change only transiently: the admin group becomes active during transaction.
UPDATE ca_identity.user_group SET is_active=TRUE WHERE group_id=:'test_admin_group'::uuid;
SET LOCAL ROLE coreanalytics_app;
SELECT EXISTS(
 SELECT 1 FROM ca_identity.user_group_member ug
 JOIN ca_identity.user_group g ON g.group_id=ug.group_id
 JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id
 WHERE ug.user_id=:'test_actor'::uuid AND g.is_active
) AS admin_while_group_active \gset
RESET ROLE;
\if :admin_while_group_active
 \echo 'PASS: configured active admin group grants admin through SQL as coreanalytics_app'
\else
 \echo 'STOP: configured active admin group did not grant admin'
 \quit 3
\endif
ROLLBACK;
SELECT COUNT(*) AS permanent_e6d4c_test_users FROM ca_identity.user_account
 WHERE username LIKE 'e6d4c\_%' ESCAPE '\';
SELECT COUNT(*) AS active_admin_groups_after_rollback FROM ca_identity.user_group g
 JOIN ca_studio.object_admin_group ag ON ag.group_id=g.group_id WHERE g.is_active;
