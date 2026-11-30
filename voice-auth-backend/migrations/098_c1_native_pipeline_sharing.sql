-- Preserve existing ACL, grants and function owner. Requires migration 097.
BEGIN;
DO $migration$
DECLARE
    definition text;
    old_kind constant text := $old$p_kind NOT IN ('CONNECTION','DATASET')$old$;
    new_kind constant text := $new$p_kind NOT IN ('CONNECTION','DATASET','PIPELINE')$new$;
    old_guard constant text := $old$OR (p_kind='CONNECTION' AND NOT EXISTS ($old$;
    new_guard constant text := $new$OR (p_kind='PIPELINE' AND item->>'object_status' IS DISTINCT FROM 'NATIVE_DRAFT')
        OR (p_kind='CONNECTION' AND NOT EXISTS ($new$;
BEGIN
    SELECT pg_get_functiondef('ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'::regprocedure) INTO definition;
    IF strpos(definition, $$'NATIVE_DIRECT_DATASET','NATIVE_STORED_DATASET'$$)=0 THEN
        RAISE EXCEPTION 'Migration 097 sharing baseline missing';
    END IF;
    IF strpos(definition,new_kind)>0 AND strpos(definition,new_guard)>0 THEN
        RETURN;
    END IF;
    IF strpos(definition,old_kind)=0 OR strpos(definition,old_guard)=0 OR strpos(definition,new_kind)>0 THEN
        RAISE EXCEPTION 'Unexpected source sharing function; no changes applied';
    END IF;
    EXECUTE replace(replace(definition,old_kind,new_kind),old_guard,new_guard);
END
$migration$;
COMMIT;
