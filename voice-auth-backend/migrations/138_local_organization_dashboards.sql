-- Docker Desktop only. A publish copies the layout, keeping live chart references.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='5s';
LOCK TABLE ca_saas.organization,ca_saas.tenant_registry IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION ca_saas.install_local_dashboards(tenant uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ns text; ver int;
BEGIN
 SELECT schema_name,schema_version INTO ns,ver FROM ca_saas.tenant_registry
 WHERE org_id=tenant AND storage_mode='shared_schema' AND database_name=current_database();
 IF ns IS NULL OR ver<4 OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE EXCEPTION 'Invalid tenant'; END IF;
 IF ver>=5 THEN
   IF to_regclass(format('%I.dashboard',ns)) IS NULL OR to_regclass(format('%I.dashboard_chart',ns)) IS NULL
     THEN RAISE EXCEPTION 'Missing dashboard catalog'; END IF;
   RETURN;
 END IF;
 EXECUTE format($ddl$
   CREATE TABLE %1$I.dashboard(
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     creator uuid NOT NULL, name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
     document jsonb NOT NULL, revision int NOT NULL DEFAULT 1,
     updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
     published_name text, published_doc jsonb, published_revision int, published_at timestamptz,
     archived boolean NOT NULL DEFAULT false
   );
   CREATE UNIQUE INDEX dashboard_name ON %1$I.dashboard(lower(btrim(name))) WHERE NOT archived;
   CREATE UNIQUE INDEX dashboard_published_name ON %1$I.dashboard(lower(btrim(published_name))) WHERE NOT archived;
   CREATE TABLE %1$I.dashboard_chart(
     dashboard uuid REFERENCES %1$I.dashboard ON DELETE CASCADE, published boolean NOT NULL,
     chart uuid REFERENCES %1$I.studio_plan ON DELETE RESTRICT, PRIMARY KEY(dashboard,published,chart)
   );
   CREATE INDEX dashboard_by_chart ON %1$I.dashboard_chart(chart);
 $ddl$,ns);
 EXECUTE format('UPDATE %I.tenant_info SET schema_version=5 WHERE org_id=$1',ns) USING tenant;
 UPDATE ca_saas.tenant_registry SET schema_version=5 WHERE org_id=tenant;
END $$;
CREATE OR REPLACE FUNCTION ca_saas.on_local_dashboard_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.storage_mode='shared_schema' THEN PERFORM ca_saas.install_local_dashboards(NEW.org_id); END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION ca_saas.install_local_dashboards(uuid) OWNER TO ca_local_provisioner;
ALTER FUNCTION ca_saas.on_local_dashboard_insert() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.install_local_dashboards(uuid),ca_saas.on_local_dashboard_insert()
 FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE TRIGGER install_local_views AFTER INSERT ON ca_saas.tenant_registry
 FOR EACH ROW EXECUTE FUNCTION ca_saas.on_local_dashboard_insert();
SELECT ca_saas.install_local_dashboards(org_id) FROM ca_saas.tenant_registry WHERE storage_mode='shared_schema';

CREATE OR REPLACE FUNCTION ca_saas.local_dashboard(token bytea,guard text,op text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 tenant uuid; ns text; who uuid; manager boolean; modules text[]; routes text[]; grants jsonb;
 designer boolean; library boolean; live boolean:=op IN ('library','view','view-data');
 obj uuid:=(args->>'id')::uuid; chart_id uuid:=(args->>'chart')::uuid;
 expected int:=(args->>'revision')::int; published int:=(args->>'published')::int;
 d record; doc jsonb; result jsonb; charts jsonb; desired uuid[]; found_ids uuid[];
BEGIN
 SELECT s.org_id,r.schema_name,s.account_id,m.role IN ('Admin','Owner'),o.modules
 INTO tenant,ns,who,manager,modules
 FROM ca_saas.login_session s JOIN ca_saas.membership m ON m.org_id=s.org_id AND m.account_id=s.account_id AND m.enabled
 JOIN ca_saas.organization o ON o.id=m.org_id AND o.slug=guard
 JOIN ca_saas.tenant_registry r ON r.org_id=m.org_id AND r.storage_mode='shared_schema' AND r.schema_version>=5
 WHERE s.digest=token AND s.expires_at>now();
 IF ns IS NULL OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE insufficient_privilege; END IF;
 IF NOT manager THEN grants:=ca_saas.local_group_access(token,guard)->'grants'; END IF;
 designer:='Data Studio'=ANY(modules) AND (manager OR grants ? 'Dashboard Designer');
 library:='Dashboards'=ANY(modules) AND (manager OR grants ? 'Dashboard Library');
 IF (CASE WHEN live THEN library ELSE designer END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 routes:=ca_saas.studio_routes(tenant,who);
 IF op IN ('list','library') THEN
   EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('id',id,'name',title,'revision',rev,'published',published_revision,
       'updated',modified,'pages',jsonb_array_length(layout->'pages'),'cards',jsonb_array_length(layout->'cards'),'blocks',jsonb_array_length(layout->'blocks'))
       ORDER BY modified DESC)
    FROM (SELECT id,published_revision,
       CASE WHEN $1 THEN published_name ELSE name END title,
       CASE WHEN $1 THEN published_revision ELSE revision END rev,
       CASE WHEN $1 THEN published_at ELSE updated_at END modified,
       CASE WHEN $1 THEN published_doc ELSE document END layout
       FROM %I.dashboard WHERE NOT archived AND
       CASE WHEN $1 THEN published_doc IS NOT NULL ELSE creator=$2 OR $3 END) x
   $q$,ns) INTO result USING live,who,manager;
   RETURN jsonb_build_object('items',coalesce(result,'[]'),'canPublish','Dashboards'=ANY(modules));
 END IF;
 IF op NOT IN ('new','edit-data') AND NOT (op='save' AND obj IS NULL) THEN
   EXECUTE format('SELECT * FROM %I.dashboard WHERE id=$1 AND NOT archived FOR UPDATE',ns) INTO d USING obj;
   IF d.id IS NULL OR (live AND d.published_doc IS NULL) OR (NOT live AND d.creator<>who AND NOT manager)
     THEN RAISE insufficient_privilege; END IF;
   doc:=CASE WHEN live THEN d.published_doc ELSE d.document END;
   IF op='view-data' AND d.published_revision IS DISTINCT FROM expected THEN RETURN NULL; END IF;
   IF op IN ('publish','unpublish','save','archive') AND
      (d.revision IS DISTINCT FROM expected OR d.published_revision IS DISTINCT FROM published) THEN RETURN NULL; END IF;
 END IF;
 IF op IN ('new','open','view','view-data','edit-data') THEN
   -- Library users only get referenced published charts. No credentials or raw rows.
   EXECUTE format($q$
     SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'config',p.config,
       'asset',a.id,'source',a.name,'revision',s.revision,'fields',s.fields,'snapshot',s.id) ORDER BY p.name)
     FROM %1$I.studio_plan p JOIN %1$I.studio_asset a ON a.id=p.asset
     JOIN LATERAL (SELECT * FROM %1$I.studio_snapshot WHERE asset=a.id ORDER BY revision DESC LIMIT 1) s ON true
     WHERE p.kind='chart' AND ($4 IS NULL OR p.id=$4) AND
       CASE WHEN $1 THEN EXISTS(SELECT FROM %1$I.dashboard_chart x WHERE x.dashboard=$2 AND x.published AND x.chart=p.id)
       ELSE p.required <@ $3 END
   $q$,ns) INTO charts USING live,obj,routes,chart_id;
   IF op IN ('edit-data','view-data') AND (chart_id IS NULL OR charts IS NULL) THEN RAISE insufficient_privilege; END IF;
   IF op='open' AND EXISTS (SELECT FROM jsonb_array_elements(doc->'cards') c WHERE NOT EXISTS
       (SELECT FROM jsonb_array_elements(charts) ch WHERE ch->>'id'=c->>'chart_id')) THEN RAISE insufficient_privilege; END IF;
   result:=jsonb_build_object('charts',coalesce(charts,'[]'),'document',doc);
   IF op IN ('view','open') THEN
     result:=result||jsonb_build_object('name',CASE WHEN live THEN d.published_name ELSE d.name END,
       'revision',CASE WHEN live THEN d.published_revision ELSE d.revision END,'published',d.published_revision);
   END IF;
   RETURN result;
 END IF;
 IF op IN ('save','publish') THEN
   IF op='save' THEN doc:=args->'document'; END IF;
   SELECT array_agg(DISTINCT (c->>'chart_id')::uuid ORDER BY (c->>'chart_id')::uuid) INTO desired
     FROM jsonb_array_elements(doc->'cards') c;
   EXECUTE format($q$SELECT array_agg(id ORDER BY id) FROM (
      SELECT id FROM %I.studio_plan WHERE id=ANY($1) AND kind='chart' AND required <@ $2 FOR KEY SHARE
     ) visible$q$,ns) INTO found_ids USING desired,routes;
   IF found_ids IS DISTINCT FROM desired THEN RAISE insufficient_privilege; END IF;
   IF op='save' THEN
     IF obj IS NULL THEN
       EXECUTE format('INSERT INTO %I.dashboard(creator,name,document) VALUES($1,$2,$3) RETURNING id',ns)
        INTO obj USING who,args->>'name',doc;
     ELSE
       EXECUTE format('UPDATE %I.dashboard SET name=$1,document=$2,revision=revision+1,updated_at=clock_timestamp() WHERE id=$3',ns)
        USING args->>'name',doc,obj;
     END IF;
   ELSE
     IF NOT 'Dashboards'=ANY(modules) OR (desired IS NULL AND jsonb_array_length(doc->'blocks')=0)
       THEN RAISE insufficient_privilege; END IF;
     EXECUTE format('UPDATE %I.dashboard SET published_name=name,published_doc=document,published_revision=revision,
       published_at=clock_timestamp() WHERE id=$1',ns) USING obj;
   END IF;
   EXECUTE format('DELETE FROM %I.dashboard_chart WHERE dashboard=$1 AND published=$2',ns) USING obj,op='publish';
   EXECUTE format('INSERT INTO %I.dashboard_chart SELECT $1,$2,unnest($3)',ns) USING obj,op='publish',desired;
 ELSIF op IN ('unpublish','archive') THEN
   EXECUTE format('UPDATE %I.dashboard SET published_name=NULL,published_doc=NULL,published_revision=NULL,
     published_at=NULL,archived=$2 WHERE id=$1',ns) USING obj,op='archive';
   EXECUTE format('DELETE FROM %I.dashboard_chart WHERE dashboard=$1 AND (published OR $2)',ns) USING obj,op='archive';
 ELSE RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('id',obj);
END $$;
ALTER FUNCTION ca_saas.local_dashboard(bytea,text,text,jsonb) OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.local_dashboard(bytea,text,text,jsonb) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_dashboard(bytea,text,text,jsonb) TO coreanalytics_app;
COMMIT;
