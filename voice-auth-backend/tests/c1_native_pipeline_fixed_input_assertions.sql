SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
 actor uuid := '00000000-0000-0000-0000-000000000001';
 oid uuid := '00000000-0000-0000-0000-000000000080';
 body jsonb := '{"action":"UPDATE","expected_version":2,"name":"Fixed fixture",
   "document":{"nodes":[],"edges":[],"graph":{"sources":[{"kind":"fixed"}],"nodes":[],"outputs":[]}}}';
BEGIN
 ASSERT public.test_pipeline_draft(actor,oid,body)->>'version'='3';
 ASSERT public.test_pipeline_draft(actor,oid,body || '{"expected_version":3,"document":{"nodes":[],"edges":[],"graph":{"sources":[{"kind":"dataset"}],"outputs":[]}}}')
   ->>'code'='PIPELINE_NATIVE_SOURCE_UNAVAILABLE';
 ASSERT public.test_pipeline_draft(actor,oid,body || '{"expected_version":3,"document":{"nodes":[],"edges":[],"graph":{"sources":[{"kind":"fixed"}],"outputs":[{"destination":{}}]}}}')
   ->>'code'='PIPELINE_NATIVE_SOURCE_UNAVAILABLE';
END
$test$;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
 ASSERT (SELECT document->>'definition_state' FROM ca_studio.object_document
         WHERE object_type='PIPELINE' AND object_id='00000000-0000-0000-0000-000000000080' AND version=3)='NATIVE_EXECUTABLE';
END
$test$;
