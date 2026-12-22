-- Optional Docker Desktop monitor. No writes to datasets, jobs or Forensics.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.dataset_health_settings (
 dataset_id uuid PRIMARY KEY, revision bigint NOT NULL DEFAULT 1,
 key_columns text[], date_column text, max_days integer CHECK(max_days BETWEEN 0 AND 3650)
);
CREATE TABLE IF NOT EXISTS ca_studio.dataset_health_scan (
 dataset_id uuid PRIMARY KEY, target jsonb NOT NULL, token uuid, expires_at timestamptz,
 checked_at timestamptz, result jsonb
);
REVOKE ALL ON ca_studio.dataset_health_settings,ca_studio.dataset_health_scan FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- One active version only. A changed key or version invalidates earlier scan results immediately.
CREATE OR REPLACE VIEW ca_studio.dataset_health_target AS
WITH eligible AS MATERIALIZED (
 SELECT c.object_id AS id, ca_studio.c1_native_stored_snapshot(c.object_id) AS snap
 FROM ca_studio.object_catalog c
 WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET'
 AND NOT EXISTS (SELECT FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=c.object_id)
 AND NOT EXISTS (SELECT FROM ca_studio.row_access_policy r WHERE r.dataset_id=c.object_id AND r.enabled)
)
SELECT e.id,e.snap,coalesce(h.revision,0) AS revision,h.max_days,
 CASE WHEN p.dataset_id IS NOT NULL THEN 'forensics' WHEN h.key_columns IS NOT NULL THEN 'custom'
      WHEN s.dataset_id IS NOT NULL THEN 'setup' WHEN r.key_columns IS NOT NULL THEN 'refresh' ELSE 'all' END AS origin,
 jsonb_build_object('key_check',1,'refresh_keys',r.key_columns,'refresh_date',r.date_column,
   'version',e.snap->>'output_version_id','revision',coalesce(h.revision,0),
   'keys',coalesce(p.key_columns,h.key_columns,s.key_columns,r.key_columns,'{}'::text[]),
   'date_column',coalesce(p.date_column,h.date_column,s.date_column,r.date_column)) AS target
FROM eligible e
LEFT JOIN ca_studio.historical_validation_policy p ON p.dataset_id=e.id
LEFT JOIN ca_studio.dataset_health_settings h ON h.dataset_id=e.id
LEFT JOIN ca_studio.historical_validation_setup s ON s.dataset_id=e.id
LEFT JOIN ca_studio.dataset_refresh_config r ON r.dataset_id=e.id AND r.mode='INCREMENTAL'
WHERE e.snap->>'output_version_id' IS NOT NULL;
REVOKE ALL ON ca_studio.dataset_health_target FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.dataset_health_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job record; ticket uuid:=gen_random_uuid();
BEGIN
 IF session_user<>'coreanalytics_pipeline_worker' OR current_database()<>'coreanalytics'
    OR NOT pg_try_advisory_xact_lock(127,1) THEN RETURN NULL; END IF;
 SELECT t.* INTO job FROM ca_studio.dataset_health_target t
 LEFT JOIN ca_studio.dataset_health_scan s ON s.dataset_id=t.id
 WHERE s.target IS DISTINCT FROM t.target OR s.expires_at<now()
 ORDER BY s.expires_at NULLS FIRST,t.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO ca_studio.dataset_health_scan(dataset_id,target,token,expires_at)
 VALUES(job.id,job.target,ticket,now()+interval '20 minutes')
 ON CONFLICT(dataset_id) DO UPDATE SET target=excluded.target,token=ticket,expires_at=excluded.expires_at,checked_at=NULL,result=NULL;
 RETURN job.snap||job.target||jsonb_build_object('token',ticket);
END $$;

