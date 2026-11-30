DO $test$
BEGIN
    ASSERT (SELECT count(*) FROM ca_studio.dataset_source_binding) = 2;
    ASSERT (SELECT source_schema FROM ca_studio.dataset_source_binding WHERE source_kind='RELATION') = 'public';
    ASSERT (SELECT source_name IS NULL FROM ca_studio.dataset_source_binding WHERE source_kind='QUERY');
    ASSERT (SELECT count(*) FROM ca_studio.dataset_source_binding
        WHERE dataset_id='00000000-0000-0000-0000-000000000042') = 0;
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.dataset_source_binding','SELECT');
    ASSERT NOT (SELECT is_active FROM ca_studio.connection_metadata LIMIT 1);
END
$test$;
