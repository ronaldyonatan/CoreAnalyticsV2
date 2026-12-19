-- Mirror the eligibility checks in historical_validation_claim and setup_finish.
BEGIN READ ONLY;
SELECT jsonb_build_object(
    'state',coalesce(p.state,'setup_'||s.status,'unconfigured'),
    'keys',s.key_columns,'date_column',s.date_column,
    'checked_at',to_char(s.updated_at AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS'),
    'checks',jsonb_build_object(
        'baseline_available',j.run_id IS NOT NULL AND ca_studio.c1_pipeline_bound_inputs_current(j.run_id,j.lease_generation),
        'baseline_current',ca_studio.c1_native_stored_snapshot(c.object_id)->>'output_version_id'=s.baseline_output_id::text,
        'owner_access',ca_studio.historical_validation_user_visible(s.requested_by,c.object_id)
            AND EXISTS(SELECT 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=c.object_id AND owner_user_id=s.requested_by),
        'reviewer_access',ca_studio.historical_validation_user_visible(s.reviewer_user_id,c.object_id),
        'no_row_policy',NOT EXISTS(SELECT 1 FROM ca_studio.row_access_policy WHERE dataset_id=c.object_id AND enabled),
        'worker_recent',EXISTS(SELECT 1 FROM ca_studio.historical_validation_worker_health WHERE last_seen>now()-interval '2 minutes')
    ),
    'run_id',o.run_id,'node_id',o.output_node_id,'row_count',o.row_count,'schema',o.schema_json::jsonb
)
FROM ca_studio.object_catalog c
LEFT JOIN ca_studio.historical_validation_setup s ON s.dataset_id=c.object_id
LEFT JOIN ca_studio.historical_validation_policy p ON p.dataset_id=c.object_id
LEFT JOIN ca_studio.pipeline_output o ON o.output_version_id=s.baseline_output_id AND o.output_node_id='output'
LEFT JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='DATASET' AND j.object_id=c.object_id AND j.run_status='SUCCEEDED'
WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET' AND lower(c.object_name)='paramedicfee'
AND NOT EXISTS(SELECT 1 FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=c.object_id);
ROLLBACK;
