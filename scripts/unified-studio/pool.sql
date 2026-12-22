-- Local Studio only. No payload, user ID or source credentials leave the database.
CREATE OR REPLACE FUNCTION public.studio_worker_bound(expected uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='worker_@slot@' AND current_database()='studio_@slot@'
    AND expected='@tenant@'::uuid
    AND EXISTS(SELECT FROM public.studio_binding WHERE singleton=1 AND tenant=expected)
$$;
REVOKE ALL ON FUNCTION public.studio_worker_bound(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.studio_worker_bound(uuid) TO worker_@slot@;

CREATE OR REPLACE FUNCTION public.studio_work(expected uuid) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE kinds text[]:='{}';
BEGIN
 IF session_user<>'scheduler_@slot@' OR current_database()<>'studio_@slot@'
    OR expected IS DISTINCT FROM '@tenant@'::uuid
    OR NOT EXISTS(SELECT FROM public.studio_binding WHERE singleton=1 AND tenant=expected)
 THEN RAISE EXCEPTION 'Invalid scheduler binding'; END IF;
 IF EXISTS(SELECT FROM ca_studio.job_run j
      WHERE j.pipeline_version IS NOT NULL AND
       ((j.run_status='QUEUED' AND NOT j.cancel_requested)
        OR (j.run_status='RUNNING' AND j.lease_expires_at<=now()))
       AND (j.object_type='PIPELINE' OR (j.object_type='DATASET' AND EXISTS(
           SELECT FROM ca_studio.object_catalog c WHERE c.object_type='DATASET'
             AND c.object_id=j.object_id AND c.object_status='NATIVE_STORED_DATASET'))))
    OR EXISTS(SELECT FROM ca_studio.forensic_window_schedule WHERE enabled AND next_weekly<=now())
 THEN kinds:=array_append(kinds,'studio-worker'); END IF;
 -- Only a real validation worker may report readiness. Wake one periodically
 -- for stored datasets to keep the existing two-minute activation check intact.
 IF EXISTS(SELECT FROM ca_studio.historical_validation_setup WHERE status='queued'
           OR (status='checking' AND lease_expires_at<now()))
    OR EXISTS(SELECT FROM ca_studio.historical_validation_policy WHERE state='checking'
           AND (lease_expires_at IS NULL OR lease_expires_at<now()))
    OR EXISTS(SELECT FROM ca_studio.historical_validation_retired_candidate
           WHERE state='queued' AND not_before<now() AND (lease_expires_at IS NULL OR lease_expires_at<now()))
    OR (EXISTS(SELECT FROM ca_studio.object_catalog WHERE object_type='DATASET' AND object_status='NATIVE_STORED_DATASET')
        AND NOT EXISTS(SELECT FROM ca_studio.historical_validation_worker_health WHERE last_seen>now()-interval '65 seconds'))
 THEN kinds:=array_append(kinds,'historical-validation-worker'); END IF;
 IF EXISTS(SELECT FROM ca_studio.dataset_health_target t LEFT JOIN ca_studio.dataset_health_scan s
           ON s.dataset_id=t.id WHERE s.target IS DISTINCT FROM t.target OR s.expires_at<now())
 THEN kinds:=array_append(kinds,'dataset-health-worker'); END IF;
 RETURN kinds;
END
$$;
REVOKE ALL ON FUNCTION public.studio_work(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.studio_work(uuid) TO scheduler_@slot@;
