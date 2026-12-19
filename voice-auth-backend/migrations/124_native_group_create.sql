-- Run inside the release transaction. No direct table write grant to the app.
CREATE OR REPLACE FUNCTION ca_identity.create_access_group(
    p_session_id uuid, p_code text, p_name text, p_description text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $create_group$
DECLARE
    actor_id uuid;
    created_group jsonb;
BEGIN
    -- Serialize with membership and menu writes (106 and 107). Derive the actor
    -- from the live session, never from the group form.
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
        RETURN jsonb_build_object('code', 'GROUP_MANAGEMENT_WRITE_DENIED');
    END IF;

    IF p_code IS NULL OR length(p_code) > 50
       OR p_code COLLATE "C" !~ '^[A-Z0-9]+(_[A-Z0-9]+)*$' THEN
        RETURN jsonb_build_object('code', 'GROUP_CODE_INVALID');
    END IF;
    IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 100 THEN
        RETURN jsonb_build_object('code', 'GROUP_NAME_INVALID');
    END IF;
    IF length(p_description) > 500 THEN
        RETURN jsonb_build_object('code', 'DESCRIPTION_TOO_LONG');
    END IF;

    INSERT INTO ca_identity.user_group (group_code, group_name, description, is_active, created_by)
    VALUES (p_code, btrim(p_name), btrim(p_description), true, actor_id::text)
    ON CONFLICT (lower(group_code)) DO NOTHING
    RETURNING jsonb_build_object(
        'group_id', group_id, 'group_code', group_code, 'group_name', group_name,
        'description', description, 'is_active', is_active,
        'created_at', created_at, 'updated_at', updated_at
    ) INTO created_group;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('code', 'GROUP_CODE_EXISTS');
    END IF;

    INSERT INTO ca_identity.activity_event (
        user_id, session_id, activity_type, module, action, http_method, metadata
    ) VALUES (
        actor_id, p_session_id, 'MANAGEMENT', 'GROUP_MANAGEMENT', 'CREATE_GROUP', 'POST',
        jsonb_build_object('target_group_id', created_group->>'group_id')::text
    );
    RETURN jsonb_build_object('code', 'GROUP_CREATED', 'group', created_group);
END;
$create_group$;

REVOKE ALL ON FUNCTION ca_identity.create_access_group(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_identity.create_access_group(uuid, text, text, text) TO coreanalytics_app;
