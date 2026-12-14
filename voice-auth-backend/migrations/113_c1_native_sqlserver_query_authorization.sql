-- Extend the existing lease-bound stored dataset authorization for native SQL
-- Server query definitions. Execution remains disabled by the worker guard.
-- Fail closed if the baseline function differs from the reviewed version.
DO $migration$
DECLARE
    original text;
    updated text;
    old_fragment text;
    new_fragment text;
BEGIN
    SELECT pg_get_functiondef('ca_studio.c1_pipeline_input_context(uuid,uuid,boolean)'::regprocedure) INTO original;
    IF original IS NULL THEN RAISE EXCEPTION 'Missing native input authorization'; END IF;
    IF strpos(original, $marker$definition.document->'native_sqlserver_query' AS native_sqlserver_query$marker$) > 0 THEN
        RAISE NOTICE 'Native SQL query authorization already installed';
        RETURN;
    END IF;
    updated := original;
    old_fragment := $old$definition.document->>'query_text_digest' AS query_digest
    INTO source$old$;
    new_fragment := $new$definition.document->>'query_text_digest' AS query_digest,
           definition.document->'native_sqlserver_query' AS native_sqlserver_query,
           query.query_text AS native_query_text
    INTO source$new$;
    IF (length(updated)-length(replace(updated,old_fragment,''))) <> length(old_fragment) THEN
        RAISE EXCEPTION 'Unexpected native input authorization select'; END IF;
    updated := replace(updated,old_fragment,new_fragment);
    old_fragment := $old$AND definition.document->'bounded_query'=proof.source_payload->'bounded_query'
            AND definition.document->>'query_text_digest'=proof.source_payload->>'query_text_digest'
            AND proof.source_payload#>'{pdp,active}'='false'::jsonb
            AND proof.source_payload ? 'access'
            AND definition.document->>'query_text_digest'=encode(public.digest(convert_to(query.query_text,'UTF8'),'sha256'),'hex')$old$;
    new_fragment := $new$AND ((definition.document->'native_sqlserver_query'='true'::jsonb
                AND connection.connector_type='sqlserver' AND definition.document->'bounded_query' IS NULL)
              OR (definition.document->'bounded_query'=proof.source_payload->'bounded_query'
                AND definition.document->>'query_text_digest'=proof.source_payload->>'query_text_digest'
                AND proof.source_payload#>'{pdp,active}'='false'::jsonb
                AND proof.source_payload ? 'access'))
            AND definition.document->>'query_text_digest'=encode(public.digest(convert_to(query.query_text,'UTF8'),'sha256'),'hex')$new$;
    IF (length(updated)-length(replace(updated,old_fragment,''))) <> length(old_fragment) THEN
        RAISE EXCEPTION 'Unexpected native input authorization proof'; END IF;
    updated := replace(updated,old_fragment,new_fragment);
    old_fragment := $old$|| CASE WHEN source.source_kind='QUERY' THEN jsonb_build_object('bounded_query',source.bounded_query) ELSE '{}'::jsonb END;$old$;
    new_fragment := $new$|| CASE WHEN source.source_kind='QUERY' AND source.native_sqlserver_query='true'::jsonb
             THEN jsonb_build_object('query_text',source.native_query_text,'query_digest',source.query_digest)
           WHEN source.source_kind='QUERY' THEN jsonb_build_object('bounded_query',source.bounded_query)
           ELSE '{}'::jsonb END;$new$;
    IF (length(updated)-length(replace(updated,old_fragment,''))) <> length(old_fragment) THEN
        RAISE EXCEPTION 'Unexpected native input authorization result'; END IF;
    updated := replace(updated,old_fragment,new_fragment);
    EXECUTE updated;
END
$migration$;
