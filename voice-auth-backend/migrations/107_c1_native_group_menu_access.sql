\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION ca_identity.save_group_menu_access(
    p_session_id uuid, p_group_id uuid, p_menu_ids uuid[]
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $save$
DECLARE
    actor_id uuid;
BEGIN
    IF p_menu_ids IS NULL OR array_position(p_menu_ids, NULL::uuid) IS NOT NULL THEN
        RETURN 'INVALID_MENU_IDS';
    END IF;

    PERFORM pg_advisory_xact_lock(130014, 1);
    SELECT u.user_id INTO actor_id
    FROM ca_identity.user_session s
    JOIN ca_identity.user_account u ON u.user_id = s.user_id
    WHERE s.session_id = p_session_id AND s.revoked_at IS NULL
      AND s.expires_at > (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
      AND u.is_active AND NOT u.is_locked
    FOR NO KEY UPDATE OF u, s;

    IF actor_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM ca_identity.user_group_member gm
        JOIN ca_identity.user_group g ON g.group_id = gm.group_id AND g.is_active
        JOIN ca_identity.group_menu_access a ON a.group_id = g.group_id
        JOIN ca_identity.menu m ON m.menu_id = a.menu_id AND m.is_active
        WHERE gm.user_id = actor_id AND m.menu_code = 'GROUP_MANAGEMENT'
          AND a.can_view AND a.can_edit
    ) THEN
        RETURN 'GROUP_MANAGEMENT_WRITE_DENIED';
    END IF;

    PERFORM 1 FROM ca_identity.user_group WHERE group_id = p_group_id AND is_active FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN 'ACTIVE_GROUP_NOT_FOUND';
    END IF;

    IF EXISTS (
        SELECT 1 FROM unnest(p_menu_ids) AS requested(menu_id)
        LEFT JOIN ca_identity.menu m USING (menu_id)
        LEFT JOIN ca_identity.group_menu_access existing
          ON existing.group_id = p_group_id AND existing.menu_id = requested.menu_id
        WHERE m.menu_id IS NULL OR nullif(btrim(m.route_key), '') IS NULL
           OR (NOT m.is_active AND existing.can_view IS DISTINCT FROM true)
    ) THEN
        RETURN 'MENU_INACTIVE_OR_NOT_FOUND';
    END IF;

    -- Retained grants keep their existing rights. New grants enable viewing alone.
    IF NOT EXISTS (
        SELECT 1 FROM ca_identity.user_group_member gm
        JOIN ca_identity.user_group g ON g.group_id = gm.group_id AND g.is_active
        JOIN ca_identity.group_menu_access a ON a.group_id = g.group_id
        JOIN ca_identity.menu m ON m.menu_id = a.menu_id AND m.is_active
        WHERE gm.user_id = actor_id AND m.menu_code = 'GROUP_MANAGEMENT'
          AND a.can_view AND a.can_edit
          AND (g.group_id <> p_group_id OR nullif(btrim(m.route_key), '') IS NULL
               OR m.menu_id = ANY(p_menu_ids))
    ) THEN
        RETURN 'SELF_GROUP_PERMISSION_REMOVAL_DENIED';
    END IF;

    DELETE FROM ca_identity.group_menu_access a
    USING ca_identity.menu m
    WHERE a.group_id = p_group_id AND a.menu_id = m.menu_id
      AND m.is_active AND a.can_view AND nullif(btrim(m.route_key), '') IS NOT NULL
      AND NOT (a.menu_id = ANY(p_menu_ids));

    INSERT INTO ca_identity.group_menu_access (
        group_id, menu_id, can_view, can_create, can_edit, can_delete, created_by
    )
    SELECT DISTINCT p_group_id, m.menu_id, true, false, false, false, actor_id::text
    FROM ca_identity.menu m
    WHERE m.is_active AND m.menu_id = ANY(p_menu_ids)
    ON CONFLICT (group_id, menu_id) DO UPDATE
    SET can_view = true, can_create = false, can_edit = false, can_delete = false,
        updated_at = clock_timestamp() AT TIME ZONE 'Asia/Jakarta', updated_by = EXCLUDED.created_by
    WHERE NOT group_menu_access.can_view;

    INSERT INTO ca_identity.activity_event (
        user_id, session_id, activity_type, module, action, http_method, metadata
    ) VALUES (
        actor_id, p_session_id, 'MANAGEMENT', 'GROUP_MANAGEMENT', 'SAVE_GROUP_MENUS', 'PUT',
        jsonb_build_object('target_group_id', p_group_id, 'menu_ids', p_menu_ids)::text
    );
    RETURN 'GROUP_MENU_SAVED';
END;
$save$;

REVOKE ALL ON FUNCTION ca_identity.save_group_menu_access(uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_identity.save_group_menu_access(uuid, uuid, uuid[]) TO coreanalytics_app;

COMMIT;
