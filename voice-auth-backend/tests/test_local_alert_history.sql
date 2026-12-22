-- Local integration fixture. All state changes are discarded.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='2s';
DO $$
DECLARE d uuid; candidate uuid; old_result jsonb; start_at timestamptz:=now()-interval '5 minutes';
BEGIN
 SELECT s.dataset_id,s.result INTO STRICT d,old_result FROM ca_studio.dataset_health_scan s
 JOIN ca_studio.historical_validation_policy p USING(dataset_id)
 WHERE s.token IS NULL AND s.result IS NOT NULL AND p.state='ready'
 AND NOT EXISTS(SELECT FROM ca_studio.alert_history h WHERE h.dataset_id=s.dataset_id AND h.resolved_at IS NULL)
 LIMIT 1;
 UPDATE ca_studio.dataset_health_scan SET result=old_result||'{"groups":2}'::jsonb,checked_at=start_at WHERE dataset_id=d;
 UPDATE ca_studio.dataset_health_scan SET checked_at=start_at+interval '1 min' WHERE dataset_id=d;
 ASSERT (SELECT count(*)=1 AND min(occurred_at)=start_at FROM ca_studio.alert_history
   WHERE dataset_id=d AND kind='duplicate' AND resolved_at IS NULL),'duplicate start';
 UPDATE ca_studio.dataset_health_scan SET token=gen_random_uuid(),checked_at=NULL,result=NULL WHERE dataset_id=d;
 UPDATE ca_studio.dataset_health_scan SET token=NULL,checked_at=start_at+interval '2 min' WHERE dataset_id=d;
 ASSERT (SELECT count(*)=2 FROM ca_studio.alert_history WHERE dataset_id=d AND resolved_at IS NULL
   AND kind IN ('scan','duplicate')),'failed scan must not clear duplicates';
 UPDATE ca_studio.dataset_health_scan SET result=old_result,checked_at=start_at+interval '3 min' WHERE dataset_id=d;
 ASSERT (SELECT count(*)=2 FROM ca_studio.alert_history WHERE dataset_id=d AND resolved_at=start_at+interval '3 min'
   AND kind IN ('scan','duplicate')),'recovery timestamp';
 UPDATE ca_studio.dataset_health_scan SET result=old_result||'{"groups":2}'::jsonb,checked_at=now() WHERE dataset_id=d;
 ASSERT (SELECT count(*)=2 FROM ca_studio.alert_history WHERE dataset_id=d AND kind='duplicate' AND occurred_at>=start_at),'new episode';
 SELECT output_version_id INTO STRICT candidate FROM ca_studio.pipeline_output
 WHERE output_version_id<>(SELECT active_output_id FROM ca_studio.historical_validation_policy WHERE dataset_id=d) LIMIT 1;
 UPDATE ca_studio.historical_validation_policy SET state='pending',candidate_output_id=candidate,
   generation=generation+1,updated_at=start_at WHERE dataset_id=d;
 UPDATE ca_studio.historical_validation_policy SET state='checking',updated_at=now() WHERE dataset_id=d;
 ASSERT EXISTS(SELECT FROM ca_studio.alert_history WHERE dataset_id=d AND kind='pending' AND resolved_at IS NULL),'checking is not resolved';
 UPDATE ca_studio.historical_validation_policy SET state='ready',candidate_output_id=NULL,updated_at=now() WHERE dataset_id=d;
 ASSERT EXISTS(SELECT FROM ca_studio.alert_history WHERE dataset_id=d AND kind='pending' AND occurred_at=start_at AND resolved_at=now()),'PIC decision';
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,submitted_at,finished_at)
 SELECT gen_random_uuid(),'DATASET',d,reviewer_user_id,'FAILED',now(),now() FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 ASSERT EXISTS(SELECT FROM ca_studio.alert_history WHERE dataset_id=d AND kind='refresh' AND resolved_at IS NULL),'failed refresh';
 INSERT INTO ca_studio.job_run(run_id,object_type,object_id,requested_by,run_status,submitted_at,finished_at)
 SELECT gen_random_uuid(),'DATASET',d,reviewer_user_id,'SUCCEEDED',now()+interval '1s',now()+interval '1s' FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 ASSERT EXISTS(SELECT FROM ca_studio.alert_history WHERE dataset_id=d AND kind='refresh' AND resolved_at=now()+interval '1s'),'recovered refresh';
 INSERT INTO ca_studio.alert_history VALUES
 ('test:old',d,'health','refresh',now()-interval '31 days',now()-interval '30 days'),
 ('test:recent',d,'health','refresh',now()-interval '31 days',now()-interval '29 days'),
 ('test:ongoing',d,'health','refresh',now()-interval '31 days',NULL);
 INSERT INTO ca_studio.alert_receipt(actor,event_key,seen_at) VALUES(gen_random_uuid(),'test:old',now());
END $$;
SET LOCAL SESSION AUTHORIZATION coreanalytics_app;
SELECT ca_studio.maintain_alert_history();
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
 ASSERT NOT EXISTS(SELECT FROM ca_studio.alert_history WHERE event_key='test:old'),'purge old';
 ASSERT NOT EXISTS(SELECT FROM ca_studio.alert_receipt WHERE event_key='test:old'),'purge old receipt';
 ASSERT (SELECT count(*)=2 FROM ca_studio.alert_history WHERE event_key IN ('test:recent','test:ongoing')),'retain active and recent';
END $$;
ROLLBACK;
