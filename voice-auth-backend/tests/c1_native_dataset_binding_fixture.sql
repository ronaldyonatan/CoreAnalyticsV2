INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status)
VALUES ('CONNECTION','00000000-0000-0000-0000-000000000050','Source','SHADOW_CATALOG_ONLY'),
 ('DATASET','00000000-0000-0000-0000-000000000051','Table fixture','SHADOW_CATALOG_ONLY'),
 ('DATASET','00000000-0000-0000-0000-000000000052','Query fixture','SHADOW_CATALOG_ONLY');
INSERT INTO ca_studio.connection_metadata(connection_id,connector_type,server_host,server_port,database_name)
VALUES ('00000000-0000-0000-0000-000000000050','postgresql','localhost',5432,'isolated');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
SELECT object_type,object_id,1,jsonb_build_object(
    'source','BEAM','definition_state','CATALOG_SNAPSHOT_NOT_FULL_DEFINITION',
    'definition',jsonb_build_object('dataset_id',object_id,'connection_id','00000000-0000-0000-0000-000000000050',
        'access_mode','STORED','source_type','BASE TABLE','source_name','fixture',
        'source_schema',CASE WHEN object_name='Query fixture' THEN '__coreanalytics_query__' ELSE 'public' END))
FROM ca_studio.object_catalog WHERE object_name IN ('Table fixture','Query fixture');
