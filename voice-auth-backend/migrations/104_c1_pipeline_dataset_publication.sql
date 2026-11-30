BEGIN;
SET LOCAL lock_timeout='5s';

-- Run artifacts remain immutable. A publication gives each output node a stable
-- Dataset ID while keeping older links and worker pins resolvable.
CREATE TABLE ca_studio.pipeline_dataset_publication (
    pipeline_id uuid NOT NULL,
    output_node_id text NOT NULL,
    audience uuid NOT NULL,
    dataset_id uuid NOT NULL UNIQUE REFERENCES ca_studio.pipeline_output(output_version_id),
    current_output_id uuid NOT NULL UNIQUE REFERENCES ca_studio.pipeline_output(output_version_id),
    submitted_at timestamptz NOT NULL,
    run_id uuid NOT NULL,
    PRIMARY KEY (pipeline_id,output_node_id,audience)
);
CREATE TABLE ca_studio.pipeline_dataset_archive (
    dataset_id uuid PRIMARY KEY,
    archived_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ca_studio.pipeline_dataset_publication, ca_studio.pipeline_dataset_archive FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

ALTER TABLE ca_studio.pipeline_output ADD COLUMN legacy_catalog_entry boolean NOT NULL DEFAULT true;
ALTER TABLE ca_studio.pipeline_output ALTER COLUMN legacy_catalog_entry SET DEFAULT false;

INSERT INTO ca_studio.pipeline_dataset_publication
SELECT DISTINCT ON (j.object_id,o.output_node_id,audience)
    j.object_id,o.output_node_id,
    CASE WHEN EXISTS (SELECT 1 FROM ca_studio.pipeline_source_snapshot s WHERE s.run_id=j.run_id AND s.protected)
        THEN j.requested_by ELSE '00000000-0000-0000-0000-000000000000'::uuid END AS audience,
    o.output_version_id,o.output_version_id,j.submitted_at,j.run_id
FROM ca_studio.pipeline_output o
JOIN ca_studio.job_run j ON j.run_id=o.run_id AND j.object_type='PIPELINE' AND j.run_status='SUCCEEDED'
ORDER BY j.object_id,o.output_node_id,audience,j.submitted_at DESC,j.run_id DESC;

CREATE FUNCTION ca_studio.c1_publish_pipeline_dataset()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $publish$
BEGIN
    INSERT INTO ca_studio.pipeline_dataset_publication AS published
        (pipeline_id,output_node_id,audience,dataset_id,current_output_id,submitted_at,run_id)
    SELECT j.object_id,NEW.output_node_id,
        CASE WHEN EXISTS (SELECT 1 FROM ca_studio.pipeline_source_snapshot s WHERE s.run_id=j.run_id AND s.protected)
            THEN j.requested_by ELSE '00000000-0000-0000-0000-000000000000'::uuid END,
        NEW.output_version_id,NEW.output_version_id,j.submitted_at,j.run_id
    FROM ca_studio.job_run j WHERE j.run_id=NEW.run_id AND j.object_type='PIPELINE'
    ON CONFLICT (pipeline_id,output_node_id,audience) DO UPDATE
        SET (current_output_id,submitted_at,run_id)=(excluded.current_output_id,excluded.submitted_at,excluded.run_id)
        WHERE (excluded.submitted_at,excluded.run_id)>(published.submitted_at,published.run_id);
    RETURN NEW;
END $publish$;
REVOKE ALL ON FUNCTION ca_studio.c1_publish_pipeline_dataset() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER c1_publish_pipeline_dataset AFTER INSERT ON ca_studio.pipeline_output
    FOR EACH ROW EXECUTE FUNCTION ca_studio.c1_publish_pipeline_dataset();

-- Serialize archive and chart writes for the same dataset, including imported outputs.
CREATE FUNCTION ca_studio.c1_guard_archived_pipeline_dataset()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
DECLARE source_id text;
BEGIN
    source_id:=coalesce(NEW.document#>>'{config,dataset_id}',NEW.document#>>'{definition,dataset_id}');
    IF source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('pipeline-dataset:'||lower(source_id),0));
        IF EXISTS (SELECT 1 FROM ca_studio.pipeline_dataset_archive WHERE dataset_id=source_id::uuid) THEN
            RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='native_dataset_archived';
        END IF;
    END IF;
    RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION ca_studio.c1_guard_archived_pipeline_dataset() FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE TRIGGER c1_guard_archived_pipeline_dataset BEFORE INSERT ON ca_studio.object_document
    FOR EACH ROW WHEN (NEW.object_type='CHART' AND NEW.document->>'source'='POSTGRES_NATIVE')
    EXECUTE FUNCTION ca_studio.c1_guard_archived_pipeline_dataset();

CREATE FUNCTION ca_studio.c1_pipeline_dataset_catalog(
    p_actor uuid,p_dataset uuid,p_action text,p_epoch bigint,p_nonce uuid,p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $catalog$
DECLARE
    signing_key bytea;
    version_id uuid;
    result jsonb;
    scope jsonb;
    output_row jsonb;
    denied constant jsonb := '{"success":false,"code":"PIPELINE_OUTPUT_ACCESS_DENIED"}';
BEGIN
    IF current_database()<>'coreanalytics' OR session_user<>'coreanalytics_app'
        OR p_actor IS NULL OR p_epoch IS NULL OR p_nonce IS NULL
        OR abs(extract(epoch FROM clock_timestamp())-p_epoch)>30
        OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$'
        OR p_action IS NULL OR p_action NOT IN ('ACTIVE','ARCHIVED','READ','ARCHIVE','RESTORE')
        OR (p_dataset IS NULL) IS DISTINCT FROM (p_action IN ('ACTIVE','ARCHIVED')) THEN RETURN denied;
    END IF;
    SELECT secret INTO signing_key FROM ca_studio_preview.signing_secret WHERE singleton=1;
    IF signing_key IS NULL OR encode(public.hmac(convert_to('studio-pipeline-dataset-v1|'||p_actor||'|'||
        coalesce(p_dataset::text,'*')||'|'||p_action||'|'||p_epoch||'|'||p_nonce,'UTF8'),
        signing_key,'sha256'),'hex')<>p_signature THEN RETURN denied;
    END IF;

    IF p_action IN ('ARCHIVE','RESTORE') THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('pipeline-dataset:'||p_dataset::text,0));
    END IF;
    IF p_action='READ' AND EXISTS (SELECT 1 FROM ca_studio.pipeline_dataset_archive WHERE dataset_id=p_dataset) THEN
        RETURN denied;
    END IF;
    SELECT current_output_id INTO version_id FROM ca_studio.pipeline_dataset_publication WHERE dataset_id=p_dataset;
    -- Job History links still resolve exact run artifacts. An archived
    -- publication also hides its post-migration artifacts from direct preview.
    IF version_id IS NULL AND EXISTS (
        SELECT 1 FROM ca_studio.pipeline_output artifact
        JOIN ca_studio.job_run job ON job.run_id=artifact.run_id
        JOIN ca_studio.pipeline_dataset_publication published
            ON published.pipeline_id=job.object_id AND published.output_node_id=artifact.output_node_id
            AND published.audience=CASE WHEN EXISTS (
                SELECT 1 FROM ca_studio.pipeline_source_snapshot s WHERE s.run_id=job.run_id AND s.protected
            ) THEN job.requested_by ELSE '00000000-0000-0000-0000-000000000000'::uuid END
        LEFT JOIN ca_studio.pipeline_dataset_archive archive ON archive.dataset_id=published.dataset_id
        WHERE artifact.output_version_id=p_dataset AND NOT artifact.legacy_catalog_entry
            AND (p_action<>'READ' OR archive.dataset_id IS NOT NULL)
    ) THEN RETURN denied; END IF;
    version_id:=coalesce(version_id,p_dataset);
    result:=ca_studio.c1_native_pipeline_outputs(p_actor,version_id,p_epoch,p_nonce,
        encode(public.hmac(convert_to('studio-pipeline-output-v1|'||p_actor||'|'||
            coalesce(version_id::text,'*')||'|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF result->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF p_action='READ' THEN RETURN result; END IF;

    scope:=ca_studio.c1_native_preview_read(p_actor,'PIPELINE',NULL,p_epoch,p_nonce,
        encode(public.hmac(convert_to(p_actor||'|PIPELINE|*|'||p_epoch||'|'||p_nonce,'UTF8'),signing_key,'sha256'),'hex'));
    IF scope->>'success' IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF p_action IN ('ARCHIVE','RESTORE') THEN
        output_row:=result#>'{data,0}';
        IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(scope->'data') visible
            WHERE visible->>'object_id'=output_row->>'pipeline_id' AND visible->>'effective_role'='OWNER') THEN RETURN denied;
        END IF;
        IF p_action='ARCHIVE' THEN
            IF EXISTS (
                SELECT 1 FROM ca_studio.object_catalog chart
                JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
                    =(chart.object_type,chart.object_id,chart.current_version)
                WHERE chart.object_type='CHART' AND chart.object_status='NATIVE_CHART'
                  AND lower(coalesce(doc.document#>>'{config,dataset_id}',doc.document#>>'{definition,dataset_id}'))=p_dataset::text
            ) THEN RETURN '{"success":false,"code":"NATIVE_DATASET_USED_BY_CHART"}';
            END IF;
            INSERT INTO ca_studio.pipeline_dataset_archive(dataset_id) VALUES (p_dataset) ON CONFLICT DO NOTHING;
        ELSE
            DELETE FROM ca_studio.pipeline_dataset_archive WHERE dataset_id=p_dataset;
        END IF;
        RETURN '{"success":true,"data":[]}';
    END IF;

    RETURN jsonb_build_object('success',true,'data',(
        SELECT coalesce(jsonb_agg(candidate.item || jsonb_build_object(
            'output_version_id',candidate.dataset_id,
            'effective_role',visible->>'effective_role','archived',archive.dataset_id IS NOT NULL
        ) ORDER BY candidate.item->>'created_at' DESC,candidate.dataset_id),'[]')
        FROM (
            SELECT item.value AS item, coalesce(published.dataset_id,(item.value->>'output_version_id')::uuid) AS dataset_id
            FROM jsonb_array_elements(result->'data') item
            LEFT JOIN ca_studio.pipeline_output artifact ON artifact.output_version_id=(item.value->>'output_version_id')::uuid
            LEFT JOIN ca_studio.pipeline_dataset_publication published ON published.current_output_id=artifact.output_version_id
            LEFT JOIN ca_studio.pipeline_dataset_publication anchor ON anchor.dataset_id=artifact.output_version_id
            WHERE published.dataset_id IS NOT NULL OR artifact.output_version_id IS NULL
                OR (artifact.legacy_catalog_entry AND anchor.dataset_id IS NULL)
        ) candidate
        JOIN jsonb_array_elements(scope->'data') visible ON visible->>'object_id'=candidate.item->>'pipeline_id'
        LEFT JOIN ca_studio.pipeline_dataset_archive archive ON archive.dataset_id=candidate.dataset_id
        WHERE (archive.dataset_id IS NOT NULL)=(p_action='ARCHIVED')
          AND (p_action='ACTIVE' OR visible->>'effective_role'='OWNER')
    ));
END $catalog$;
REVOKE ALL ON FUNCTION ca_studio.c1_pipeline_dataset_catalog(uuid,uuid,text,bigint,uuid,text)
    FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT EXECUTE ON FUNCTION ca_studio.c1_pipeline_dataset_catalog(uuid,uuid,text,bigint,uuid,text) TO coreanalytics_app;

COMMIT;
