-- Run inside a transaction. Do not infer administrator rights from a group name.
SELECT pg_advisory_xact_lock(130014, 1);
DO $catalog$
DECLARE
    studio uuid;
    entry record;
    new_menu uuid;
BEGIN
    SELECT menu_id INTO STRICT studio FROM ca_identity.menu
    WHERE menu_code='DATA_STUDIO' AND route_key IS NULL AND is_active;
    IF NOT EXISTS (SELECT FROM ca_identity.menu WHERE menu_code='DATA_STUDIO_CONNECTIONS'
        AND parent_menu_id=studio AND route_key='data_studio' AND is_active)
    THEN RAISE EXCEPTION 'Expected the original Data Studio entry'; END IF;

    INSERT INTO ca_identity.menu(menu_id,menu_code,menu_name,sort_order,is_active)
    VALUES (gen_random_uuid(),'LOBBY','Lobby',1,true),
           (gen_random_uuid(),'ENTERPRISE_ARCHITECTURE','Enterprise Architecture',40,true)
    ON CONFLICT (lower(menu_code)) DO NOTHING;

    -- Keep Connections and the original Dashboard Manager IDs, routes and grants intact.
    -- Only seed *new* rows. Reapplying the migration must not undo later revocations.
    FOR entry IN SELECT * FROM (VALUES
        ('LOBBY','DASHBOARDS','Dashboards','dashboards',10),
        ('LOBBY','MY_ACCOUNT','My Account','my_account',20),
        ('DATA_STUDIO','DATA_STUDIO_DATASETS','Datasets','studio_datasets',20),
        ('DATA_STUDIO','DATA_STUDIO_PIPELINES','ETL & Pipelines','studio_pipelines',30),
        ('DATA_STUDIO','DATA_STUDIO_FORENSICS','Data Forensics','studio_forensics',40),
        ('DATA_STUDIO','DATA_STUDIO_CHARTS','Chart Library','studio_charts',50),
        ('DATA_STUDIO','DATA_STUDIO_DESIGNER','Dashboard Designer','studio_designer',60),
        ('DATA_STUDIO','DATA_STUDIO_SCHEDULER','Scheduler','studio_scheduler',70),
        ('ENTERPRISE_ARCHITECTURE','EA_RENSTRA','Renstra 5 Tahun','ea_renstra',10),
        ('ENTERPRISE_ARCHITECTURE','EA_KPI','Corporate KPI','ea_kpi',20),
        ('ENTERPRISE_ARCHITECTURE','EA_ANNUAL','Annual RKAT','ea_annual',30),
        ('ENTERPRISE_ARCHITECTURE','EA_PROJECT_MANAGEMENT','Project Management','ea_project_management',40)
    ) AS menus(parent,code,label,route,position)
    LOOP
        INSERT INTO ca_identity.menu(menu_id,menu_code,menu_name,parent_menu_id,route_key,sort_order,is_active)
        SELECT gen_random_uuid(),entry.code,entry.label,p.menu_id,entry.route,entry.position,true
        FROM ca_identity.menu p WHERE p.menu_code=entry.parent AND p.is_active
        ON CONFLICT (lower(menu_code)) DO NOTHING RETURNING menu_id INTO new_menu;
        IF NOT EXISTS (SELECT FROM ca_identity.menu m JOIN ca_identity.menu p ON p.menu_id=m.parent_menu_id
            WHERE m.menu_code=entry.code AND m.route_key=entry.route AND p.menu_code=entry.parent
              AND m.is_active AND p.is_active)
           OR (SELECT count(*) FROM ca_identity.menu WHERE route_key=entry.route) <> 1
        THEN RAISE EXCEPTION 'Conflicting menu %',entry.code; END IF;
        CONTINUE WHEN new_menu IS NULL;
        INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_create,can_edit,can_delete,created_by)
        SELECT g.group_id,new_menu,true,false,false,false,'menu-catalog-125'
        FROM ca_identity.user_group g
        WHERE entry.code='MY_ACCOUNT'
           OR ((entry.parent='DATA_STUDIO' OR entry.code='DASHBOARDS') AND EXISTS (
               SELECT FROM ca_identity.group_menu_access a JOIN ca_identity.menu m USING(menu_id)
               WHERE a.group_id=g.group_id AND a.can_view AND m.menu_code='DATA_STUDIO_CONNECTIONS'))
           OR (entry.parent='ENTERPRISE_ARCHITECTURE' AND EXISTS (
               SELECT FROM ca_identity.user_group_member gm JOIN ca_ea.workspace_member w USING(user_id)
               WHERE gm.group_id=g.group_id));
    END LOOP;
END $catalog$;

-- Native stored-data RPCs also require the non-routable DATA_STUDIO parent.
-- Maintain it on explicit menu changes, never by granting Connections or edit rights.
CREATE OR REPLACE FUNCTION ca_identity.sync_studio_menu_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $sync$
DECLARE
    studio uuid;
    target uuid := coalesce(NEW.group_id,OLD.group_id);
BEGIN
    SELECT menu_id INTO studio FROM ca_identity.menu WHERE menu_code='DATA_STUDIO';
    IF NOT EXISTS (SELECT FROM ca_identity.menu WHERE menu_id=coalesce(NEW.menu_id,OLD.menu_id)
                   AND (parent_menu_id=studio OR menu_code='DASHBOARDS'))
    THEN RETURN NULL; END IF;
    IF EXISTS (SELECT FROM ca_identity.group_menu_access a JOIN ca_identity.menu m USING(menu_id)
               WHERE a.group_id=target AND a.can_view AND m.is_active
                 AND (m.parent_menu_id=studio OR m.menu_code='DASHBOARDS'))
    THEN
        -- Removing a child must never grant a previously absent parent.
        IF TG_OP='DELETE' OR NOT NEW.can_view THEN RETURN NULL; END IF;
        INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_create,can_edit,can_delete,created_by)
        VALUES(target,studio,true,false,false,false,coalesce(NEW.updated_by,NEW.created_by,OLD.created_by))
        ON CONFLICT (group_id,menu_id) DO UPDATE SET can_view=true,can_create=false,can_edit=false,can_delete=false
        WHERE NOT group_menu_access.can_view;
    ELSE
        DELETE FROM ca_identity.group_menu_access WHERE group_id=target AND menu_id=studio AND can_view;
    END IF;
    RETURN NULL;
END $sync$;
REVOKE ALL ON FUNCTION ca_identity.sync_studio_menu_parent() FROM PUBLIC;
CREATE OR REPLACE TRIGGER sync_studio_menu_parent
AFTER INSERT OR UPDATE OF can_view OR DELETE ON ca_identity.group_menu_access
FOR EACH ROW EXECUTE FUNCTION ca_identity.sync_studio_menu_parent();
