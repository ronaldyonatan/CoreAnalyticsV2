-- Only the Docker Desktop onboarding stack runs this migration.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='5s';
LOCK TABLE ca_saas.organization, ca_saas.tenant_registry IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION ca_saas.install_local_tools(tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ns text; ver int;
BEGIN
 SELECT schema_name,schema_version INTO ns,ver FROM ca_saas.tenant_registry
 WHERE org_id=tenant AND storage_mode='shared_schema' AND database_name=current_database();
 IF ns IS NULL OR ver<3 OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE EXCEPTION 'Invalid schema'; END IF;
 IF ver>=4 THEN
   IF to_regclass(format('%I.studio_plan',ns)) IS NULL OR to_regclass(format('%I.studio_run',ns)) IS NULL
     THEN RAISE EXCEPTION 'Missing tools'; END IF;
   RETURN;
 END IF;
 EXECUTE format($ddl$
   CREATE TABLE %1$I.studio_plan(
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
     kind text NOT NULL CHECK(kind IN ('chart','check','schedule')),
     asset uuid NOT NULL REFERENCES %1$I.studio_asset, config jsonb NOT NULL,
     required text[] NOT NULL, creator uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
     due timestamptz, enabled boolean NOT NULL DEFAULT true,
     CHECK ((kind='schedule')=(due IS NOT NULL))
   );
   CREATE UNIQUE INDEX studio_plan_name ON %1$I.studio_plan(kind,lower(name));
   CREATE INDEX studio_due ON %1$I.studio_plan(due) WHERE enabled;
   CREATE TABLE %1$I.studio_run(
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(), asset uuid NOT NULL REFERENCES %1$I.studio_asset,
     plan uuid REFERENCES %1$I.studio_plan, actor uuid NOT NULL, required text[] NOT NULL,
     created_at timestamptz NOT NULL DEFAULT clock_timestamp(), started timestamptz, finished timestamptz,
     status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','failed','done')),
     lease uuid, result jsonb, reviewed_at timestamptz, reviewer uuid
   );
   CREATE UNIQUE INDEX studio_pending ON %1$I.studio_run(asset,coalesce(plan,asset)) WHERE status IN ('queued','running');
   CREATE INDEX studio_runs ON %1$I.studio_run(created_at DESC)
 $ddl$,ns);
 EXECUTE format('UPDATE %I.tenant_info SET schema_version=4 WHERE org_id=$1',ns) USING tenant;
 UPDATE ca_saas.tenant_registry SET schema_version=4 WHERE org_id=tenant;
END $$;
CREATE OR REPLACE FUNCTION ca_saas.on_local_tools_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.storage_mode='shared_schema' THEN PERFORM ca_saas.install_local_tools(NEW.org_id); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER install_local_tools AFTER INSERT ON ca_saas.tenant_registry
 FOR EACH ROW EXECUTE FUNCTION ca_saas.on_local_tools_insert();

-- Resolve again when unattended jobs start and finish, even if the creator has logged out.
CREATE OR REPLACE FUNCTION ca_saas.studio_routes(tenant uuid, who uuid) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE ns text; manager boolean; routes text[];
BEGIN
 SELECT r.schema_name,m.role IN ('Admin','Owner') INTO ns,manager
 FROM ca_saas.tenant_registry r JOIN ca_saas.membership m USING(org_id) JOIN ca_saas.organization o ON o.id=m.org_id
 WHERE r.org_id=tenant AND m.account_id=who AND m.enabled AND 'Data Studio'=ANY(o.modules)
 AND r.schema_version>=4 AND r.storage_mode='shared_schema';
 IF ns IS NULL OR NOT ca_saas.local_schema_ready(tenant) THEN RETURN '{}'; END IF;
 IF manager THEN RETURN ARRAY['Connections','Datasets','ETL & Pipelines','Data Forensics','Chart Library','Scheduler']; END IF;
 EXECUTE format('SELECT array_agg(DISTINCT route) FROM %1$I.access_group g JOIN %1$I.group_member m
 ON m.group_id=g.id, unnest(g.routes) route WHERE m.account_id=$1',ns) INTO routes USING who;
 RETURN coalesce(routes,'{}');
END $$;

CREATE OR REPLACE FUNCTION ca_saas.local_tools(token bytea, guard text, op text, args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 ns text; who uuid; tenant uuid; routes text[]; need text[]; obj uuid:=(args->>'id')::uuid;
 asset_id uuid:=(args->>'asset')::uuid; asset_kind text; k text:=args->>'kind';
 cfg jsonb:=args->'config'; result jsonb; plans jsonb; runs jsonb; plan_id uuid;
BEGIN
 SELECT r.schema_name,s.account_id,s.org_id INTO ns,who,tenant FROM ca_saas.login_session s
 JOIN ca_saas.organization o ON o.id=s.org_id AND o.slug=guard
 JOIN ca_saas.tenant_registry r ON r.org_id=s.org_id
 WHERE s.digest=token AND s.expires_at>now();
 routes:=ca_saas.studio_routes(tenant,who);
 IF ns IS NULL OR NOT (routes && ARRAY['Datasets','ETL & Pipelines','Connections','Chart Library','Data Forensics','Scheduler'])
   THEN RAISE insufficient_privilege; END IF;
 IF op='list' THEN
   EXECUTE format('SELECT jsonb_agg(to_jsonb(p)-''creator''-''required'' ORDER BY created_at DESC)
      FROM %I.studio_plan p WHERE required <@ $1',ns) INTO plans USING routes;
   EXECUTE format($q$SELECT jsonb_agg(to_jsonb(j)-'lease'-'required'-'actor'-'reviewer' ORDER BY created_at DESC)
      FROM (SELECT * FROM %I.studio_run WHERE required <@ $1 ORDER BY created_at DESC LIMIT 100) j$q$,ns)
      INTO runs USING routes;
   RETURN jsonb_build_object('routes',routes,'plans',coalesce(plans,'[]'),'runs',coalesce(runs,'[]'));
 END IF;
 IF op='review' THEN
   EXECUTE format($q$UPDATE %I.studio_run SET reviewed_at=now(), reviewer=$1 WHERE id=$2
    AND required <@ $3 AND 'Data Forensics'=ANY(required) AND status='done' AND reviewed_at IS NULL RETURNING id$q$,ns)
    INTO obj USING who,obj,routes;
   IF obj IS NULL THEN RAISE insufficient_privilege; END IF;
   RETURN jsonb_build_object('id',obj);
 END IF;
 IF op IN ('toggle','remove','execute') THEN
   EXECUTE format('SELECT id,asset,kind,required FROM %I.studio_plan WHERE id=$1 AND required <@ $2 FOR UPDATE',ns)
     INTO plan_id,asset_id,k,need USING obj,routes;
   IF plan_id IS NULL THEN RAISE insufficient_privilege; END IF;
   IF op='toggle' AND k='schedule' THEN
     EXECUTE format('UPDATE %I.studio_plan SET enabled=NOT enabled, due=$2 WHERE id=$1',ns)
       USING plan_id,(args->>'due')::timestamptz;
     RETURN jsonb_build_object('id',plan_id);
   ELSIF op='remove' AND k='chart' THEN
     EXECUTE format('DELETE FROM %I.studio_plan WHERE id=$1',ns) USING plan_id;
     RETURN jsonb_build_object('id',plan_id);
   ELSIF op<>'execute' OR k='chart' THEN RAISE insufficient_privilege; END IF;
 ELSE
   EXECUTE format('SELECT kind FROM %I.studio_asset WHERE id=$1',ns) INTO asset_kind USING asset_id;
   IF asset_kind IS NULL OR asset_kind NOT IN ('dataset','pipeline') THEN RAISE insufficient_privilege; END IF;
   need:=CASE WHEN asset_kind='dataset' THEN ARRAY['Datasets'] ELSE ARRAY['ETL & Pipelines'] END;
   IF op='save' AND k IN ('chart','schedule','check') THEN
     IF k='chart' THEN need:=need||ARRAY['Chart Library'];
     ELSE
       IF k='schedule' THEN need:=need||ARRAY['Scheduler']; END IF;
       IF k='check' OR cfg->>'task'='check' THEN need:=need||ARRAY['Data Forensics'];
       ELSIF asset_kind='dataset' THEN need:=need||ARRAY['Connections'];
       ELSE need:=need||ARRAY['Datasets']; END IF;
     END IF;
     IF NOT need <@ routes THEN RAISE insufficient_privilege; END IF;
     EXECUTE format('INSERT INTO %I.studio_plan(name,kind,asset,config,creator,required,due)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',ns) INTO plan_id
       USING args->>'name',k,asset_id,cfg,who,need,(args->>'due')::timestamptz;
     IF k<>'check' THEN RETURN jsonb_build_object('id',plan_id); END IF;
   ELSIF op='spark' THEN
     need:=ARRAY['Datasets','ETL & Pipelines'];
     IF NOT need <@ routes THEN RAISE insufficient_privilege; END IF;
     IF asset_kind='dataset' THEN
       EXECUTE format($q$INSERT INTO %I.studio_asset(kind,name,parent,config,creator)
           VALUES('pipeline',$1,$2,$3,$4) RETURNING id$q$,ns) INTO asset_id USING args->>'name',asset_id,cfg,who;
     END IF;
   ELSE RAISE insufficient_privilege; END IF;
 END IF;
 EXECUTE format('INSERT INTO %I.studio_run(asset,plan,actor,required) VALUES($1,$2,$3,$4)
   ON CONFLICT DO NOTHING RETURNING id',ns) INTO obj USING asset_id,plan_id,who,need;
 IF obj IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',coalesce(plan_id,asset_id),'job',obj);
END $$;

-- Only the worker can lease work. Never accept a schema or file path from the worker.
CREATE OR REPLACE FUNCTION ca_saas.local_studio_work(op text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r record; ns text; tenant uuid; j record; a record; p record; src jsonb; prev jsonb;
 current_version int; current_id uuid; base_id uuid; payload jsonb:=args->'result'; denied boolean; claimed boolean:=false;
BEGIN
 IF op='claim' THEN
   FOR r IN SELECT schema_name,org_id FROM ca_saas.tenant_registry WHERE schema_version>=4
           AND storage_mode='shared_schema' AND database_name=current_database() ORDER BY random() LOOP
     ns:=r.schema_name; tenant:=r.org_id;
     IF NOT ca_saas.local_schema_ready(tenant) THEN CONTINUE; END IF;
     EXECUTE format($q$UPDATE %I.studio_run SET status='failed',finished=now(),lease=NULL,
       result='{"error":"TIMEOUT"}' WHERE status='running' AND started<now()-interval '5 min'$q$,ns);
     EXECUTE format($q$WITH due AS (
       UPDATE %I.studio_plan SET due=due+step* (floor(extract(epoch FROM now()-due)/extract(epoch FROM step))+1)
       FROM (VALUES ('daily',interval '1 day'),('weekly',interval '7 days')) AS periods(freq,step)
       WHERE kind='schedule' AND enabled AND due<=now() AND config->>'frequency'=freq
       RETURNING asset,id,creator,required
     ) INSERT INTO %I.studio_run(asset,plan,actor,required) SELECT asset,id,creator,required FROM due ON CONFLICT DO NOTHING$q$,ns,ns);
     EXECUTE format($q$UPDATE %1$I.studio_run SET status='running',started=now(),lease=gen_random_uuid()
       WHERE id=(SELECT id FROM %1$I.studio_run WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING *$q$,ns) INTO j;
     claimed:=j.id IS NOT NULL;
     EXIT WHEN claimed;
   END LOOP;
   IF NOT claimed THEN RETURN NULL; END IF;
 ELSIF op='finish' THEN
   tenant:=(args->>'org')::uuid;
   SELECT schema_name INTO ns FROM ca_saas.tenant_registry WHERE org_id=tenant AND schema_version>=4;
   IF ns IS NULL OR NOT ca_saas.local_schema_ready(tenant) THEN RAISE insufficient_privilege; END IF;
   EXECUTE format($q$SELECT * FROM %I.studio_run WHERE id=$1 AND status='running' AND lease=$2
      AND started>=now()-interval '5 min' FOR UPDATE$q$,ns)
      INTO j USING (args->>'job')::uuid,(args->>'lease')::uuid;
   IF j.id IS NULL THEN RETURN NULL; END IF;
 ELSE RAISE insufficient_privilege; END IF;
 denied:=NOT j.required <@ ca_saas.studio_routes(tenant,j.actor);
 IF denied THEN payload:='{"error":"FORBIDDEN"}'; END IF;
 IF NOT denied AND (op='claim' OR NOT payload ? 'error') THEN
   EXECUTE format('SELECT * FROM %I.studio_asset WHERE id=$1 FOR UPDATE',ns) INTO a USING j.asset;
   EXECUTE format('SELECT config,kind FROM %I.studio_plan WHERE id=$1',ns) INTO p USING j.plan;
   EXECUTE format('SELECT revision,id FROM %I.studio_snapshot WHERE asset=$1 ORDER BY revision DESC LIMIT 1',ns)
     INTO current_version,current_id USING j.asset;
   IF p.kind='check' OR p.config->>'task'='check' THEN
     EXECUTE format('SELECT id FROM %I.studio_snapshot WHERE asset=$1 AND revision=$2',ns)
       INTO base_id USING j.asset,current_version-1;
   ELSIF a.kind='pipeline' THEN
     EXECUTE format('SELECT id FROM %I.studio_asset WHERE id=$1 FOR SHARE',ns) USING a.parent;
     EXECUTE format('SELECT id FROM %I.studio_snapshot WHERE asset=$1 ORDER BY revision DESC LIMIT 1',ns)
       INTO base_id USING a.parent;
   ELSE
     EXECUTE format('SELECT to_jsonb(c) FROM %I.studio_asset c WHERE id=$1',ns) INTO src USING a.parent;
   END IF;
   IF op='claim' THEN
     RETURN jsonb_build_object('org',tenant,'job',j.id,'lease',j.lease,'config',a.config,'kind',a.kind,
       'plan',p.config,'revision',coalesce(current_version,0),'current',current_id,'source',base_id,'connection',src);
   END IF;
   IF current_id IS DISTINCT FROM (args->>'current')::uuid OR base_id IS DISTINCT FROM (args->>'source')::uuid THEN
     payload:='{"error":"STALE"}';
   ELSIF p.kind IS DISTINCT FROM 'check' AND (p.config->>'task') IS DISTINCT FROM 'check' THEN
     EXECUTE format('INSERT INTO %I.studio_snapshot(id,asset,revision,source_snapshot,row_count,bytes,fields,actor)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)',ns)
       USING (payload->>'snapshot')::uuid,j.asset,coalesce(current_version,0)+1,base_id,
         (payload->>'rows')::int,(payload->>'bytes')::bigint,payload->'fields',j.actor;
     payload:=(payload-'fields')||jsonb_build_object('revision',coalesce(current_version,0)+1);
   END IF;
 END IF;
 EXECUTE format($q$UPDATE %I.studio_run SET finished=now(),lease=NULL,result=$1,
   status=CASE WHEN $1 ? 'error' THEN 'failed' ELSE 'done' END WHERE id=$2$q$,ns) USING payload,j.id;
 IF op='claim' THEN RETURN NULL; END IF;
 RETURN payload;
END $$;

DO $permissions$
DECLARE f regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['ca_saas.install_local_tools(uuid)'::regprocedure,'ca_saas.on_local_tools_insert()'::regprocedure,
      'ca_saas.studio_routes(uuid,uuid)'::regprocedure,'ca_saas.local_tools(bytea,text,text,jsonb)'::regprocedure,
      'ca_saas.local_studio_work(text,jsonb)'::regprocedure] LOOP
   EXECUTE format('ALTER FUNCTION %s OWNER TO ca_local_provisioner',f);
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker',f);
 END LOOP;
END $permissions$;
GRANT EXECUTE ON FUNCTION ca_saas.local_tools(bytea,text,text,jsonb) TO coreanalytics_app;
GRANT USAGE ON SCHEMA ca_saas TO coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_saas.local_studio_work(text,jsonb) TO coreanalytics_pipeline_worker;
SELECT ca_saas.install_local_tools(org_id) FROM ca_saas.tenant_registry WHERE storage_mode='shared_schema';
COMMIT;
