\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$ BEGIN
 IF current_database() <> 'coreanalytics_c1_test' THEN
  RAISE EXCEPTION 'Wrong database %', current_database();
 END IF;
END $$;
SELECT snapshot_id, collected_at_utc, loaded_at_utc,
 jsonb_array_length(payload->'ownership') AS ownership,
 jsonb_array_length(payload->'sharing') AS sharing,
 jsonb_array_length(payload->'admin_groups') AS admin_groups,
 jsonb_array_length(payload->'connections') AS connections,
 jsonb_array_length(payload->'datasets') AS datasets
FROM ca_studio.e6c_snapshot
ORDER BY loaded_at_utc DESC;
SELECT COUNT(*) AS live_pg_object_owner_rows FROM ca_studio.object_owner;
SELECT COUNT(*) AS live_pg_object_share_rows FROM ca_studio.object_share;
ROLLBACK;
