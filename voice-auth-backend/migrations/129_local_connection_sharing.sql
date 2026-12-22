-- Menu 125 retains the Connections route on a child of Data Studio.
-- Keep the existing object grants, signatures and checks for all other kinds.
BEGIN;
DO $migration$
DECLARE
    preview text := pg_get_functiondef('ca_studio.c1_native_preview_read(uuid,text,uuid,bigint,uuid,text)'::regprocedure);
    connections text := pg_get_functiondef('ca_studio.c1_native_connections(uuid,uuid,bigint,uuid,text,text)'::regprocedure);
    old_gate constant text := $old$m.user_id=p_actor AND mn.menu_code='DATA_STUDIO'$old$;
    new_gate constant text := $new$m.user_id=p_actor AND (mn.menu_code='DATA_STUDIO'
        OR (p_kind='CONNECTION' AND mn.menu_code='DATA_STUDIO_CONNECTIONS' AND mn.route_key='data_studio'))$new$;
    old_login constant text := $old$'login_username',m.login_username,$old$;
    new_login constant text := $new$'login_username',CASE WHEN visible->>'effective_role' IN ('OWNER','ADMIN') THEN m.login_username END,$new$;
BEGIN
    IF current_database() <> 'coreanalytics' OR NOT EXISTS (
        SELECT 1 FROM ca_identity.menu WHERE menu_code='DATA_STUDIO_CONNECTIONS' AND route_key='data_studio'
    ) THEN RAISE EXCEPTION 'Expected CoreAnalytics Connections menu'; END IF;

    IF strpos(preview,new_gate)=0 THEN
        IF strpos(preview,old_gate)=0 THEN RAISE EXCEPTION 'Unexpected Studio menu check'; END IF;
        EXECUTE replace(preview,old_gate,new_gate);
    END IF;
    -- Mask only the listing. The credential vault and runtime are unchanged.
    IF strpos(connections,new_login)=0 THEN
        IF strpos(connections,old_login)=0 THEN RAISE EXCEPTION 'Unexpected Connections listing'; END IF;
        EXECUTE replace(connections,old_login,new_login);
    END IF;
END
$migration$;
COMMIT;
