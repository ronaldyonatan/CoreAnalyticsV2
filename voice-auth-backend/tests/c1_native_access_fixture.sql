CREATE ROLE coreanalytics_app;
CREATE SCHEMA ca_identity;
CREATE TABLE ca_identity.user_account (user_id uuid PRIMARY KEY, is_active boolean, is_locked boolean);
CREATE TABLE ca_identity.user_group (group_id uuid PRIMARY KEY, is_active boolean);
CREATE TABLE ca_identity.user_group_member (user_id uuid, group_id uuid);
CREATE TABLE ca_identity.group_menu_access (group_id uuid, menu_id uuid, can_view boolean);
CREATE TABLE ca_identity.menu (menu_id uuid, menu_code text, is_active boolean);
