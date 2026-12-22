-- Docker Desktop only. Derive open alerts from current metadata, never from patient rows.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.alert_bot (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), username text NOT NULL,
 secret bytea NOT NULL, version uuid NOT NULL DEFAULT gen_random_uuid(), updated_by uuid NOT NULL
);
CREATE TABLE IF NOT EXISTS ca_studio.alert_recipient (
 actor uuid PRIMARY KEY, bot_version uuid NOT NULL, chat_id bigint NOT NULL CHECK(chat_id>0),
 verified boolean NOT NULL DEFAULT false, challenge bytea, attempts int NOT NULL DEFAULT 0,
 requested_at timestamptz NOT NULL DEFAULT now(), health boolean NOT NULL, forensics boolean NOT NULL,
 last_sent timestamptz, last_error timestamptz
);
-- 07:00 Jakarta is midnight UTC. No retroactive send on installation or verification.
ALTER TABLE ca_studio.alert_recipient
 ADD COLUMN IF NOT EXISTS daily boolean NOT NULL DEFAULT true,
 ADD COLUMN IF NOT EXISTS daily_next timestamptz NOT NULL DEFAULT
    (date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '24 hours'),
 ADD COLUMN IF NOT EXISTS daily_attempt timestamptz,
 ADD COLUMN IF NOT EXISTS daily_ok boolean,
 ADD COLUMN IF NOT EXISTS test_at timestamptz,
 ADD COLUMN IF NOT EXISTS test_ok boolean,
 ADD COLUMN IF NOT EXISTS test_error text,
 ADD COLUMN IF NOT EXISTS health_since timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS forensics_since timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS recovery_sent timestamptz,
 ADD COLUMN IF NOT EXISTS recovery_error text,
 ADD COLUMN IF NOT EXISTS daily_error text;
CREATE TABLE IF NOT EXISTS ca_studio.alert_receipt (
 actor uuid NOT NULL, event_key text NOT NULL, seen_at timestamptz,
 sent_at timestamptz, retry_after timestamptz, PRIMARY KEY(actor,event_key)
);
-- A recovery has an independent delivery attempt. Keep the original read and send receipts.
ALTER TABLE ca_studio.alert_receipt
 ADD COLUMN IF NOT EXISTS resolved_sent_at timestamptz,
 ADD COLUMN IF NOT EXISTS resolved_retry_after timestamptz;
REVOKE ALL ON ca_studio.alert_bot,ca_studio.alert_recipient,ca_studio.alert_receipt FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON ca_studio.alert_bot,ca_studio.alert_recipient,ca_studio.alert_receipt TO coreanalytics_app;

