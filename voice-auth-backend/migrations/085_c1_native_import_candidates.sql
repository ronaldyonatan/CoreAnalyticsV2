-- Private runtime revisions derived from verified BEAM metadata. The active
-- catalog, document pointers, and scheduler and worker queues are untouched.
CREATE TABLE ca_studio.beam_native_candidate (
    object_type varchar(16) NOT NULL CHECK (object_type IN ('DATASET','PIPELINE')),
    object_id uuid NOT NULL,
    source_version integer NOT NULL CHECK (source_version BETWEEN 1 AND 2147483646),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    target_status text NOT NULL CHECK (target_status IN ('NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET','NATIVE_DRAFT')),
    access_reverified boolean NOT NULL,
    revisions jsonb NOT NULL CHECK (jsonb_typeof(revisions)='object'),
    staged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (object_type,object_id),
    FOREIGN KEY (object_type,object_id) REFERENCES ca_studio.beam_verified_object(object_type,object_id)
);

CREATE VIEW ca_studio.beam_native_candidate_source AS
WITH verified AS (
    SELECT c.object_type,c.object_id,c.object_name,c.current_version AS source_version,
        doc.document,checkpoint.source_payload,b.connection_id,m.connector_type,b.access_mode,b.source_kind,
        b.source_schema,b.source_name,b.source_type,
        checkpoint.source_payload ? 'access' AS access_reverified,
        encode(public.digest(convert_to(jsonb_build_object(
            'document',doc.document,'checkpoint',checkpoint.source_payload,'name',c.object_name,
            'owner',own.owner_user_id,'shares',access.shares,
            'connection_id',b.connection_id,'connector_type',m.connector_type,'access_mode',b.access_mode,
            'source_kind',b.source_kind,'schema',b.source_schema,'name_at_source',b.source_name,
            'source_type',b.source_type)::text,'UTF8'),'sha256'),'hex') AS fingerprint
    FROM ca_studio.object_catalog c
    JOIN ca_studio.object_owner own USING (object_type,object_id)
    JOIN ca_studio.object_document doc ON (doc.object_type,doc.object_id,doc.version)
        =(c.object_type,c.object_id,c.current_version)
    JOIN ca_studio.beam_verified_object checkpoint ON
        (checkpoint.object_type,checkpoint.object_id)=(c.object_type,c.object_id)
    LEFT JOIN ca_studio.dataset_source_binding b ON c.object_type='DATASET' AND b.dataset_id=c.object_id
        AND b.source_document_version=c.current_version
    LEFT JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
    LEFT JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_array(s.principal_type,s.principal_id,s.access_role)
                ORDER BY s.principal_type,s.principal_id,s.access_role),'[]'::jsonb) AS shares
        FROM ca_studio.object_share s WHERE (s.object_type,s.object_id)=(c.object_type,c.object_id)
    ) access ON true
    WHERE c.object_status='SHADOW_CATALOG_ONLY' AND c.object_type IN ('DATASET','PIPELINE')
        AND c.current_version=checkpoint.catalog_version AND c.current_version<2147483647
        AND doc.document->>'source'='BEAM'
        AND (NOT checkpoint.source_payload ? 'access'
             OR checkpoint.source_payload->'access'=jsonb_build_object('owner',own.owner_user_id,'shares',access.shares))
),
datasets AS (
    SELECT v.*,v.document->'definition' AS original,
        CASE WHEN v.access_mode='DIRECT' THEN 'NATIVE_DIRECT_DATASET' ELSE 'NATIVE_STORED_DATASET' END AS target_status
    FROM verified v
    WHERE v.object_type='DATASET' AND v.document->>'definition_state'='CATALOG_SNAPSHOT_NOT_FULL_DEFINITION'
        AND ((v.source_kind='RELATION' AND v.connector_type IN ('sqlserver','postgresql'))
             OR (v.source_kind='COLLECTION' AND v.connector_type='typesense' AND v.access_mode='DIRECT'))
),
pipeline_versions AS (
    SELECT v.object_type,v.object_id,v.source_version,v.fingerprint,'NATIVE_DRAFT'::text AS target_status,
        v.access_reverified,v.source_version+1 AS version,v.source_version AS beam_version,
        v.document->'definition' AS definition,v.source_payload->>'native_graph'='SUPPORTED_GRAPH' AS executable
    FROM verified v
    WHERE v.object_type='PIPELINE' AND v.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
        AND v.source_payload->>'source_version'=v.source_version::text
        AND v.source_payload->>'native_graph' IN ('SUPPORTED_GRAPH','DRAFT')
    UNION ALL
    SELECT v.object_type,v.object_id,v.source_version,v.fingerprint,'NATIVE_DRAFT',
        v.access_reverified,history.key::integer,history.key::integer,history.value,
        coalesce(v.source_payload->'supported_pinned_versions' @> jsonb_build_array(history.key),false)
    FROM verified v
    CROSS JOIN LATERAL jsonb_each(coalesce(v.source_payload->'pinned_revisions','{}')) AS history
    WHERE v.object_type='PIPELINE' AND v.document->>'definition_state'='CURRENT_DEFINITION_NOT_HISTORY'
        AND v.source_payload->>'source_version'=v.source_version::text
        AND v.source_payload->>'native_graph' IN ('SUPPORTED_GRAPH','DRAFT')
        AND CASE WHEN history.key ~ '^[1-9][0-9]{0,8}$' THEN history.key::integer < v.source_version ELSE false END
)
SELECT d.object_type,d.object_id,d.source_version,d.fingerprint,d.target_status,d.access_reverified,
    jsonb_build_object((d.source_version+1)::text,
        jsonb_build_object('source','POSTGRES_NATIVE','source_version',d.source_version+1,
            'beam_source_version',d.source_version,'description',coalesce(d.source_payload->>'description',''),
            'definition_state',CASE WHEN d.access_mode='DIRECT' THEN 'NATIVE_DIRECT_SOURCE' ELSE 'NATIVE_STORED_INGEST' END)
        || CASE WHEN d.access_mode='STORED' THEN jsonb_build_object('definition',jsonb_build_object(
            'nodes','[
                {"id":"input","type":"pipeline","position":{"x":0,"y":0},"data":{"label":"Input Dataset"}},
                {"id":"output","type":"pipeline","position":{"x":300,"y":0},"data":{"label":"Output Dataset"}}
            ]'::jsonb,'edges','[{"id":"edge","source":"input","target":"output"}]'::jsonb,'graph',jsonb_build_object(
                'sources',jsonb_build_array(jsonb_build_object('id','input','kind','dataset','dataset_id',d.object_id)),
                'nodes','[]'::jsonb,'outputs',jsonb_build_array(jsonb_build_object(
                    'id','output','name',d.object_name,'input','{"node":"input","port":"main"}'::jsonb)))))
        ELSE '{}'::jsonb END) AS revisions
