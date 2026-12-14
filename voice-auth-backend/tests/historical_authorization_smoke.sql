-- Run only after loading migration in a transaction; always roll back.
-- Set test.validation_dataset and test.validation_reviewer to local fixture UUIDs.
GRANT EXECUTE ON FUNCTION ca_studio.historical_validation_control(uuid,uuid,bigint,uuid,text,text) TO coreanalytics_app;
DO $setup$
DECLARE actor uuid:=current_setting('test.validation_reviewer')::uuid; ds uuid:=current_setting('test.validation_dataset')::uuid; epoch bigint:=extract(epoch FROM clock_timestamp())::bigint; nonce1 uuid:=gen_random_uuid(); nonce2 uuid:=gen_random_uuid(); nonce3 uuid:=gen_random_uuid(); secret bytea; payload1 text:='{"action":"VIEW"}'; payload2 text; payload3 text; context text;
BEGIN
 SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
 INSERT INTO ca_studio.historical_validation_worker_health(worker_id,last_seen) VALUES(gen_random_uuid(),clock_timestamp());
 payload2:=jsonb_build_object('action','ENABLE','keys',jsonb_build_array('HealthcareID','TransactionNo','SequenceNo'),'date_column','TransactionDate','grace_days',0,'reviewer_user_id',actor)::text;
 payload3:=jsonb_build_object('action','ENABLE','keys',jsonb_build_array('HealthcareID','TransactionNo','SequenceNo'),'date_column','TransactionDate','grace_days',0,'reviewer_user_id',gen_random_uuid())::text;
 PERFORM set_config('test.nonce3',nonce3::text,true);PERFORM set_config('test.payload3',payload3,true);
 context:=actor::text||'|DATASET|'||ds::text||'|'||epoch::text||'|'||nonce3::text;
 PERFORM set_config('test.sig3',encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||payload3,'UTF8'),secret,'sha256'),'hex'),true);
 PERFORM set_config('test.actor',actor::text,true); PERFORM set_config('test.dataset',ds::text,true); PERFORM set_config('test.epoch',epoch::text,true);
 PERFORM set_config('test.nonce1',nonce1::text,true);PERFORM set_config('test.nonce2',nonce2::text,true);
 PERFORM set_config('test.payload1',payload1,true);PERFORM set_config('test.payload2',payload2,true);
 context:=actor::text||'|DATASET|'||ds::text||'|'||epoch::text||'|'||nonce1::text;
 PERFORM set_config('test.sig1',encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||payload1,'UTF8'),secret,'sha256'),'hex'),true);
 context:=actor::text||'|DATASET|'||ds::text||'|'||epoch::text||'|'||nonce2::text;
 PERFORM set_config('test.sig2',encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||payload2,'UTF8'),secret,'sha256'),'hex'),true);
END $setup$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $test$
DECLARE a uuid:=current_setting('test.actor')::uuid; d uuid:=current_setting('test.dataset')::uuid; ep bigint:=current_setting('test.epoch')::bigint; response jsonb;
BEGIN
 response:=ca_studio.historical_validation_control(a,d,ep,current_setting('test.nonce1')::uuid,current_setting('test.payload1'),repeat('0',64));
 IF response->>'code'<>'VALIDATION_ACCESS_DENIED' THEN RAISE EXCEPTION 'unsigned request accepted'; END IF;
 response:=ca_studio.historical_validation_control(a,d,ep,current_setting('test.nonce1')::uuid,current_setting('test.payload1'),current_setting('test.sig1'));
 IF response->>'success'<>'true' THEN RAISE EXCEPTION 'view failed: %',response; END IF;
 response:=ca_studio.historical_validation_control(a,d,ep,current_setting('test.nonce3')::uuid,current_setting('test.payload3'),current_setting('test.sig3'));
 IF response->>'code'<>'VALIDATION_REVIEWER_NO_ACCESS' THEN RAISE EXCEPTION 'reviewer without access accepted: %',response; END IF;
 response:=ca_studio.historical_validation_control(a,d,ep,current_setting('test.nonce2')::uuid,current_setting('test.payload2'),current_setting('test.sig2'));
 IF response->>'success'<>'true' THEN RAISE EXCEPTION 'enable failed: %',response; END IF;
 response:=ca_studio.historical_validation_control(a,d,ep,current_setting('test.nonce2')::uuid,current_setting('test.payload2'),current_setting('test.sig2'));
 IF response->>'success'='true' THEN RAISE EXCEPTION 'replay accepted'; END IF;
 RAISE NOTICE 'signed VIEW/ENABLE, invalid signature, replay rejection: OK';
END $test$;
RESET SESSION AUTHORIZATION;
DO $audit_setup$
DECLARE a uuid:=current_setting('test.actor')::uuid; d uuid:=current_setting('test.dataset')::uuid;
 ep bigint:=extract(epoch FROM clock_timestamp())::bigint; n uuid:=gen_random_uuid(); aid uuid:=gen_random_uuid();
 secret bytea; payload text; context text; baseline uuid;
BEGIN
 SELECT active_output_id INTO baseline FROM ca_studio.historical_validation_policy WHERE dataset_id=d;
 INSERT INTO ca_studio.historical_validation_audit(audit_id,dataset_id,active_output_id,candidate_output_id,comparison_generation,sha256,size_bytes)
 VALUES(aid,d,baseline,baseline,0,repeat('a',64),123);
 SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
 payload:=jsonb_build_object('action','AUDIT','audit_id',aid)::text;
 context:=a::text||'|DATASET|'||d::text||'|'||ep::text||'|'||n::text;
 PERFORM set_config('test.audit_epoch',ep::text,true);PERFORM set_config('test.audit_nonce',n::text,true);
 PERFORM set_config('test.audit_payload',payload,true);PERFORM set_config('test.audit_id',aid::text,true);
 PERFORM set_config('test.audit_sig',encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||payload,'UTF8'),secret,'sha256'),'hex'),true);
END $audit_setup$;
SET SESSION AUTHORIZATION coreanalytics_app;
DO $audit_test$
DECLARE a uuid:=current_setting('test.actor')::uuid; d uuid:=current_setting('test.dataset')::uuid; ep bigint:=current_setting('test.audit_epoch')::bigint; n uuid:=current_setting('test.audit_nonce')::uuid; payload text:=current_setting('test.audit_payload'); r jsonb;
BEGIN
 r:=ca_studio.historical_validation_control(a,d,ep,n,payload,repeat('0',64));
 IF r->>'code'<>'VALIDATION_ACCESS_DENIED' THEN RAISE EXCEPTION 'unsigned audit receipt accessible';END IF;
 r:=ca_studio.historical_validation_control(a,d,ep,n,payload,current_setting('test.audit_sig'));
 IF r#>>'{data,audit_id}' IS DISTINCT FROM current_setting('test.audit_id') OR r#>>'{data,sha256}' IS DISTINCT FROM repeat('a',64) THEN RAISE EXCEPTION 'authorized audit missing: %',r;END IF;
END $audit_test$;
RESET SESSION AUTHORIZATION;
