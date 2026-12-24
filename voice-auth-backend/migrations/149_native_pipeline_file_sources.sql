-- Extend only source-kind checks. File ownership, expiry and schema are
-- resolved by the API and again by the leased worker, never from a client path.
DO $migration$
DECLARE
    fn record;
    body text;
    updated text;
    changed int := 0;
BEGIN
    FOR fn IN
        SELECT oid, proname FROM pg_proc WHERE pronamespace='ca_studio'::regnamespace
        AND proname IN ('c1_native_pipeline_draft','c1_native_pipeline_worker_outputs',
          'c1_pipeline_destination_context','c1_pipeline_direct_sources_ready','c1_pipeline_output_input_context')
    LOOP
        body := pg_get_functiondef(fn.oid);
        IF strpos(body,'/* native-file-v1 */') > 0 THEN
            changed := changed+1;
            CONTINUE;
        END IF;
        updated := replace(body, $a$source->>'kind' NOT IN ('fixed','dataset')$a$,
            $b$/* native-file-v1 */ source->>'kind' NOT IN ('fixed','dataset','file')
            OR (source->>'kind'='file' AND coalesce(source->>'file_source_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')$b$);
        updated := replace(updated,$a$source->>'kind' IS DISTINCT FROM 'fixed'$a$,
            $b$/* native-file-v1 */ source->>'kind' IS DISTINCT FROM 'fixed' AND source->>'kind' IS DISTINCT FROM 'file'$b$);
        updated := replace(updated,$a$->>'kind'='fixed' THEN CONTINUE;$a$,
            $b$->>'kind' IN ('fixed','file') THEN CONTINUE; /* native-file-v1 */$b$);
        IF body=updated THEN RAISE EXCEPTION 'Unknown file input contract for %',fn.proname; END IF;
        EXECUTE updated;
        changed := changed+1;
    END LOOP;
    IF changed<>5 THEN RAISE EXCEPTION 'Expected five native pipeline functions'; END IF;
END
$migration$;
