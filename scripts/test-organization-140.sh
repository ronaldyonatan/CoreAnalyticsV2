#!/usr/bin/env bash
# Isolated PostgreSQL in memory only, with synthetic accounts.
set -euo pipefail
cd "$(dirname "$0")/.."
local_docker() { docker --context desktop-linux "$@"; }
[[ $(local_docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
cid=$(local_docker run --pull never --rm -d --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_DB=coreanalytics -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16)
trap 'local_docker stop -t 2 "$cid" >/dev/null' EXIT
sql() { local_docker exec -i "$cid" psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d coreanalytics; }
for i in {1..40}; do
  if local_docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
sql <<'SQL'
CREATE ROLE coreanalytics_app LOGIN;
CREATE ROLE coreanalytics_pipeline_worker LOGIN;
CREATE SCHEMA ca_studio;
CREATE TABLE ca_studio.native_release_migration(release text);
INSERT INTO ca_studio.native_release_migration VALUES('1.4.0-132');
CREATE SCHEMA ca_identity;
CREATE TABLE ca_identity.user_account(user_id uuid,username text,is_active boolean,is_locked boolean);
CREATE TABLE ca_identity.user_group_member(user_id uuid,group_id int);
CREATE TABLE ca_identity.user_group(group_id int,is_active boolean,group_code text);
CREATE TABLE ca_identity.group_menu_access(group_id int,menu_id int,can_view boolean,can_edit boolean);
CREATE TABLE ca_identity.menu(menu_id int,menu_code text,is_active boolean);
INSERT INTO ca_identity.user_account VALUES (gen_random_uuid(),'ronald',true,false),(gen_random_uuid(),'other',true,false);
INSERT INTO ca_identity.user_group VALUES(1,true,'ADMIN');
INSERT INTO ca_identity.user_group_member SELECT user_id,1 FROM ca_identity.user_account;
INSERT INTO ca_identity.menu VALUES(1,'USER_MANAGEMENT',true),(2,'GROUP_MANAGEMENT',true);
INSERT INTO ca_identity.group_menu_access VALUES(1,1,true,true),(1,2,true,true);
SQL
migration=scripts/organization-140.sql
sed 's/^COMMIT;$/ROLLBACK;/' "$migration" | sql
[[ $(echo "SELECT to_regnamespace('ca_saas') IS NULL" | sql) == t ]]
sql < "$migration"
sql < "$migration"
check() {
  sql <<'SQL'
SELECT user_id AS actor FROM ca_identity.user_account WHERE username='ronald' \gset
SELECT user_id AS other FROM ca_identity.user_account WHERE username='other' \gset
SET SESSION AUTHORIZATION coreanalytics_app;
SELECT jsonb_array_length(ca_saas.native_admin_organizations(:'actor')),jsonb_array_length(ca_saas.native_admin_organizations(:'other'));
SQL
}
[[ $(check) == '1|0' ]]
[[ $(echo "SELECT count(*) FROM ca_saas.organization" | sql) == 1 ]]
[[ $(echo "SELECT count(*) FROM ca_identity.user_account" | sql) == 2 ]]
[[ $(echo "SELECT count(*) FROM pg_tables WHERE schemaname LIKE 'ca_tenant_%' AND tablename<>'tenant_info'" | sql) == 0 ]]
echo "UPDATE ca_identity.user_account SET is_locked=true WHERE username='ronald'" | sql
[[ $(check) == '0|0' ]]
echo "UPDATE ca_identity.user_account SET is_locked=false; UPDATE ca_saas.native_internal_grant SET revoked_at=now()" | sql
[[ $(check) == '0|0' ]]
if sql < "$migration" 2>/dev/null; then exit 1; fi
[[ $(check) == '0|0' ]]
echo 'PASS empty tenant, rollback, replay, unrelated admin, lockout and revocation'
