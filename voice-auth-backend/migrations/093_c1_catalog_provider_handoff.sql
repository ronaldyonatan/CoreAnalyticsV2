-- Private, transactional catalog handoff for the local CoreAnalytics provider.
CREATE TABLE ca_studio.catalog_provider_handoff (
    singleton boolean PRIMARY KEY CHECK (singleton),
    old_catalog jsonb NOT NULL,
    old_schedules jsonb NOT NULL,
    inserted_documents jsonb NOT NULL,
    before_digest text NOT NULL,
    after_digest text NOT NULL,
    activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Exclude HMAC nonces and audit logs. Include data and authorization state
-- whose change could make an automatic pointer rollback unsafe.
CREATE FUNCTION ca_studio.c1_catalog_handoff_digest()
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $digest$
DECLARE
    relation text;
    fingerprint text := '';
    part text;
BEGIN
    FOREACH relation IN ARRAY ARRAY[
        'object_catalog','object_document','object_owner','object_share','object_admin_group',
        'connection_metadata','connection_vault','dataset_source_binding','dataset_query_definition',
        'scheduler_state','schedule_dispatch','job_run','pipeline_output','pipeline_source_snapshot',
        'row_access_policy','native_dataset_archive','dashboard_publication'
    ] LOOP
        EXECUTE format(
            'SELECT encode(public.digest(convert_to(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),''[]''::jsonb)::text,''UTF8''),''sha256''),''hex'') FROM ca_studio.%I t',
            relation) INTO part;
        fingerprint := fingerprint || part;
    END LOOP;
    RETURN encode(public.digest(convert_to(fingerprint,'UTF8'),'sha256'),'hex');
END
$digest$;

CREATE FUNCTION ca_studio.c1_lock_catalog_handoff()
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $lock$
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'postgres' THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_ADMIN_REQUIRED';
    END IF;
    IF NOT pg_try_advisory_xact_lock(1264110) THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_LOCAL_SESSION_RUNNING';
    END IF;
    -- Preserve the lock order used by the existing staging transaction.
    PERFORM pg_advisory_xact_lock(1264109);
    LOCK TABLE ca_studio.object_catalog,ca_studio.object_document,ca_studio.catalog_provider_handoff
        IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE ca_studio.dataset_source_binding,ca_studio.scheduler_state IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE ca_studio.object_owner,ca_studio.object_share,ca_studio.object_admin_group,
        ca_studio.connection_metadata,ca_studio.connection_vault,ca_studio.dataset_query_definition,
        ca_studio.schedule_dispatch,ca_studio.job_run,ca_studio.pipeline_output,ca_studio.pipeline_source_snapshot,
        ca_studio.row_access_policy,ca_studio.native_dataset_archive,ca_studio.dashboard_publication
        IN SHARE MODE;
END
$lock$;

CREATE FUNCTION ca_studio.c1_apply_catalog_handoff(p_plan jsonb)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $handoff$
DECLARE
    changed integer;
    original_digest text;
BEGIN
    PERFORM ca_studio.c1_lock_catalog_handoff();
    IF EXISTS (SELECT 1 FROM ca_studio.catalog_provider_handoff WHERE singleton) THEN RETURN 0; END IF;
    IF jsonb_typeof(p_plan) IS DISTINCT FROM 'array' OR jsonb_array_length(p_plan)<>31 THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_SCOPE_INCOMPLETE';
    END IF;
    CREATE TEMP TABLE handoff_plan(
        object_type text,object_id uuid,source_version integer,target_status text,
        revisions jsonb,schedule_definition jsonb,PRIMARY KEY (object_type,object_id)
    ) ON COMMIT DROP;
    INSERT INTO handoff_plan SELECT * FROM jsonb_populate_recordset(NULL::handoff_plan,p_plan);
    IF (SELECT count(*) FROM handoff_plan WHERE object_type='DATASET')<>13
        OR (SELECT count(*) FROM handoff_plan WHERE object_type='PIPELINE')<>8
        OR (SELECT count(*) FROM handoff_plan WHERE object_type='CHART')<>3
        OR (SELECT count(*) FROM handoff_plan WHERE object_type='SCHEDULE')<>7
    THEN RAISE EXCEPTION 'CATALOG_HANDOFF_SCOPE_INCOMPLETE'; END IF;
    IF EXISTS (SELECT 1 FROM ca_studio.job_run j JOIN handoff_plan p
        ON (p.object_type,p.object_id)=(j.object_type,j.object_id)
        WHERE j.run_status IN ('QUEUED','RUNNING')) THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_LOCAL_JOBS_PENDING';
    END IF;

    original_digest := ca_studio.c1_catalog_handoff_digest();
    CREATE TEMP TABLE before_catalog ON COMMIT DROP AS TABLE ca_studio.object_catalog;
    CREATE TEMP TABLE before_document ON COMMIT DROP AS TABLE ca_studio.object_document;
    CREATE TEMP TABLE before_schedule ON COMMIT DROP AS TABLE ca_studio.scheduler_state;
    CREATE TEMP TABLE before_owner ON COMMIT DROP AS TABLE ca_studio.object_owner;
    CREATE TEMP TABLE before_share ON COMMIT DROP AS TABLE ca_studio.object_share;
    CREATE TEMP TABLE before_job ON COMMIT DROP AS TABLE ca_studio.job_run;

    IF EXISTS (
        SELECT object_type,object_id,current_version FROM ca_studio.object_catalog
        WHERE object_status='SHADOW_CATALOG_ONLY' AND object_type IN ('DATASET','PIPELINE','CHART','SCHEDULE')
        EXCEPT SELECT object_type,object_id,source_version FROM handoff_plan
    ) OR EXISTS (
        SELECT 1 FROM handoff_plan p
        LEFT JOIN ca_studio.object_catalog c USING (object_type,object_id)
        WHERE c.object_status IS DISTINCT FROM 'SHADOW_CATALOG_ONLY'
          OR c.current_version IS DISTINCT FROM p.source_version
          OR jsonb_typeof(p.revisions->(p.source_version+1)::text) IS DISTINCT FROM 'object'
          OR p.revisions#>>ARRAY[(p.source_version+1)::text,'source'] IS DISTINCT FROM 'POSTGRES_NATIVE'
          OR p.target_status IS NULL
          OR (p.object_type='DATASET' AND p.target_status NOT IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET'))
          OR (p.object_type='PIPELINE' AND p.target_status<>'NATIVE_DRAFT')
          OR (p.object_type='CHART' AND p.target_status<>'NATIVE_CHART')
          OR (p.object_type='SCHEDULE' AND p.target_status<>'NATIVE_SCHEDULE')
          OR p.object_type NOT IN ('DATASET','PIPELINE','CHART','SCHEDULE')
    ) THEN RAISE EXCEPTION 'CATALOG_HANDOFF_PLAN_CHANGED'; END IF;

    INSERT INTO ca_studio.object_document(object_type,object_id,version,document)
    SELECT p.object_type,p.object_id,revision.version::integer,revision.document
    FROM handoff_plan p
    CROSS JOIN LATERAL jsonb_each(p.revisions) revision(version,document)
    ON CONFLICT (object_type,object_id,version) DO NOTHING;

    IF EXISTS (
        SELECT 1 FROM handoff_plan p
        CROSS JOIN LATERAL jsonb_each(p.revisions) revision(version,document)
        LEFT JOIN ca_studio.object_document d ON
            (d.object_type,d.object_id,d.version)=(p.object_type,p.object_id,revision.version::integer)
        WHERE d.document IS DISTINCT FROM revision.document
    ) THEN RAISE EXCEPTION 'CATALOG_HANDOFF_DOCUMENT_COLLISION'; END IF;

    UPDATE ca_studio.dataset_source_binding binding
    SET source_document_version=p.source_version+1
    FROM handoff_plan p
    WHERE p.object_type='DATASET' AND binding.dataset_id=p.object_id
      AND binding.source_document_version=p.source_version
      AND binding.access_mode=CASE p.target_status WHEN 'NATIVE_DIRECT_DATASET' THEN 'DIRECT' ELSE 'STORED' END;
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>(SELECT count(*) FROM handoff_plan WHERE object_type='DATASET') THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_DATASET_BINDING_CHANGED';
    END IF;

    UPDATE ca_studio.scheduler_state s SET schedule_definition=p.schedule_definition
    FROM handoff_plan p JOIN handoff_plan target ON
        target.object_id::text=p.schedule_definition->>'target_id'
    WHERE p.object_type='SCHEDULE' AND s.schedule_id=p.object_id
      AND s.target_type=target.object_type AND s.target_id=target.object_id
      AND NOT s.enabled AND s.next_fire_at IS NULL AND s.last_fire_at IS NULL
      AND p.schedule_definition->'enabled'='false'::jsonb
      AND (CASE s.target_type
          WHEN 'DATASET' THEN target.target_status='NATIVE_STORED_DATASET'
          WHEN 'PIPELINE' THEN EXISTS (
              SELECT 1 FROM ca_studio.object_document d
              WHERE d.object_type='PIPELINE' AND d.object_id=target.object_id
                AND d.version::text=p.schedule_definition->>'pipeline_version'
                AND d.document->>'definition_state'='NATIVE_EXECUTABLE')
          ELSE false END);
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>(SELECT count(*) FROM handoff_plan WHERE object_type='SCHEDULE') THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_SCHEDULE_CHANGED';
    END IF;

    UPDATE ca_studio.object_catalog c
    SET current_version=p.source_version+1,object_status=p.target_status,updated_at=clock_timestamp()
    FROM handoff_plan p
    WHERE (c.object_type,c.object_id,c.current_version)=(p.object_type,p.object_id,p.source_version);
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>(SELECT count(*) FROM handoff_plan) THEN RAISE EXCEPTION 'CATALOG_HANDOFF_POINTER_CHANGED'; END IF;

    IF EXISTS (TABLE before_document EXCEPT ALL TABLE ca_studio.object_document)
        OR EXISTS (TABLE before_owner EXCEPT ALL TABLE ca_studio.object_owner)
        OR EXISTS (TABLE ca_studio.object_owner EXCEPT ALL TABLE before_owner)
        OR EXISTS (TABLE before_share EXCEPT ALL TABLE ca_studio.object_share)
        OR EXISTS (TABLE ca_studio.object_share EXCEPT ALL TABLE before_share)
        OR EXISTS (
            SELECT c.* FROM before_catalog c
            WHERE NOT EXISTS (SELECT 1 FROM handoff_plan p WHERE (p.object_type,p.object_id)=(c.object_type,c.object_id))
            EXCEPT ALL TABLE ca_studio.object_catalog
        ) OR EXISTS (TABLE before_job EXCEPT ALL TABLE ca_studio.job_run)
        OR EXISTS (TABLE ca_studio.job_run EXCEPT ALL TABLE before_job)
    THEN RAISE EXCEPTION 'CATALOG_HANDOFF_PRESERVATION_FAILED'; END IF;

    INSERT INTO ca_studio.catalog_provider_handoff
        (singleton,old_catalog,old_schedules,inserted_documents,before_digest,after_digest)
    VALUES (
        true,
        (SELECT jsonb_agg(to_jsonb(before)) FROM before_catalog before
         JOIN handoff_plan p USING (object_type,object_id)),
        (SELECT jsonb_agg(to_jsonb(before)) FROM before_schedule before
         JOIN handoff_plan p ON p.object_type='SCHEDULE' AND p.object_id=before.schedule_id),
        (SELECT coalesce(jsonb_agg(jsonb_build_object(
             'object_type',d.object_type,'object_id',d.object_id,'version',d.version)), '[]'::jsonb)
         FROM ca_studio.object_document d JOIN handoff_plan p USING (object_type,object_id)
         WHERE NOT EXISTS (SELECT 1 FROM before_document before
             WHERE (before.object_type,before.object_id,before.version)=(d.object_type,d.object_id,d.version))),
        original_digest,ca_studio.c1_catalog_handoff_digest()
    );
    RETURN changed;
END
$handoff$;

CREATE FUNCTION ca_studio.c1_cutback_catalog_handoff()
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $cutback$
DECLARE
    journal ca_studio.catalog_provider_handoff%ROWTYPE;
    restored integer;
BEGIN
    PERFORM ca_studio.c1_lock_catalog_handoff();
    SELECT * INTO journal FROM ca_studio.catalog_provider_handoff WHERE singleton;
    IF NOT FOUND THEN RETURN 0; END IF;
    IF ca_studio.c1_catalog_handoff_digest() IS DISTINCT FROM journal.after_digest THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_CUTBACK_RECONCILIATION_REQUIRED';
    END IF;

    UPDATE ca_studio.dataset_source_binding b SET source_document_version=old.current_version
    FROM jsonb_populate_recordset(NULL::ca_studio.object_catalog,journal.old_catalog) old
    WHERE old.object_type='DATASET' AND old.object_id=b.dataset_id;

    UPDATE ca_studio.scheduler_state s SET schedule_definition=old.schedule_definition
    FROM jsonb_populate_recordset(NULL::ca_studio.scheduler_state,journal.old_schedules) old
    WHERE old.schedule_id=s.schedule_id;

    UPDATE ca_studio.object_catalog c SET current_version=old.current_version,
        object_status=old.object_status, updated_at=old.updated_at
    FROM jsonb_populate_recordset(NULL::ca_studio.object_catalog,journal.old_catalog) old
    WHERE (c.object_type,c.object_id)=(old.object_type,old.object_id);
    GET DIAGNOSTICS restored=ROW_COUNT;

    DELETE FROM ca_studio.object_document d
    USING jsonb_to_recordset(journal.inserted_documents) AS generated(object_type text,object_id uuid,version integer)
    WHERE (d.object_type,d.object_id,d.version)=(generated.object_type,generated.object_id,generated.version);
    IF ca_studio.c1_catalog_handoff_digest() IS DISTINCT FROM journal.before_digest THEN
        RAISE EXCEPTION 'CATALOG_HANDOFF_CUTBACK_POSTCHECK_FAILED';
    END IF;
    DELETE FROM ca_studio.catalog_provider_handoff WHERE singleton;
    RETURN restored;
END
$cutback$;

REVOKE ALL ON TABLE ca_studio.catalog_provider_handoff FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
REVOKE ALL ON FUNCTION ca_studio.c1_catalog_handoff_digest(),ca_studio.c1_lock_catalog_handoff(),
    ca_studio.c1_apply_catalog_handoff(jsonb),ca_studio.c1_cutback_catalog_handoff()
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
