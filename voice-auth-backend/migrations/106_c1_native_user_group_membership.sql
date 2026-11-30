\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION ca_identity.save_user_group_memberships(
    p_session_id uuid, p_target_id uuid, p_group_ids uuid[]
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $save$
DECLARE
    actor_id uuid;
BEGIN
    IF p_group_ids IS NULL OR array_position(p_group_ids, NULL::uuid) IS NOT NULL THEN
        RETURN 'INVALID_GROUP_IDS';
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
    ) OR NOT EXISTS (
        SELECT 1 FROM ca_identity.user_group_member gm
        JOIN ca_identity.user_group g ON g.group_id = gm.group_id AND g.is_active
        JOIN ca_identity.group_menu_access a ON a.group_id = g.group_id
        JOIN ca_identity.menu m ON m.menu_id = a.menu_id AND m.is_active
        WHERE gm.user_id = actor_id AND m.menu_code = 'USER_MANAGEMENT' AND a.can_view
    ) THEN
        RETURN 'GROUP_MANAGEMENT_WRITE_DENIED';
    END IF;

    -- Self-modification belongs to a separate administrative workflow.
    IF actor_id = p_target_id THEN
        RETURN 'SELF_GROUP_CHANGE_DENIED';
    END IF;

    PERFORM 1 FROM ca_identity.user_account WHERE user_id = p_target_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN 'USER_NOT_FOUND';
    END IF;

    IF EXISTS (
        SELECT 1 FROM unnest(p_group_ids) AS requested(group_id)
        LEFT JOIN ca_identity.user_group g USING (group_id)
        LEFT JOIN ca_identity.user_group_member existing
            ON existing.user_id = p_target_id AND existing.group_id = requested.group_id
        WHERE g.group_id IS NULL OR (NOT g.is_active AND existing.group_id IS NULL)
    ) THEN
        RETURN 'GROUP_INACTIVE_OR_NOT_FOUND';
    END IF;

    DELETE FROM ca_identity.user_group_member
    WHERE user_id = p_target_id AND NOT (group_id = ANY(p_group_ids));

    INSERT INTO ca_identity.user_group_member (user_id, group_id, created_by)
    SELECT p_target_id, group_id, actor_id::text FROM unnest(p_group_ids) AS selected(group_id)
    ON CONFLICT (user_id, group_id) DO NOTHING;

    INSERT INTO ca_identity.activity_event (
        user_id, session_id, activity_type, module, action, http_method, metadata
    ) VALUES (
        actor_id, p_session_id, 'MANAGEMENT', 'GROUP_MANAGEMENT', 'SAVE_USER_GROUPS', 'PUT',
        jsonb_build_object('target_id', p_target_id, 'group_ids', p_group_ids)::text
    );
    RETURN 'USER_GROUP_SAVED';
END;
$save$;

REVOKE ALL ON FUNCTION ca_identity.save_user_group_memberships(uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_identity.save_user_group_memberships(uuid, uuid, uuid[]) TO coreanalytics_app;

COMMIT;
