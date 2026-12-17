-- Installed only by the Docker Desktop overlay. Settings belong to the dataset,
-- including Run now, and are versioned separately from the schedule.
CREATE OR REPLACE FUNCTION ca_studio.dataset_refresh_control(
  actor uuid,d uuid,epoch_s bigint,nonce uuid,payload text,signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  key_bytes bytea; ctx text; acl jsonb; cmd jsonb; snap jsonb; src jsonb; fields jsonb;
  cfg ca_studio.dataset_refresh_config%ROWTYPE;
  pol ca_studio.historical_validation_policy%ROWTYPE;
  owner_id uuid; can_edit boolean; supported boolean; chosen text[]; col text; span integer;
  denied CONSTANT jsonb:='{"success":false,"code":"REFRESH_ACCESS_DENIED"}';
  invalid CONSTANT jsonb:='{"success":false,"code":"REFRESH_INVALID"}';
BEGIN
 IF session_user<>'coreanalytics_app' OR current_database()<>'coreanalytics'
    OR actor IS NULL OR d IS NULL OR epoch_s IS NULL OR nonce IS NULL
    OR abs(extract(epoch FROM clock_timestamp())-epoch_s)>30 OR payload IS NULL OR length(payload)>16384
    THEN RETURN denied; END IF;
 SELECT secret INTO key_bytes FROM ca_studio_preview.signing_secret WHERE singleton=1;
 ctx:=actor||'|DATASET|'||d||'|'||epoch_s||'|'||nonce;
 IF key_bytes IS NULL OR signature IS DISTINCT FROM encode(public.hmac(convert_to(
    'dataset-refresh-v1|'||ctx||'|'||payload,'UTF8'),key_bytes,'sha256'),'hex') THEN RETURN denied; END IF;
 cmd:=payload::jsonb;
 IF jsonb_typeof(cmd)<>'object' OR coalesce(cmd->>'action','') NOT IN ('view','save') THEN RETURN invalid; END IF;
 IF cmd->>'action'='save' THEN
   PERFORM 1 FROM ca_studio.object_owner WHERE object_type='DATASET' AND object_id=d AND owner_user_id=actor FOR UPDATE;
   IF NOT FOUND THEN RETURN denied; END IF;
 END IF;
 acl:=ca_studio.c1_native_preview_read(actor,'DATASET',d,epoch_s,nonce,
    encode(public.hmac(convert_to(ctx,'UTF8'),key_bytes,'sha256'),'hex'));
 IF acl->>'success' IS DISTINCT FROM 'true' OR acl#>>'{data,0,effective_role}' IS NULL THEN RETURN denied; END IF;
 SELECT o.owner_user_id INTO owner_id FROM ca_studio.object_owner o JOIN ca_studio.object_catalog c USING(object_type,object_id)
   WHERE o.object_type='DATASET' AND o.object_id=d AND c.object_status='NATIVE_STORED_DATASET';
 IF NOT FOUND THEN RETURN denied; END IF;
 can_edit:=actor=owner_id AND acl#>>'{data,0,effective_role}'='OWNER';
 SELECT * INTO cfg FROM ca_studio.dataset_refresh_config WHERE dataset_id=d;
 SELECT * INTO pol FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 src:=ca_studio.c1_pipeline_input_context(owner_id,d,true);
 snap:=ca_studio.c1_native_stored_snapshot(d);
 fields:=coalesce((snap->>'schema_json')::jsonb->'fields','[]'::jsonb);
 supported:=coalesce(src->>'source_kind'='QUERY' AND src->>'connector_type'='sqlserver'
     AND src->>'row_policy_enabled'='false' AND src->>'query_text' IS NOT NULL
     AND snap->>'output_version_id' IS NOT NULL AND jsonb_array_length(fields)>0,false);
 IF cmd->>'action'='save' THEN
   IF NOT can_edit THEN RETURN denied; END IF;
   IF cmd->>'revision' IS DISTINCT FROM coalesce(cfg.revision,0)::text THEN
      RETURN '{"success":false,"code":"REFRESH_STALE"}'; END IF;
   IF NOT supported THEN RETURN '{"success":false,"code":"REFRESH_UNSUPPORTED"}'; END IF;
   IF EXISTS(SELECT 1 FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=d AND run_status IN ('QUEUED','RUNNING'))
      OR (pol.state IS NOT NULL AND pol.state<>'ready')
      OR EXISTS(SELECT 1 FROM ca_studio.historical_validation_setup WHERE dataset_id=d AND status IN ('queued','checking'))
      THEN RETURN '{"success":false,"code":"REFRESH_BUSY"}'; END IF;
   IF cmd->>'mode'='INCREMENTAL' THEN
      IF coalesce(cmd->>'days','') !~ '^[1-9][0-9]{0,2}$' OR jsonb_typeof(cmd->'keys') IS DISTINCT FROM 'array'
         OR jsonb_typeof(cmd->'date_column') IS DISTINCT FROM 'string' THEN RETURN invalid; END IF;
      span:=(cmd->>'days')::integer; col:=cmd->>'date_column';
      IF span>366 OR jsonb_array_length(cmd->'keys') NOT BETWEEN 1 AND 8 OR length(col) NOT BETWEEN 1 AND 128
         OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(fields) f WHERE f->>'name'=col AND f->>'type' IN ('date','timestamp','timestamp_ntz'))
         OR EXISTS(SELECT 1 FROM jsonb_array_elements(cmd->'keys') k WHERE jsonb_typeof(k)<>'string')
         THEN RETURN invalid; END IF;
      SELECT array_agg(value ORDER BY ord) INTO chosen FROM jsonb_array_elements_text(cmd->'keys') WITH ORDINALITY AS k(value,ord);
      IF (SELECT count(DISTINCT k) FROM unnest(chosen) k)<>cardinality(chosen)
         OR EXISTS(SELECT 1 FROM unnest(chosen) k WHERE length(k) NOT BETWEEN 1 AND 128
            OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(fields) f WHERE f->>'name'=k))
         OR (pol.dataset_id IS NOT NULL AND (col<>pol.date_column OR chosen<>pol.key_columns))
         THEN RETURN invalid; END IF;
   ELSIF cmd->>'mode' IS DISTINCT FROM 'FULL' THEN RETURN invalid; END IF;
   INSERT INTO ca_studio.access_request_nonce VALUES(nonce,to_timestamp(epoch_s+31)) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN denied; END IF;
   INSERT INTO ca_studio.dataset_refresh_config AS c(dataset_id,mode,days,date_column,key_columns,updated_by)
     VALUES(d,cmd->>'mode',span,col,chosen,actor)
     ON CONFLICT(dataset_id) DO UPDATE SET mode=excluded.mode,days=excluded.days,date_column=excluded.date_column,
       key_columns=excluded.key_columns,updated_by=actor,updated_at=clock_timestamp(),revision=c.revision+1
     RETURNING * INTO cfg;
 END IF;
 RETURN jsonb_build_object('success',true,'data',jsonb_build_object(
    'mode',coalesce(cfg.mode,'FULL'),'revision',coalesce(cfg.revision,0),'can_edit',can_edit,'supported',supported,
    'days',cfg.days,'date_column',coalesce(cfg.date_column,pol.date_column),'keys',coalesce(cfg.key_columns,pol.key_columns,'{}'::text[]),
    'protected',pol.dataset_id IS NOT NULL,'protected_date',pol.date_column,'protected_keys',pol.key_columns,
    'columns',CASE WHEN can_edit THEN (SELECT jsonb_agg(jsonb_build_object('name',f->>'name','type',f->>'type'))
             FROM jsonb_array_elements(fields) f) END));
