CREATE EXTENSION pgcrypto;
CREATE ROLE coreanalytics_app LOGIN PASSWORD 'fixture-password';
CREATE ROLE coreanalytics_pipeline_worker LOGIN PASSWORD 'fixture-password';
CREATE SCHEMA ca_studio;
CREATE SCHEMA ca_identity;
CREATE SCHEMA ca_studio_preview;
GRANT USAGE ON SCHEMA ca_studio TO coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TABLE ca_identity.user_account(user_id uuid PRIMARY KEY,is_active boolean NOT NULL,is_locked boolean NOT NULL);
CREATE TABLE ca_identity.user_group(group_id uuid PRIMARY KEY,is_active boolean NOT NULL);
CREATE TABLE ca_identity.user_group_member(user_id uuid,group_id uuid);
CREATE TABLE ca_identity.menu(menu_id uuid PRIMARY KEY,menu_code text,is_active boolean);
CREATE TABLE ca_identity.group_menu_access(group_id uuid,menu_id uuid,can_view boolean);
CREATE TABLE ca_studio.object_catalog(object_type text,object_id uuid,object_status text,current_version integer,PRIMARY KEY(object_type,object_id));
CREATE TABLE ca_studio.object_owner(object_type text,object_id uuid,owner_user_id uuid);
CREATE TABLE ca_studio.object_admin_group(group_id uuid);
CREATE TABLE ca_studio.object_share(object_type text,object_id uuid,access_role text,principal_type text,principal_id uuid);
CREATE TABLE ca_studio.object_document(object_type text,object_id uuid,version integer,document jsonb);
CREATE TABLE ca_studio.row_access_policy(dataset_id uuid,enabled boolean);
CREATE TABLE ca_studio.access_request_nonce(nonce uuid PRIMARY KEY,expires_at timestamptz);
CREATE TABLE ca_studio.beam_stored_snapshot_source(dataset_id uuid,catalog_version integer,snapshot jsonb);
CREATE TABLE ca_studio.job_run(run_id uuid PRIMARY KEY,object_type text,object_id uuid,requested_by uuid,run_status text,pipeline_version integer,lease_generation bigint,finished_at timestamptz);
CREATE TABLE ca_studio.pipeline_source_snapshot(run_id uuid,dataset_id uuid,lease_generation bigint,protected boolean,authorization_token text);
CREATE TABLE ca_studio.pipeline_output(output_version_id uuid PRIMARY KEY,run_id uuid REFERENCES ca_studio.job_run,output_node_id text,output_name text,storage_path text,row_count bigint,schema_json jsonb);
CREATE TABLE ca_studio.pipeline_output_source_snapshot(run_id uuid,output_version_id uuid REFERENCES ca_studio.pipeline_output,lease_generation bigint,authorization_token text,PRIMARY KEY(run_id,output_version_id));
CREATE TABLE ca_studio_preview.signing_secret(singleton integer PRIMARY KEY,secret bytea);
INSERT INTO ca_studio_preview.signing_secret VALUES(1,decode(repeat('12',32),'hex'));
CREATE FUNCTION ca_studio.c1_pipeline_bound_inputs_current(uuid,bigint) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT CASE WHEN EXISTS (SELECT 1 FROM ca_studio.object_owner WHERE object_type=$2 AND object_id=$3 AND owner_user_id=$1)
   THEN jsonb_build_object('success',true,'data',jsonb_build_array(jsonb_build_object('effective_role','OWNER')))
   ELSE jsonb_build_object('success',false) END
$$;
