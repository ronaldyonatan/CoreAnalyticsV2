-- Requires -v snapshot_id=<UUID>. Repeat safe for the same snapshot.
\set ON_ERROR_STOP on
\if :{?snapshot_id}
\else
 \echo 'STOP: supply -v snapshot_id=<UUID>'
 \quit 3
\endif
BEGIN;
CREATE TEMP TABLE e6d_current_snapshot ON COMMIT DROP AS SELECT :'snapshot_id'::uuid AS snapshot_id;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'E6-D will run only in coreanalytics_c1_test';
 END IF;
 IF to_regclass('ca_studio.e6d_owner_candidate') IS NULL THEN
  RAISE EXCEPTION 'Apply migration 027 first';
 END IF;
END $$;
-- Lock this snapshot against concurrent edits/replacements during reconciliation.
SELECT snapshot_id AS source_snapshot FROM ca_studio.e6c_snapshot
 WHERE snapshot_id=:'snapshot_id'::uuid AND source_name='CoreAnalytics' FOR SHARE;
DO $$ DECLARE n integer; BEGIN
 SELECT count(*) INTO n FROM ca_studio.e6c_snapshot WHERE snapshot_id=(SELECT snapshot_id FROM e6d_current_snapshot);
 IF n<>1 THEN RAISE EXCEPTION 'Snapshot missing'; END IF;
END $$;
-- Reconcile only once per snapshot: avoid deleting or overwriting existing candidates.
DO $$ DECLARE n integer; BEGIN
 SELECT count(*) INTO n FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=(SELECT snapshot_id FROM e6d_current_snapshot);
 IF n<>0 THEN RAISE EXCEPTION 'Snapshot already reconciled; refusing replacement'; END IF;
END $$;
INSERT INTO ca_studio.e6d_owner_candidate(snapshot_id,object_type,object_id,owner_user_id,created_at,updated_at)
SELECT :'snapshot_id'::uuid, upper(x.object_type), x.object_id::uuid,x.owner_user_id::uuid,
 x.created_at_utc::timestamptz, x.updated_at_utc::timestamptz
FROM ca_studio.e6c_snapshot s,
 jsonb_to_recordset(s.payload->'ownership') AS x(object_type text,object_id text,owner_user_id text,created_at_utc text,updated_at_utc text)
WHERE s.snapshot_id=:'snapshot_id'::uuid;
INSERT INTO ca_studio.e6d_share_candidate(snapshot_id,access_id,object_type,object_id,principal_type,principal_id,access_role,granted_by_user_id,granted_at)
SELECT :'snapshot_id'::uuid,x.access_id::uuid,upper(x.object_type),x.object_id::uuid,
 upper(x.principal_type),x.principal_id::uuid,upper(x.access_role),x.granted_by_user_id::uuid,
 x.granted_at_utc::timestamptz
FROM ca_studio.e6c_snapshot s,
 jsonb_to_recordset(s.payload->'sharing') AS x(access_id text,object_type text,object_id text,principal_type text,principal_id text,access_role text,granted_by_user_id text,granted_at_utc text)
WHERE s.snapshot_id=:'snapshot_id'::uuid;
INSERT INTO ca_studio.e6d_admin_group_candidate(snapshot_id,group_id,configured_at)
SELECT :'snapshot_id'::uuid,x.group_id::uuid,x.configured_at_utc::timestamptz
FROM ca_studio.e6c_snapshot s,
 jsonb_to_recordset(s.payload->'admin_groups') AS x(group_id text,configured_at_utc text)
WHERE s.snapshot_id=:'snapshot_id'::uuid;
DO $$ DECLARE o int; sh int; g int; BEGIN
 SELECT count(*) INTO o FROM ca_studio.e6d_owner_candidate WHERE snapshot_id=(SELECT snapshot_id FROM e6d_current_snapshot);
 SELECT count(*) INTO sh FROM ca_studio.e6d_share_candidate WHERE snapshot_id=(SELECT snapshot_id FROM e6d_current_snapshot);
 SELECT count(*) INTO g FROM ca_studio.e6d_admin_group_candidate WHERE snapshot_id=(SELECT snapshot_id FROM e6d_current_snapshot);
 IF (o,sh,g) <> (42,3,1) THEN
  RAISE EXCEPTION 'E6-D count mismatch owner=% share=% group=%',o,sh,g;
 END IF;
 RAISE NOTICE 'PASS: typed candidate 42 ownership / 3 sharing / 1 admin group';
END $$;
COMMIT;
