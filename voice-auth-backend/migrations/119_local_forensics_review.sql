BEGIN;
CREATE TABLE IF NOT EXISTS ca_studio.historical_row_review (
  audit_id uuid NOT NULL REFERENCES ca_studio.historical_validation_audit(audit_id),
  row_index integer NOT NULL CHECK (row_index BETWEEN 0 AND 10000000),
  reviewer_user_id uuid NOT NULL REFERENCES ca_identity.user_account(user_id),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (audit_id,row_index)
);
REVOKE ALL ON ca_studio.historical_row_review FROM PUBLIC,coreanalytics_app;
CREATE OR REPLACE FUNCTION ca_studio.historical_row_review_control(
  actor uuid, dataset uuid, audit uuid, epoch bigint, nonce uuid,
  operation text, row_number integer, signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE secret bytea; context text; permission jsonb; receipt record; policy record; result jsonb;
BEGIN
  IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
    OR actor IS NULL OR dataset IS NULL OR audit IS NULL OR epoch IS NULL OR nonce IS NULL
    OR abs(extract(epoch FROM clock_timestamp())-epoch)>30
    OR operation NOT IN ('LIST','MARK','UNMARK') OR row_number NOT BETWEEN 0 AND 10000000
  THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
  SELECT s.secret INTO secret FROM ca_studio_preview.signing_secret s WHERE singleton=1;
  context:=actor||'|DATASET|'||dataset||'|'||epoch||'|'||nonce;
  IF signature IS DISTINCT FROM encode(public.hmac(convert_to('forensics-row-review-v1|'||context||'|'||audit||'|'||operation||'|'||row_number,'UTF8'),secret,'sha256'),'hex')
    THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
  permission:=ca_studio.historical_validation_control(actor,dataset,epoch,nonce,
    jsonb_build_object('action','AUDIT','audit_id',audit)::text,
    encode(public.hmac(convert_to('historical-validation-v1|'||context||'|'||
      jsonb_build_object('action','AUDIT','audit_id',audit)::text,'UTF8'),secret,'sha256'),'hex'));
  IF permission->>'success' IS DISTINCT FROM 'true' THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
  SELECT * INTO receipt FROM ca_studio.historical_validation_audit WHERE audit_id=audit AND dataset_id=dataset;
  SELECT * INTO policy FROM ca_studio.historical_validation_policy WHERE dataset_id=dataset;
  IF receipt.audit_id IS NULL OR policy.dataset_id IS NULL THEN RETURN '{"success":false,"code":"VALIDATION_ACCESS_DENIED"}'; END IF;
  IF operation <> 'LIST' THEN
    IF policy.reviewer_user_id<>actor OR policy.state<>'pending' OR policy.candidate_output_id<>receipt.candidate_output_id
      THEN RETURN '{"success":false,"code":"VALIDATION_DECISION_CONFLICT"}'; END IF;
    IF operation='MARK' THEN
      INSERT INTO ca_studio.historical_row_review(audit_id,row_index,reviewer_user_id)
      VALUES(audit,row_number,actor) ON CONFLICT(audit_id,row_index) DO NOTHING;
    ELSE
      DELETE FROM ca_studio.historical_row_review r WHERE r.audit_id=audit AND r.row_index=row_number;
    END IF;
  END IF;
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(r.row_index ORDER BY r.row_index)
    FILTER(WHERE r.row_index>=row_number AND r.row_index<row_number+100),'[]'::jsonb),
    'total',(SELECT count(*) FROM ca_studio.historical_row_review t WHERE t.audit_id=audit))
    INTO result FROM ca_studio.historical_row_review r WHERE r.audit_id=audit;
  RETURN jsonb_build_object('success',true,'data',result);
END $f$;
REVOKE ALL ON FUNCTION ca_studio.historical_row_review_control(uuid,uuid,uuid,bigint,uuid,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_studio.historical_row_review_control(uuid,uuid,uuid,bigint,uuid,text,integer,text) TO coreanalytics_app;
COMMIT;
