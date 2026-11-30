-- Read-only DB inventory before isolated integration test.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_database() AS db, current_user AS role, version() AS pg_version;
SELECT c.relname AS protected_table,
       pg_get_userbyid(c.relowner) AS owner,
       count(t.oid) FILTER (WHERE NOT t.tgisinternal) AS custom_triggers
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
LEFT JOIN pg_trigger t ON t.tgrelid=c.oid
WHERE n.nspname='ca_identity' AND c.relname IN ('user_group','user_group_member','group_menu_access','menu')
GROUP BY c.relname,c.relowner ORDER BY c.relname;
SELECT name, current_setting(name,true) AS value FROM (VALUES ('default_transaction_isolation'), ('transaction_read_only')) v(name);
ROLLBACK;
