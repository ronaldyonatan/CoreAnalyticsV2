INSERT INTO ca_studio.object_catalog(object_type,object_id,object_name,object_status) VALUES
 ('PIPELINE','00000000-0000-0000-0000-000000000040','Imported','SHADOW_CATALOG_ONLY'),
 ('PIPELINE','00000000-0000-0000-0000-000000000041','Ambiguous','SHADOW_CATALOG_ONLY'),
 ('DATASET','00000000-0000-0000-0000-000000000042','Snapshot','SHADOW_CATALOG_ONLY');
INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
SELECT object_type,object_id,v,jsonb_build_object('source','BEAM','scope','ACTOR_VISIBLE_ONLY',
  'definition_state','CURRENT_DEFINITION_NOT_HISTORY','source_version',v,'definition','{}'::jsonb)
FROM ca_studio.object_catalog
CROSS JOIN (VALUES (2),(3)) AS versions(v)
WHERE object_type <> 'CHART' AND (v=2 OR object_name='Ambiguous');