FROM datasets d
WHERE lower(d.original->>'dataset_id')=d.object_id::text AND lower(d.original->>'connection_id')=d.connection_id::text
    AND d.original->>'access_mode'=d.access_mode AND d.original->>'source_schema'=d.source_schema
    AND d.original->>'source_name'=d.source_name AND d.original->>'source_type'=d.source_type
UNION ALL
SELECT p.object_type,p.object_id,p.source_version,p.fingerprint,p.target_status,p.access_reverified,
    jsonb_object_agg(p.version::text,jsonb_build_object('source','POSTGRES_NATIVE','source_version',p.version,
        'beam_source_version',p.beam_version,'definition_state',
        CASE WHEN p.executable THEN 'NATIVE_EXECUTABLE' ELSE 'NATIVE_DRAFT' END,
        'definition',p.definition))
FROM pipeline_versions p
GROUP BY p.object_type,p.object_id,p.source_version,p.fingerprint,p.target_status,p.access_reverified;

CREATE FUNCTION ca_studio.c1_stage_beam_native_candidates()
RETURNS bigint LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $stage$
    WITH updated AS (
        INSERT INTO ca_studio.beam_native_candidate(object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions)
        SELECT object_type,object_id,source_version,fingerprint,target_status,access_reverified,revisions
        FROM ca_studio.beam_native_candidate_source
        ON CONFLICT (object_type,object_id) DO UPDATE
            SET source_version=excluded.source_version,fingerprint=excluded.fingerprint,
                target_status=excluded.target_status,access_reverified=excluded.access_reverified,revisions=excluded.revisions,staged_at=clock_timestamp()
        WHERE (beam_native_candidate.source_version,beam_native_candidate.fingerprint,
               beam_native_candidate.target_status,beam_native_candidate.access_reverified,beam_native_candidate.revisions)
            IS DISTINCT FROM (excluded.source_version,excluded.fingerprint,excluded.target_status,excluded.access_reverified,excluded.revisions)
        RETURNING object_type,object_id
    ), audited AS (
        INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
        SELECT 'STAGE_NATIVE_RUNTIME',object_type,object_id,'PREPARED' FROM updated
        RETURNING 1
    )
    SELECT count(*) FROM audited;
$stage$;

REVOKE ALL ON ca_studio.beam_native_candidate,ca_studio.beam_native_candidate_source
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
REVOKE ALL ON FUNCTION ca_studio.c1_stage_beam_native_candidates()
    FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
