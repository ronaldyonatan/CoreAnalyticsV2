DO $test$
BEGIN
    ASSERT (SELECT current_version FROM ca_studio.object_catalog WHERE object_name='Imported') = 2;
    ASSERT (SELECT current_version FROM ca_studio.object_catalog WHERE object_name='Ambiguous') = 1;
    ASSERT (SELECT current_version FROM ca_studio.object_catalog WHERE object_name='Snapshot') = 1;
    ASSERT (SELECT count(*) FROM ca_studio.change_audit WHERE action='RECONCILE_IMPORT_VERSION') = 1;
    ASSERT (SELECT count(*) FROM ca_studio.object_document) = 4;
END
$test$;
