-- Read-only report. Use -v snapshot_id=<UUID>. No secrets or individual UUIDs displayed.
\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
 \echo 'STOP: supply -v snapshot_id=<UUID>'
 \quit 3
\endif
BEGIN READ ONLY;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-D report only supports test DB';
 END IF;
END $$;
WITH sid AS (SELECT :'snapshot_id'::uuid AS id),
 owner_refs AS (
  SELECT DISTINCT owner_user_id FROM ca_studio.e6d_owner_candidate o,sid WHERE o.snapshot_id=sid.id
 ),
 shares AS (
  SELECT * FROM ca_studio.e6d_share_candidate s,sid WHERE s.snapshot_id=sid.id
 ),
 admin_groups AS (
  SELECT a.group_id FROM ca_studio.e6d_admin_group_candidate a,sid WHERE a.snapshot_id=sid.id
 ),
 user_refs AS (
  SELECT owner_user_id AS user_id FROM owner_refs
  UNION SELECT principal_id FROM shares WHERE principal_type='USER'
  UNION SELECT granted_by_user_id FROM shares
 ),
 group_refs AS (
  SELECT principal_id AS group_id FROM shares WHERE principal_type='GROUP'
  UNION SELECT group_id FROM admin_groups
 )
SELECT
 (SELECT count(*) FROM ca_studio.e6d_owner_candidate o,sid WHERE o.snapshot_id=sid.id) AS owners,
 (SELECT count(*) FROM shares) AS shares,
 (SELECT count(*) FROM admin_groups) AS admin_groups,
 (SELECT count(*) FROM user_refs) AS distinct_referenced_users,
 (SELECT count(*) FROM user_refs u LEFT JOIN ca_identity.user_account a ON a.user_id=u.user_id WHERE a.user_id IS NULL) AS missing_users,
 (SELECT count(*) FROM group_refs) AS distinct_referenced_groups,
 (SELECT count(*) FROM group_refs g LEFT JOIN ca_identity.user_group a ON a.group_id=g.group_id WHERE a.group_id IS NULL) AS missing_groups,
 (SELECT count(*) FROM ca_studio.object_owner) AS active_owners,
 (SELECT count(*) FROM ca_studio.object_share) AS active_shares;
\echo 'NOTE: Missing identities must be reconciled before promoting into active ownership tables.'
ROLLBACK;
