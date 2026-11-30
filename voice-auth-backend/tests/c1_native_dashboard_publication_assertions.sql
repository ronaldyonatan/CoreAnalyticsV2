ALTER TABLE ca_identity.user_account ADD COLUMN username text, ADD COLUMN display_name text;
ALTER TABLE ca_identity.user_group ADD COLUMN group_code text, ADD COLUMN group_name text;
UPDATE ca_identity.user_account SET username='fixture-viewer', display_name='Fixture Viewer'
WHERE user_id='00000000-0000-0000-0000-000000000002';
UPDATE ca_identity.user_group SET group_code='FIXTURE', group_name='Fixture Group'
WHERE group_id='00000000-0000-0000-0000-000000000010';

CREATE FUNCTION public.test_dashboard_publication(actor uuid, oid uuid, payload jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $test$
DECLARE
    epoch bigint := extract(epoch FROM clock_timestamp())::bigint;
    nonce uuid := gen_random_uuid();
    body text := payload::text;
    message text := 'studio-dashboard-publication-v1|'||actor||'|DASHBOARD|'||
        coalesce(oid::text,'*')||'|'||epoch||'|'||nonce||'|'||body;
BEGIN
    RETURN ca_studio.c1_native_dashboard_publication(actor,oid,epoch,nonce,body,
        encode(public.hmac(convert_to(message,'UTF8'),convert_to(repeat('x',32),'UTF8'),'sha256'),'hex'));
END
$test$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE
    owner_id uuid := '00000000-0000-0000-0000-000000000001';
    outsider uuid := '00000000-0000-0000-0000-000000000002';
    dashboard uuid := '00000000-0000-0000-0000-0000000000b3';
    draft jsonb := '{"action":"CREATE","name":"First layout","document":{"version":2,"cards":[]}}';
    publish jsonb := '{"action":"PUBLISH","expected_version":1,"expected_published_version":null}';
    grant_user jsonb := jsonb_build_object('action','GRANT','principal_type','USER','principal_id',outsider);
    grant_group jsonb := '{"action":"GRANT","principal_type":"GROUP","principal_id":"00000000-0000-0000-0000-000000000010"}';
BEGIN
    ASSERT public.test_dashboard_draft(owner_id,dashboard,draft)->>'success'='true';
    ASSERT public.test_dashboard_publication(outsider,dashboard,publish)->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,grant_user)->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"DIRECTORY","principal_type":"USER","search":"fixture-viewer"}')#>>'{data,0,id}'=outsider::text;
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"DIRECTORY","principal_type":"GROUP","search":"fixture"}')#>>'{data,0,name}'='Fixture Group';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,publish)#>>'{data,published_version}'='1';
    ASSERT public.test_dashboard_publication(outsider,dashboard,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_dashboard_publication(outsider,dashboard,grant_user)->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,grant_user)->>'success'='true';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"SHARES"}')#>>'{data,0,name}'='Fixture Viewer';
    ASSERT public.test_dashboard_publication(outsider,dashboard,'{"action":"GET"}')#>>'{data,access_level}'='10';
    ASSERT public.test_dashboard_draft(outsider,dashboard,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,grant_user||'{"action":"REVOKE"}')->>'success'='true';
    ASSERT public.test_dashboard_publication(outsider,dashboard,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,grant_group)->>'success'='true';
    ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(public.test_dashboard_publication(outsider,NULL,'{"action":"LIST"}')->'data') AS item
        WHERE item->>'dashboard_id'=dashboard::text AND item->>'access_level'='10');
    ASSERT public.test_dashboard_draft(owner_id,dashboard,
        draft||'{"action":"UPDATE","expected_version":1,"name":"Second layout"}')->>'version'='2';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"GET"}')#>>'{data,name}'='First layout';
    ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(public.test_dashboard_publication(owner_id,NULL,'{"action":"LIST"}')->'data') AS item
        WHERE item->>'dashboard_id'=dashboard::text AND item->>'published_version'='1' AND item->>'name'='First layout');
    ASSERT public.test_dashboard_publication(owner_id,dashboard,publish)->>'code'='DASHBOARD_VERSION_CONFLICT';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,
        '{"action":"PUBLISH","expected_version":2,"expected_published_version":1}')#>>'{data,published_version}'='2';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"GET"}')#>>'{data,name}'='Second layout';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,
        '{"action":"UNPUBLISH","expected_version":2,"expected_published_version":1}')->>'code'='DASHBOARD_VERSION_CONFLICT';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,
        '{"action":"UNPUBLISH","expected_version":2,"expected_published_version":2}')->>'success'='true';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"STATUS"}')#>'{data,published_version}'='null'::jsonb;
    ASSERT public.test_dashboard_publication(outsider,dashboard,'{"action":"GET"}')->>'success'='false';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,
        '{"action":"PUBLISH","expected_version":2,"expected_published_version":null}')->>'success'='true';
    ASSERT public.test_dashboard_draft(owner_id,dashboard,'{"action":"ARCHIVE","expected_version":2}')->>'success'='true';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,'{"action":"GET"}')->>'success'='false';
    dashboard := '00000000-0000-0000-0000-0000000000b4';
    ASSERT public.test_dashboard_draft(owner_id,dashboard,draft||
        '{"document":{"version":2,"cards":[{"chart_id":"00000000-0000-0000-0000-0000000000b1"}]}}')->>'success'='true';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,publish)->>'success'='true';
    ASSERT public.test_dashboard_publication(owner_id,dashboard,grant_group)->>'success'='true';
    ASSERT public.test_dashboard_publication(outsider,dashboard,'{"action":"GET"}')->>'success'='false';
    ASSERT NOT has_table_privilege(current_user,'ca_studio.dashboard_publication','SELECT,INSERT,UPDATE,DELETE');
END
$test$;
RESET SESSION AUTHORIZATION;