CREATE OR REPLACE FUNCTION ca_studio.dataset_health_finish(ticket uuid, metrics jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE suggestion text[]; reason text; fields jsonb;
BEGIN
 IF session_user<>'coreanalytics_pipeline_worker' OR current_database()<>'coreanalytics' THEN RETURN false; END IF;
 SELECT (t.snap->>'schema_json')::jsonb->'fields' INTO fields
 FROM ca_studio.dataset_health_target t JOIN ca_studio.dataset_health_scan s ON s.dataset_id=t.id AND s.target=t.target
 WHERE s.token=ticket AND s.expires_at>=now();
 IF NOT FOUND THEN RETURN false; END IF;
 reason:=metrics->>'reason';
 IF reason='verified' AND jsonb_typeof(metrics->'suggested')='array' THEN
    SELECT array_agg(value ORDER BY ord) INTO suggestion
      FROM jsonb_array_elements_text(metrics->'suggested') WITH ORDINALITY k(value,ord);
    IF cardinality(suggestion) NOT BETWEEN 1 AND 8 OR suggestion IS NULL
       OR (SELECT count(DISTINCT k) FROM unnest(suggestion) k)<>cardinality(suggestion)
       OR EXISTS(SELECT FROM unnest(suggestion) k WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(fields) f WHERE f->>'name'=k))
       THEN suggestion:=NULL; reason:='unavailable'; END IF;
 ELSIF reason IS NULL OR reason NOT IN ('insufficient','identical','not_found') THEN
    reason:='unavailable';
 END IF;
 UPDATE ca_studio.dataset_health_scan SET token=NULL,expires_at=NULL,checked_at=now(),
 result=CASE WHEN metrics IS NOT NULL THEN jsonb_build_object(
   'suggested',coalesce(suggestion,'{}'::text[]),'reason',reason,
   'groups',(metrics->>'groups')::bigint,'extra',(metrics->>'extra')::bigint,
   'null_keys',(metrics->>'null_keys')::bigint,'null_dates',(metrics->>'null_dates')::bigint,
   'latest',(metrics->>'latest')::date) END
 WHERE token=ticket AND expires_at>=now();
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION ca_studio.dataset_health_claim(),ca_studio.dataset_health_finish(uuid,jsonb) FROM PUBLIC,coreanalytics_app;
GRANT EXECUTE ON FUNCTION ca_studio.dataset_health_claim(),ca_studio.dataset_health_finish(uuid,jsonb) TO coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.dataset_health_control(actor uuid,epoch_s bigint,nonce uuid,payload text,signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 secret_key bytea; acl jsonb; cmd jsonb; d uuid; chosen text[]; dt text; fields jsonb; item record; rows jsonb;
 denied CONSTANT jsonb:='{"success":false,"code":"HEALTH_ACCESS_DENIED"}';
 invalid CONSTANT jsonb:='{"success":false,"code":"HEALTH_INVALID"}';
BEGIN
 IF session_user<>'coreanalytics_app' OR current_database()<>'coreanalytics' OR actor IS NULL
 OR epoch_s IS NULL OR abs(extract(epoch FROM clock_timestamp())-epoch_s)>30
 OR nonce IS NULL OR payload IS NULL OR length(payload)>16384 THEN RETURN denied; END IF;
 SELECT secret INTO secret_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
 IF secret_key IS NULL OR signature IS DISTINCT FROM encode(public.hmac(convert_to(
 'dataset-health-v1|'||actor||'|'||epoch_s||'|'||nonce||'|'||payload,'UTF8'),secret_key,'sha256'),'hex') THEN RETURN denied; END IF;
 acl:=ca_studio.c1_native_preview_read(actor,'DATASET',NULL,epoch_s,nonce,
    encode(public.hmac(convert_to(actor||'|DATASET|*|'||epoch_s||'|'||nonce,'UTF8'),secret_key,'sha256'),'hex'));
 IF acl->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
 cmd:=payload::jsonb;
 IF cmd->>'action'='save' THEN
    d:=(cmd->>'id')::uuid;
    PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=d AND owner_user_id=actor FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS(SELECT FROM jsonb_array_elements(acl->'data') v WHERE v->>'object_id'=d::text AND v->>'effective_role'='OWNER') THEN RETURN denied; END IF;
    SELECT * INTO item FROM ca_studio.dataset_health_target WHERE id=d;
    IF NOT FOUND OR item.target IS DISTINCT FROM cmd->'target' THEN RETURN '{"success":false,"code":"HEALTH_STALE"}'; END IF;
    fields:=(item.snap->>'schema_json')::jsonb->'fields';
    dt:=cmd->>'date_column';
    IF jsonb_typeof(cmd->'keys') IS DISTINCT FROM 'array' OR jsonb_array_length(cmd->'keys')>8
       OR (dt IS NULL AND cmd->>'max_days' IS NOT NULL)
       OR (dt IS NOT NULL AND NOT EXISTS(SELECT FROM jsonb_array_elements(fields) f WHERE f->>'name'=dt AND f->>'type' IN ('date','timestamp','timestamp_ntz')))
       THEN RETURN invalid; END IF;
    SELECT array_agg(value ORDER BY ord) INTO chosen FROM jsonb_array_elements_text(cmd->'keys') WITH ORDINALITY AS k(value,ord);
    IF (SELECT count(DISTINCT k) FROM unnest(chosen) k)<>cardinality(chosen)
       OR EXISTS(SELECT FROM unnest(chosen) k WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(fields) f WHERE f->>'name'=k))
       OR (item.origin='forensics' AND (chosen IS NOT NULL OR dt IS DISTINCT FROM (item.target->>'date_column'))) THEN RETURN invalid; END IF;
    INSERT INTO ca_studio.access_request_nonce VALUES(nonce,to_timestamp(epoch_s+31)) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
    INSERT INTO ca_studio.dataset_health_settings AS h(dataset_id,key_columns,date_column,max_days)
    VALUES(d,chosen,dt,(cmd->>'max_days')::integer)
    ON CONFLICT(dataset_id) DO UPDATE SET revision=h.revision+1,key_columns=excluded.key_columns,
         date_column=excluded.date_column,max_days=excluded.max_days;
 ELSIF cmd->>'action' IS DISTINCT FROM 'list' THEN RETURN invalid;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'target',t.target,'origin',t.origin,'max_days',t.max_days,
   'state',CASE WHEN s.dataset_id IS NULL OR s.expires_at<now() THEN 'queued' WHEN s.token IS NOT NULL THEN 'scanning'
                WHEN s.result IS NULL THEN 'error' ELSE 'done' END,
   'row_count',t.snap->'row_count','checked_at',s.checked_at,'result',s.result,
   'age_days',(now() AT TIME ZONE 'Asia/Jakarta')::date-(s.result->>'latest')::date,
   'columns',(SELECT jsonb_agg(jsonb_build_object('name',f->>'name','type',f->>'type'))
     FROM jsonb_array_elements((t.snap->>'schema_json')::jsonb->'fields') f)
 )), '[]'::jsonb) INTO rows
 FROM ca_studio.dataset_health_target t
 JOIN ca_studio.object_owner o ON o.object_type='DATASET' AND o.object_id=t.id AND o.owner_user_id=actor
 JOIN jsonb_array_elements(acl->'data') v ON v->>'object_id'=t.id::text AND v->>'effective_role'='OWNER'
 LEFT JOIN ca_studio.dataset_health_scan s ON s.dataset_id=t.id AND s.target=t.target;
 RETURN jsonb_build_object('success',true,'data',rows);
END $$;
REVOKE ALL ON FUNCTION ca_studio.dataset_health_control(uuid,bigint,uuid,text,text) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.dataset_health_control(uuid,bigint,uuid,text,text) TO coreanalytics_app;
COMMIT;
