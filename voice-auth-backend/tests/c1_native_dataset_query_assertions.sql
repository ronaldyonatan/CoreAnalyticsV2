INSERT INTO ca_studio.dataset_query_definition(dataset_id,dialect,query_text)
VALUES ('00000000-0000-0000-0000-000000000052','postgresql','SELECT 1');
DO $test$
BEGIN
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.dataset_query_definition','SELECT');
    ASSERT NOT has_table_privilege('coreanalytics_app','ca_studio.dataset_query_definition','INSERT');
    ASSERT NOT (SELECT is_active FROM ca_studio.connection_metadata LIMIT 1);
END
$test$;
