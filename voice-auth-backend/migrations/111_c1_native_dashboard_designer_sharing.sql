-- Extend existing native sharing to dashboard drafts. Viewer access remains
-- publication-only; editors can open/update drafts but only owners may archive.
BEGIN;
DO $migration$
DECLARE
  sharing text;
  draft text;
  old_kind constant text := $old$p_kind NOT IN ('CONNECTION','DATASET','PIPELINE')$old$;
  new_kind constant text := $new$p_kind NOT IN ('CONNECTION','DATASET','PIPELINE','DASHBOARD')$new$;
  old_guard constant text := $old$OR (p_kind='CONNECTION' AND NOT EXISTS ($old$;
  new_guard constant text := $new$OR (p_kind='DASHBOARD' AND item->>'object_status' IS DISTINCT FROM 'NATIVE_DASHBOARD')
        OR (p_kind='CONNECTION' AND NOT EXISTS ($new$;
  old_owner constant text := $old$JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(c.object_type,c.object_id) AND o.owner_user_id=p_actor$old$;
  new_owner constant text := $new$JOIN ca_studio.object_owner o ON (o.object_type,o.object_id)=(c.object_type,c.object_id) AND visible->>'effective_role' IN ('OWNER','EDITOR')$new$;
  old_role constant text := $old$IF coalesce(v_role,'')<>'OWNER' THEN RETURN v_denied; END IF;$old$;
  new_role constant text := $new$IF coalesce(v_role,'') NOT IN ('OWNER','EDITOR') OR (v_action='ARCHIVE' AND v_role<>'OWNER') THEN RETURN v_denied; END IF;$new$;
  old_list constant text := $old$'access_level',30,'created_at',c.created_at$old$;
  new_list constant text := $new$'access_level',CASE WHEN visible->>'effective_role'='OWNER' THEN 30 ELSE 20 END,'created_at',c.created_at$new$;
  old_get constant text := $old$'access_level',30,'document',v_doc$old$;
  new_get constant text := $new$'access_level',CASE WHEN v_role='OWNER' THEN 30 ELSE 20 END,'document',v_doc$new$;
BEGIN
  SELECT pg_get_functiondef('ca_studio.c1_native_source_sharing(uuid,text,uuid,bigint,uuid,text,text)'::regprocedure) INTO sharing;
  IF strpos(sharing,new_kind)=0 THEN
    IF strpos(sharing,old_kind)=0 OR strpos(sharing,old_guard)=0 THEN RAISE EXCEPTION 'Unexpected source sharing baseline'; END IF;
    EXECUTE replace(replace(sharing,old_kind,new_kind),old_guard,new_guard);
  ELSIF strpos(sharing,new_guard)=0 THEN RAISE EXCEPTION 'Incomplete dashboard sharing'; END IF;
  SELECT pg_get_functiondef('ca_studio.c1_native_dashboard_draft(uuid,uuid,bigint,uuid,text,text)'::regprocedure) INTO draft;
  IF strpos(draft,new_role)=0 THEN
    IF strpos(draft,old_owner)=0 OR strpos(draft,old_role)=0 OR strpos(draft,old_list)=0 OR strpos(draft,old_get)=0 THEN RAISE EXCEPTION 'Unexpected dashboard draft baseline'; END IF;
    EXECUTE replace(replace(replace(replace(draft,old_owner,new_owner),old_role,new_role),old_list,new_list),old_get,new_get);
  ELSIF strpos(draft,new_owner)=0 OR strpos(draft,new_list)=0 OR strpos(draft,new_get)=0 THEN RAISE EXCEPTION 'Incomplete dashboard draft sharing'; END IF;
END
$migration$;
COMMIT;
