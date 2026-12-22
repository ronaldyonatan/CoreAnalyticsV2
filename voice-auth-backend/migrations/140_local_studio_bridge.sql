-- Local only. Slot identifiers are never recycled, even if an organization is retired.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_saas.studio_instance (
    slot uuid PRIMARY KEY,
    tenant uuid UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);
-- Existing instances were inserted only after a successful build.
ALTER TABLE ca_saas.studio_instance
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'ready'
    CHECK (state IN ('queued','building','retry','ready')),
  ADD COLUMN IF NOT EXISTS deployment text NOT NULL DEFAULT 'dedicated'
    CHECK (deployment IN ('dedicated','shared')),
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt timestamptz NOT NULL DEFAULT now();
REVOKE ALL ON ca_saas.studio_instance FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
GRANT SELECT ON ca_saas.studio_instance TO ca_local_provisioner;
CREATE OR REPLACE FUNCTION ca_saas.assign_local_studio() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Reserve in the signup transaction. No Docker work until it commits.
  UPDATE ca_saas.studio_instance SET tenant=NEW.id,state='queued',next_attempt=now() WHERE slot=(
    SELECT slot FROM ca_saas.studio_instance WHERE tenant IS NULL AND state='ready' AND deployment='shared'
    ORDER BY created_at,slot LIMIT 1 FOR UPDATE SKIP LOCKED
  );
  IF NOT FOUND THEN
    INSERT INTO ca_saas.studio_instance(slot,tenant,state,deployment) VALUES(gen_random_uuid(),NEW.id,'queued','shared');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.assign_local_studio() FROM PUBLIC;
CREATE OR REPLACE TRIGGER local_studio_assignment AFTER INSERT ON ca_saas.organization
FOR EACH ROW EXECUTE FUNCTION ca_saas.assign_local_studio();
CREATE OR REPLACE FUNCTION ca_saas.local_studio_context(token bytea,slug_guard text,actor uuid,details boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE tenant_id uuid; instance uuid; ns text; modules text[]; members jsonb; groups_json jsonb; phase text; mode text;
BEGIN
 SELECT o.id,i.slot,r.schema_name,o.modules,i.state,i.deployment INTO tenant_id,instance,ns,modules,phase,mode
 FROM ca_saas.login_session s JOIN ca_saas.membership m ON m.account_id=s.account_id AND m.org_id=s.org_id AND m.enabled
 JOIN ca_saas.organization o ON o.id=m.org_id AND o.slug=slug_guard
 JOIN ca_saas.studio_instance i ON i.tenant=o.id
 JOIN ca_saas.tenant_registry r ON r.org_id=o.id AND r.storage_mode='shared_schema'
 WHERE s.digest=token AND s.expires_at>now() AND s.account_id=actor;
 IF ns IS NULL OR NOT ca_saas.local_schema_ready(tenant_id) THEN RETURN NULL; END IF;
 IF NOT details THEN RETURN jsonb_build_object('enabled',phase='ready','state',phase); END IF;
 IF phase<>'ready' THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.full_name,'manager',m.role IN ('Owner','Admin')) ORDER BY a.id)
 INTO members FROM ca_saas.membership m JOIN ca_saas.account a ON a.id=m.account_id WHERE m.org_id=tenant_id AND m.enabled;
 EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'routes',g.routes,'members',ARRAY(
      SELECT m.account_id FROM %I.group_member m WHERE m.group_id=g.id ORDER BY m.account_id)) ORDER BY g.id)
    FROM %I.access_group g$q$,ns,ns) INTO groups_json;
 RETURN jsonb_build_object('deployment',mode,'slot',instance,'tenant',tenant_id,'actor',actor,'modules',modules,
   'members',members,'groups',coalesce(groups_json,'[]'::jsonb));
END $$;
ALTER FUNCTION ca_saas.local_studio_context(bytea,text,uuid,boolean) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_studio_context(bytea,text,uuid,boolean) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_studio_context(bytea,text,uuid,boolean) TO coreanalytics_app;
COMMIT;
