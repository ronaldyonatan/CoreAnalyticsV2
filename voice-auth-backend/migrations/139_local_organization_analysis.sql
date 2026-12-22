-- Docker Desktop only. Personal analysis layouts and explicit read grants within a tenant.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='5s';
LOCK TABLE ca_saas.organization,ca_saas.tenant_registry IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION ca_saas.install_local_analyses(tenant uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ns text; ver int;
BEGIN
 SELECT schema_name,schema_version INTO ns,ver FROM ca_saas.tenant_registry
 WHERE org_id=tenant AND storage_mode='shared_schema' AND database_name=current_database();
 IF ns IS NULL OR ver<5 OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE EXCEPTION 'Invalid tenant'; END IF;
 IF ver>=6 THEN
   IF to_regclass(format('%I.analysis_view',ns)) IS NULL
     THEN RAISE EXCEPTION 'Missing analysis catalog'; END IF;
   RETURN;
 END IF;
 EXECUTE format($ddl$
   CREATE TABLE %1$I.analysis_view(
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     asset uuid NOT NULL REFERENCES %1$I.studio_asset ON DELETE CASCADE,
     creator uuid NOT NULL, title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 120),
     settings jsonb NOT NULL CHECK(jsonb_typeof(settings)='object' AND octet_length(settings::text)<=131072),
     revision int NOT NULL DEFAULT 1, updated timestamptz NOT NULL DEFAULT clock_timestamp(),
     recipients uuid[] NOT NULL DEFAULT '{}'
   );
   CREATE INDEX analysis_by_asset ON %1$I.analysis_view(asset,creator);
 $ddl$,ns);
 EXECUTE format('UPDATE %I.tenant_info SET schema_version=6 WHERE org_id=$1',ns) USING tenant;
 UPDATE ca_saas.tenant_registry SET schema_version=6 WHERE org_id=tenant;
END $$;
CREATE OR REPLACE FUNCTION ca_saas.on_local_analysis_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.storage_mode='shared_schema' THEN PERFORM ca_saas.install_local_analyses(NEW.org_id); END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION ca_saas.install_local_analyses(uuid) OWNER TO ca_local_provisioner;
ALTER FUNCTION ca_saas.on_local_analysis_insert() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.install_local_analyses(uuid),ca_saas.on_local_analysis_insert()
 FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE TRIGGER install_local_views_analysis AFTER INSERT ON ca_saas.tenant_registry
 FOR EACH ROW EXECUTE FUNCTION ca_saas.on_local_analysis_insert();
SELECT ca_saas.install_local_analyses(org_id) FROM ca_saas.tenant_registry WHERE storage_mode='shared_schema';

GRANT SELECT(id,full_name) ON ca_saas.account TO ca_local_provisioner;
CREATE OR REPLACE FUNCTION ca_saas.local_analysis(token bytea,guard text,asset_id uuid,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 tenant uuid; ns text; who uuid; route text; result jsonb; entry record;
 op text:=args->>'action'; target uuid:=(args->>'id')::uuid;
 recipient uuid:=(args->>'user')::uuid; term text:=lower(btrim(coalesce(args->>'search','')));
BEGIN
 SELECT s.org_id,r.schema_name,s.account_id INTO tenant,ns,who
 FROM ca_saas.login_session s JOIN ca_saas.membership m ON m.org_id=s.org_id AND m.account_id=s.account_id AND m.enabled
 JOIN ca_saas.organization o ON o.id=m.org_id AND o.slug=guard
 JOIN ca_saas.tenant_registry r ON r.org_id=m.org_id AND r.storage_mode='shared_schema' AND r.schema_version>=6
 WHERE s.digest=token AND s.expires_at>now();
 IF ns IS NULL OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE insufficient_privilege; END IF;
 EXECUTE format($q$SELECT CASE kind WHEN 'dataset' THEN 'Datasets' WHEN 'pipeline' THEN 'ETL & Pipelines' END
   FROM %I.studio_asset WHERE id=$1$q$,ns) INTO route USING asset_id;
 IF (route=ANY(ca_saas.studio_routes(tenant,who))) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF op='list' THEN
   EXECUTE format($q$
     SELECT jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'mine',v.creator=$1,
       'owner',a.full_name,'revision',v.revision,'mode',v.settings->>'mode','updated',v.updated) ORDER BY v.updated DESC)
     FROM %I.analysis_view v JOIN ca_saas.account a ON a.id=v.creator
     WHERE v.asset=$2 AND (v.creator=$1 OR $1=ANY(v.recipients))$q$,ns) INTO result USING who,asset_id;
   RETURN coalesce(result,'[]'::jsonb);
 END IF;
 IF op='save' AND target IS NULL THEN
   EXECUTE format($q$
     INSERT INTO %I.analysis_view(asset,creator,title,settings) VALUES($1,$2,$3,$4)
     RETURNING jsonb_build_object('id',id,'revision',revision)$q$,ns)
     INTO result USING asset_id,who,args->>'title',args->'view';
   RETURN result;
 END IF;
 EXECUTE format('SELECT * FROM %I.analysis_view WHERE id=$1 AND asset=$2 FOR UPDATE',ns)
   INTO entry USING target,asset_id;
 IF entry.id IS NULL OR (entry.creator=who OR (op='open' AND who=ANY(entry.recipients))) IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 IF entry.revision IS DISTINCT FROM (args->>'revision')::int THEN RETURN NULL; END IF;
 IF op='open' THEN RETURN entry.settings;
 ELSIF op='save' THEN
   EXECUTE format($q$
     UPDATE %I.analysis_view SET title=$2,settings=$3,revision=revision+1,updated=clock_timestamp()
     WHERE id=$1 RETURNING jsonb_build_object('id',id,'revision',revision)$q$,ns)
     INTO result USING target,args->>'title',args->'view';
   RETURN result;
 ELSIF op='delete' THEN
   EXECUTE format('DELETE FROM %I.analysis_view WHERE id=$1',ns) USING target;
   RETURN '{}'::jsonb;
 ELSIF op IN ('grant','revoke') THEN
   IF recipient IS NULL OR recipient=who THEN RAISE insufficient_privilege; END IF;
   entry.recipients:=array_remove(entry.recipients,recipient);
   IF op='grant' THEN
     IF (route=ANY(ca_saas.studio_routes(tenant,recipient))) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
     entry.recipients:=array_append(entry.recipients,recipient);
   END IF;
   EXECUTE format('UPDATE %I.analysis_view SET recipients=$2 WHERE id=$1',ns) USING target,entry.recipients;
 ELSIF op IS DISTINCT FROM 'people' THEN RAISE insufficient_privilege;
 END IF;
 SELECT jsonb_agg(p ORDER BY p.shared DESC,p.name) INTO result FROM (
   SELECT a.id,a.full_name AS name,a.id=ANY(entry.recipients) AS shared
   FROM ca_saas.membership m JOIN ca_saas.account a ON a.id=m.account_id
   WHERE m.org_id=tenant AND a.id<>who AND
     (a.id=ANY(entry.recipients) OR (length(term)>=2 AND strpos(lower(a.full_name),term)>0
       AND route=ANY(ca_saas.studio_routes(tenant,a.id))))
   ORDER BY shared DESC,name LIMIT 100
 ) p;
 RETURN coalesce(result,'[]'::jsonb);
END $$;
ALTER FUNCTION ca_saas.local_analysis(bytea,text,uuid,jsonb) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_analysis(bytea,text,uuid,jsonb) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_analysis(bytea,text,uuid,jsonb) TO coreanalytics_app;
COMMIT;