END $$;
REVOKE ALL ON FUNCTION ca_studio.dataset_refresh_control(uuid,uuid,bigint,uuid,text,text) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.dataset_refresh_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;

-- List and inspect STORED refreshes through current dataset permissions.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_stored_jobs(
    p_actor uuid, p_run uuid, p_epoch bigint, p_nonce uuid, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $history$
DECLARE
    signing_key bytea;
    access_result jsonb;
    rows jsonb;
    denied CONSTANT jsonb := '{"success":false,"code":"STORED_JOB_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
       OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
       OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
       OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$'
    THEN RETURN denied; END IF;

    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to(
        'studio-stored-jobs-v1|'||p_actor||'|'||coalesce(p_run::text,'*')||'|'||p_epoch||'|'||p_nonce,
        'UTF8'),signing_key,'sha256'),'hex')<>p_signature
    THEN RETURN denied; END IF;

    access_result := ca_studio.c1_native_preview_read(p_actor,'DATASET',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|DATASET|*|'||p_epoch||'|'||p_nonce,
            'UTF8'),signing_key,'sha256'),'hex'));
    IF access_result->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;

    SELECT coalesce(jsonb_agg(to_jsonb(item) ORDER BY item.created_at DESC,item.run_id),'[]'::jsonb)
    INTO rows
    FROM (
        SELECT job.run_id, job.object_id AS dataset_id, job.run_status AS status,
               job.submitted_at AS created_at, job.started_at, job.finished_at, job.error_code,
               jsonb_build_object(
                 'mode',CASE WHEN w.kind='weekly' THEN 'HISTORICAL' WHEN w.kind='daily' THEN 'INCREMENTAL'
                       WHEN job.run_status='SUCCEEDED' THEN 'FULL' END,
                 'date_column',w.window_date_column,'days',w.window_days,
                 'start',CASE WHEN w.kind='daily' THEN period.last_day-(w.window_days-1)
                              WHEN w.kind='weekly' THEN (date_trunc('month',period.last_day::timestamp)-interval '12 months')::date END,
                 'end',period.last_day,
                 'source_rows',CASE WHEN w.run_id IS NULL THEN o.row_count WHEN w.completed>0 THEN w.source_rows END,
                 'prior_rows',w.prior_rows,'parquet_rows',o.row_count,'completed',w.completed,'total',w.total,
                 'review_rows',safe.row_count,'decision',decision.action,
                 'origin',CASE WHEN w.run_id IS NOT NULL AND NOT w.via_dataset THEN 'FORENSICS' ELSE 'DATASET' END
               ) AS refresh,
               CASE WHEN w.manual=false OR EXISTS (SELECT 1 FROM ca_studio.schedule_dispatch d WHERE d.run_id=job.run_id)
                    THEN 'SCHEDULED' ELSE 'MANUAL' END AS trigger_type
        FROM ca_studio.job_run job
        JOIN ca_studio.object_catalog dataset
          ON (dataset.object_type,dataset.object_id)=(job.object_type,job.object_id)
        JOIN jsonb_array_elements(access_result->'data') visible
          ON visible->>'object_id'=dataset.object_id::text
        LEFT JOIN ca_studio.forensic_window_run w ON w.run_id=job.run_id
        LEFT JOIN LATERAL (SELECT (w.scheduled_for AT TIME ZONE 'Asia/Jakarta')::date AS last_day) period ON true
        LEFT JOIN ca_studio.pipeline_output o ON o.run_id=job.run_id AND o.output_node_id='output'
        LEFT JOIN LATERAL (SELECT e.action FROM ca_studio.historical_validation_event e
           WHERE e.dataset_id=job.object_id AND e.candidate_output_id=o.output_version_id ORDER BY e.event_id DESC LIMIT 1) decision ON true
        LEFT JOIN ca_studio.historical_validation_materialization m ON m.candidate_output_id=o.output_version_id
        LEFT JOIN ca_studio.pipeline_output safe ON safe.run_id=m.run_id AND safe.output_node_id='output'
        WHERE NOT EXISTS(SELECT 1 FROM ca_studio.historical_validation_materialization internal WHERE internal.run_id=job.run_id)
          AND job.object_type='DATASET' AND dataset.object_status='NATIVE_STORED_DATASET'
          AND job.pipeline_version IS NOT NULL AND (p_run IS NULL OR job.run_id=p_run)
        ORDER BY job.submitted_at DESC, job.run_id
        LIMIT 200
    ) item;
    IF p_run IS NOT NULL AND jsonb_array_length(rows)<>1 THEN RETURN denied; END IF;
    RETURN jsonb_build_object('success',true,'data',rows);
END
$history$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text)
    FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.c1_native_stored_jobs(uuid,uuid,bigint,uuid,text) TO coreanalytics_app;