-- Opt-in local examples. Only an operator can provision them, and they never enter issues.
CREATE TABLE IF NOT EXISTS ca_studio.alert_demo (
 actor uuid PRIMARY KEY, dataset_id uuid NOT NULL, version uuid NOT NULL DEFAULT gen_random_uuid(),
 created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_studio.alert_demo FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT SELECT,DELETE ON ca_studio.alert_demo TO coreanalytics_app;

ALTER TABLE ca_studio.alert_demo ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
GRANT UPDATE(created_at,resolved_at,version) ON ca_studio.alert_demo TO coreanalytics_app;

-- One episode per dataset and condition. Store no names, row data or recipients.
CREATE TABLE IF NOT EXISTS ca_studio.alert_history (
 event_key text PRIMARY KEY, dataset_id uuid NOT NULL, category text NOT NULL,
 kind text NOT NULL, occurred_at timestamptz NOT NULL, resolved_at timestamptz,
 CHECK (resolved_at IS NULL OR resolved_at >= occurred_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_open_condition ON ca_studio.alert_history(dataset_id,kind)
 WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS alert_history_expiry ON ca_studio.alert_history(resolved_at)
 WHERE resolved_at IS NOT NULL;
REVOKE ALL ON ca_studio.alert_history FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

-- Null means no conclusive observation. A new scan, a failed scan or a queued job
-- must not clear previously observed quality issues.
CREATE OR REPLACE FUNCTION ca_studio.observe_alerts(d uuid,source text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; topic text; kinds text[]; stamp timestamptz; rev text;
        stale_at timestamptz; issue text; scope text[];
BEGIN
 PERFORM pg_advisory_xact_lock(132,hashtext(d::text||source));
 IF source='job' THEN
   SELECT * INTO r FROM ca_studio.job_run WHERE object_type='DATASET' AND object_id=d
     AND run_status IN ('FAILED','SUCCEEDED') ORDER BY submitted_at DESC,run_id DESC LIMIT 1;
   IF NOT FOUND THEN RETURN; END IF;
   topic:='health'; stamp:=coalesce(r.finished_at,r.submitted_at); rev:=r.run_id::text;
   -- A different error on the next attempt is not a successful refresh.
   scope:=CASE WHEN r.run_status='SUCCEEDED' THEN ARRAY['refresh','refresh_duplicate'] ELSE '{}'::text[] END;
   kinds:=CASE WHEN r.run_status='SUCCEEDED' THEN '{}'::text[]
     WHEN r.error_code LIKE '%DUPLICATE_KEY' THEN ARRAY['refresh_duplicate'] ELSE ARRAY['refresh'] END;
 ELSIF source='scan' THEN
   SELECT s.checked_at,s.result,t.target,t.snap,t.max_days INTO r
     FROM ca_studio.dataset_health_scan s JOIN ca_studio.dataset_health_target t
       ON t.id=s.dataset_id AND t.target=s.target
     WHERE s.dataset_id=d AND s.token IS NULL AND s.checked_at IS NOT NULL;
   IF NOT FOUND THEN RETURN; END IF;
   topic:='health'; stamp:=r.checked_at; rev:=extract(epoch FROM stamp)::text;
   IF r.result IS NULL THEN
     scope:=ARRAY['scan']; kinds:=scope;
   ELSE
     scope:=ARRAY['scan','empty','duplicate','identical','null_key','null_date','stale'];
     stale_at:=((r.result->>'latest')::date+r.max_days+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
     kinds:=array_remove(ARRAY[
       CASE WHEN (r.snap->>'row_count')::bigint=0 THEN 'empty' END,
       CASE WHEN (r.result->>'groups')::bigint>0 THEN
         CASE WHEN jsonb_array_length(r.target->'keys')>0 THEN 'duplicate' ELSE 'identical' END END,
       CASE WHEN (r.result->>'null_keys')::bigint>0 THEN 'null_key' END,
       CASE WHEN (r.result->>'null_dates')::bigint>0 THEN 'null_date' END,
       CASE WHEN stale_at<=now() THEN 'stale' END
     ],NULL);
   END IF;
 ELSIF source='forensics' THEN
   topic:='forensics';
   SELECT * INTO r FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
   IF FOUND THEN
     IF r.state='checking' THEN RETURN; END IF;
     scope:=CASE WHEN r.state='ready' THEN ARRAY['pending','validation','setup']
                 ELSE ARRAY['validation','setup'] END;
     kinds:=CASE r.state WHEN 'pending' THEN ARRAY['pending'] WHEN 'error' THEN ARRAY['validation'] ELSE '{}'::text[] END;
   ELSE
     SELECT * INTO r FROM ca_studio.historical_validation_setup WHERE dataset_id=d AND status='error';
     IF NOT FOUND THEN RETURN; END IF;
     scope:=ARRAY['setup']; kinds:=scope;
   END IF;
   stamp:=r.updated_at; rev:=r.generation::text;
 ELSE RETURN;
 END IF;
 UPDATE ca_studio.alert_history SET resolved_at=greatest(stamp,occurred_at)
 WHERE dataset_id=d AND resolved_at IS NULL AND kind=ANY(scope) AND NOT (kind=ANY(kinds));
 FOREACH issue IN ARRAY kinds LOOP
   INSERT INTO ca_studio.alert_history(event_key,dataset_id,category,kind,occurred_at)
   VALUES(d||':'||issue||':'||rev,d,topic,issue,
     CASE WHEN issue='stale' THEN greatest(stale_at,stamp) ELSE stamp END)
   ON CONFLICT DO NOTHING;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION ca_studio.observe_alerts(uuid,text) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_studio.capture_alert_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_ARGV[0]='job' THEN
   PERFORM ca_studio.observe_alerts(NEW.object_id,'job');
 ELSE
   PERFORM ca_studio.observe_alerts(NEW.dataset_id,TG_ARGV[0]);
 END IF;
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 -- A notification failure cannot roll back a refresh or a PIC decision.
 RAISE WARNING 'Data alert capture failed (%) for %',SQLSTATE,TG_TABLE_NAME;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION ca_studio.capture_alert_change() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE TRIGGER alert_job AFTER INSERT OR UPDATE OF run_status ON ca_studio.job_run
 FOR EACH ROW WHEN (NEW.object_type='DATASET' AND NEW.run_status IN ('SUCCEEDED','FAILED'))
 EXECUTE FUNCTION ca_studio.capture_alert_change('job');
CREATE OR REPLACE TRIGGER alert_scan AFTER INSERT OR UPDATE OF checked_at ON ca_studio.dataset_health_scan
 FOR EACH ROW WHEN (NEW.checked_at IS NOT NULL AND NEW.token IS NULL)
 EXECUTE FUNCTION ca_studio.capture_alert_change('scan');
CREATE OR REPLACE TRIGGER alert_policy AFTER INSERT OR UPDATE OF state ON ca_studio.historical_validation_policy
 FOR EACH ROW EXECUTE FUNCTION ca_studio.capture_alert_change('forensics');
CREATE OR REPLACE TRIGGER alert_setup AFTER INSERT OR UPDATE OF status ON ca_studio.historical_validation_setup
 FOR EACH ROW WHEN (NEW.status='error') EXECUTE FUNCTION ca_studio.capture_alert_change('forensics');

-- Bootstrap existing findings. Previously closed episodes cannot be reconstructed.
DO $$
DECLARE d uuid;
BEGIN
 FOR d IN SELECT object_id FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_status='NATIVE_STORED_DATASET' LOOP
   PERFORM ca_studio.observe_alerts(d,'job');
   PERFORM ca_studio.observe_alerts(d,'scan');
   PERFORM ca_studio.observe_alerts(d,'forensics');
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION ca_studio.maintain_alert_history() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d uuid;
BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
    OR NOT pg_try_advisory_xact_lock(132,0) THEN RETURN; END IF;
 -- Age thresholds can be crossed without a new scan.
 FOR d IN SELECT dataset_id FROM ca_studio.dataset_health_settings WHERE max_days IS NOT NULL LOOP
   PERFORM ca_studio.observe_alerts(d,'scan');
 END LOOP;
 WITH expired AS (
   DELETE FROM ca_studio.alert_history WHERE resolved_at<=now()-interval '30 days' RETURNING event_key
 ) DELETE FROM ca_studio.alert_receipt r USING expired e WHERE e.event_key=r.event_key;
 WITH expired AS (
   DELETE FROM ca_studio.alert_demo WHERE resolved_at<=now()-interval '30 days' RETURNING actor,version
 ) DELETE FROM ca_studio.alert_receipt r USING expired e
   WHERE r.actor=e.actor AND r.event_key LIKE 'demo:'||e.version||':%';
END $$;
REVOKE ALL ON FUNCTION ca_studio.maintain_alert_history() FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.maintain_alert_history() TO coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.data_alert_snapshot(actor uuid,epoch_s bigint,nonce uuid,signature text,coverage boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE acl jsonb; result jsonb; health boolean; forensic boolean;
BEGIN
 IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app' THEN RETURN '{}'; END IF;
 -- The same signed, live object ACL as Dataset Details, including active account checks.
 acl:=ca_studio.c1_native_preview_read(actor,'DATASET',NULL,epoch_s,nonce,signature);
 IF acl->>'success' IS DISTINCT FROM 'true' THEN RETURN '{}'; END IF;
 SELECT bool_or(m.route_key='studio_datasets'),bool_or(m.route_key='studio_forensics') INTO health,forensic
 FROM ca_identity.user_group_member ug JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active
 JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
 JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active WHERE ug.user_id=actor;

 WITH eligible AS MATERIALIZED (
   SELECT c.object_id AS id,c.object_name AS name,v->>'effective_role'='OWNER' AS owns
   FROM jsonb_array_elements(acl->'data') v JOIN ca_studio.object_catalog c ON c.object_id=(v->>'object_id')::uuid
   WHERE c.object_type='DATASET' AND c.object_status='NATIVE_STORED_DATASET'
     AND NOT EXISTS (SELECT FROM ca_studio.native_dataset_archive a WHERE a.dataset_id=c.object_id)
 ), issues AS (
   SELECT h.*,d.name FROM eligible d JOIN ca_studio.alert_history h ON h.dataset_id=d.id
   LEFT JOIN ca_studio.historical_validation_policy p ON p.dataset_id=d.id
   LEFT JOIN ca_studio.historical_validation_setup s ON s.dataset_id=d.id AND p.dataset_id IS NULL
   WHERE (h.resolved_at IS NULL OR (coverage AND h.resolved_at>now()-interval '30 days'))
     AND ((h.category='health' AND health AND d.owns AND
       (h.kind IN ('refresh','refresh_duplicate') OR EXISTS(SELECT FROM ca_studio.dataset_health_target t WHERE t.id=d.id)))
       OR (h.category='forensics' AND forensic AND (d.owns OR coalesce(p.reviewer_user_id,s.reviewer_user_id)=$1)
           AND (p.dataset_id IS NOT NULL OR s.dataset_id IS NOT NULL)))
 ), checks AS (
   SELECT 'health' AS category,s.checked_at IS NOT NULL AND s.token IS NULL AND s.result IS NOT NULL AS complete
   FROM eligible d LEFT JOIN ca_studio.dataset_health_target t ON t.id=d.id
   LEFT JOIN ca_studio.dataset_health_scan s ON s.dataset_id=d.id AND s.target=t.target
   WHERE coverage AND health AND d.owns
   UNION ALL
   SELECT 'forensics',p.state='ready'
   FROM eligible d JOIN ca_studio.historical_validation_policy p ON p.dataset_id=d.id
   WHERE coverage AND forensic AND (d.owns OR p.reviewer_user_id=actor)
   UNION ALL
   SELECT 'forensics',false
   FROM eligible d JOIN ca_studio.historical_validation_setup s ON s.dataset_id=d.id
   WHERE coverage AND forensic AND (d.owns OR s.reviewer_user_id=actor)
     AND NOT EXISTS(SELECT FROM ca_studio.historical_validation_policy p WHERE p.dataset_id=d.id)
 )
 SELECT jsonb_build_object(
   'demo',CASE WHEN coverage AND health AND forensic THEN (
     SELECT jsonb_build_object('datasetId',d.id,'name',d.name,'time',m.created_at,'version',m.version,'resolvedAt',m.resolved_at)
     FROM eligible d JOIN ca_studio.alert_demo m ON m.dataset_id=d.id AND m.actor=$1
     WHERE (m.resolved_at IS NULL OR m.resolved_at>now()-interval '30 days') AND d.owns AND EXISTS (SELECT FROM ca_studio.dataset_health_target t WHERE t.id=d.id)
       AND EXISTS (SELECT FROM ca_studio.historical_validation_policy p WHERE p.dataset_id=d.id)
   ) END,
   'items',coalesce(jsonb_agg(jsonb_build_object('key',event_key,'datasetId',dataset_id,'name',name,
       'category',category,'kind',kind,'time',occurred_at) ORDER BY occurred_at DESC,event_key)
       FILTER (WHERE resolved_at IS NULL),'[]'),
   'resolved',coalesce(jsonb_agg(jsonb_build_object('key',event_key,'datasetId',dataset_id,'name',name,
       'category',category,'kind',kind,'time',occurred_at,'resolvedAt',resolved_at) ORDER BY resolved_at DESC,event_key)
       FILTER (WHERE resolved_at IS NOT NULL),'[]'),
   'coverage',CASE WHEN coverage THEN (
     SELECT jsonb_object_agg(category,jsonb_build_object('total',total,'complete',complete))
     FROM (SELECT category,count(*) AS total,count(*) FILTER (WHERE complete) AS complete
           FROM checks GROUP BY category) counts
   ) END) INTO result FROM issues;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION ca_studio.data_alert_snapshot(uuid,bigint,uuid,text,boolean) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.data_alert_snapshot(uuid,bigint,uuid,text,boolean) TO coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_studio.active_data_alerts(actor uuid,epoch_s bigint,nonce uuid,signature text)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(ca_studio.data_alert_snapshot(actor,epoch_s,nonce,signature,false)->'items','[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION ca_studio.active_data_alerts(uuid,bigint,uuid,text) FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.active_data_alerts(uuid,bigint,uuid,text) TO coreanalytics_app;
COMMIT;
