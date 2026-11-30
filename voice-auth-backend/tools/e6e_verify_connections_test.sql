\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$ BEGIN IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'Wrong DB'; END IF; END $$;
SELECT count(*) AS candidates,
 count(*) FILTER (WHERE credential_state='REKEY_REQUIRED') AS rekey_required,
 count(*) FILTER (WHERE source_is_active) AS originally_active,
 count(*) FILTER (WHERE o.object_id IS NULL) AS ownership_missing,
 count(*) FILTER (WHERE o.owner_user_id <> c.created_by) AS creator_owner_mismatch
FROM ca_studio.e6e_connection_candidate c
LEFT JOIN ca_studio.object_owner o ON o.object_type='CONNECTION' AND o.object_id=c.connection_id;
SELECT (SELECT count(*) FROM ca_studio.e6e_connection_candidate) AS connections,
       (SELECT count(*) FROM ca_studio.e6c_snapshot s
          CROSS JOIN LATERAL jsonb_array_elements(s.payload->'datasets') d
          JOIN ca_studio.e6e_connection_candidate c ON c.snapshot_id=s.snapshot_id
            AND c.connection_id=(d->>'connection_id')::uuid) AS linked_datasets;
ROLLBACK;
