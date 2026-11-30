\set ON_ERROR_STOP on
BEGIN;

DO $seed$
DECLARE
    financial_id uuid;
BEGIN
    SELECT menu_id INTO STRICT financial_id
    FROM ca_identity.menu
    WHERE lower(menu_code) = 'financial' AND is_active;

    INSERT INTO ca_identity.menu (
        menu_code, menu_name, parent_menu_id, route_key, icon_key, sort_order
    ) VALUES (
        'REVENUE_COMPOSITION', 'Revenue Composition', financial_id,
        'revenue_composition', 'layers', 40
    ) ON CONFLICT (lower(menu_code::text)) DO NOTHING;

    IF NOT EXISTS (
        SELECT 1 FROM ca_identity.menu WHERE menu_code = 'REVENUE_COMPOSITION'
          AND route_key = 'revenue_composition' AND parent_menu_id = financial_id AND is_active
    ) THEN
        RAISE EXCEPTION 'Existing Revenue Composition menu conflicts with the expected registration';
    END IF;
END;
$seed$;

COMMIT;
