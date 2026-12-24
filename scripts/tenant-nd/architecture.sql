-- Dedicated PT database only. Called inside a transaction after checking the binding.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '15s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM nd.installation JOIN public.studio_binding USING(tenant) WHERE active)
     OR EXISTS (SELECT FROM ca_identity.menu WHERE route_key LIKE 'ea_%')
     OR EXISTS (SELECT FROM nd.team WHERE routes && ARRAY['Enterprise Architecture','Usage Dashboard'])
     OR EXISTS (SELECT FROM pg_namespace WHERE nspname='ca_ea') THEN
    RAISE EXCEPTION 'Unexpected PT database or EA already installed';
  END IF;
END $guard$;

-- One permission covers the whole shared EA document, including projects.
-- No copy of the native workspace, memberships, mail queue or presentation assets.
INSERT INTO ca_identity.menu(menu_code,menu_name,route_key)
VALUES ('ND_EA','Enterprise Architecture','ea_project_management');

CREATE SCHEMA ca_ea;
REVOKE ALL ON SCHEMA ca_ea FROM PUBLIC;
GRANT USAGE ON SCHEMA ca_ea TO coreanalytics_app;
CREATE VIEW ca_ea.workspace_member WITH (security_barrier=true) AS
 SELECT u.user_id, true AS can_edit
 FROM ca_identity.user_account u
 WHERE u.is_active AND EXISTS (
   SELECT FROM ca_identity.user_group_member gm
   JOIN ca_identity.user_group g ON gm.group_id=g.group_id AND g.is_active
   JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id AND a.can_view AND a.can_edit
   JOIN ca_identity.menu m ON m.menu_id=a.menu_id AND m.is_active AND m.route_key='ea_project_management'
   WHERE gm.user_id=u.user_id);
GRANT SELECT ON ca_ea.workspace_member TO coreanalytics_app;

CREATE TABLE ca_ea.workspace (
    id text PRIMARY KEY CHECK (id='enterprise'),
    revision integer NOT NULL CHECK (revision>0),
    state jsonb NOT NULL CHECK (jsonb_typeof(state)='object'),
    updated_by uuid REFERENCES ca_identity.user_account(user_id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (NOT jsonb_path_exists(state,'$.projectWorkspaces.*.records[*] ? (@.inviteOnCreate == true || @.presentationDeck != null)'))
);
CREATE TABLE ca_ea.task_file (
    id uuid PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES ca_ea.workspace(id) ON DELETE CASCADE,
    project_id text NOT NULL,
    task_id text NOT NULL,
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 180),
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 10485760),
    uploaded_by uuid REFERENCES ca_identity.user_account(user_id) ON DELETE SET NULL,
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT, UPDATE ON ca_ea.workspace TO coreanalytics_app;
GRANT SELECT, INSERT, DELETE ON ca_ea.task_file TO coreanalytics_app;

-- The directory role can see counts, never EA content, job payloads or object names.
CREATE VIEW nd.usage_summary WITH (security_barrier=true) AS
 SELECT
   pg_database_size(current_database()) AS database_bytes,
   (SELECT jsonb_object_agg(kind,n) FROM
     (SELECT object_type AS kind,count(*) n FROM ca_studio.object_catalog
        WHERE object_status NOT LIKE '%ARCHIVED' AND object_status NOT LIKE '%DELETED' GROUP BY object_type) c) AS objects,
   (SELECT jsonb_object_agg(status,n) FROM
     (SELECT run_status AS status,count(*) n FROM ca_studio.job_run
        WHERE submitted_at>=now()-interval '24 hours' GROUP BY run_status) j) AS jobs,
   (SELECT updated_at FROM ca_ea.workspace WHERE id='enterprise') AS ea_updated;
CREATE VIEW nd.usage_opens WITH (security_barrier=true) AS
 SELECT (a.happened AT TIME ZONE 'Asia/Jakarta')::date AS day,
        count(*) AS opens, count(DISTINCT a.actor) AS people
 FROM nd.activity a JOIN nd.person p ON p.id=a.actor
 WHERE action='open' AND happened>=now()-interval '30 days'
 GROUP BY 1;
CREATE INDEX nd_activity_open_time ON nd.activity(happened) WHERE action='open';
GRANT SELECT ON nd.usage_summary,nd.usage_opens TO studio_directory;

-- The Studio bridge purges expired short-lived sessions before issuing the next
-- one. Preserve expired rows referenced by audit records without losing the link.
CREATE INDEX nd_activity_session ON ca_identity.activity_event(session_id) WHERE session_id IS NOT NULL;
CREATE INDEX nd_login_session ON ca_identity.login_event(session_id) WHERE session_id IS NOT NULL;
CREATE FUNCTION nd.keep_audited_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS (SELECT FROM ca_identity.activity_event WHERE session_id=OLD.session_id)
       OR EXISTS (SELECT FROM ca_identity.login_event WHERE session_id=OLD.session_id)
    THEN RETURN NULL; END IF;
    RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION nd.keep_audited_session() FROM PUBLIC;
CREATE TRIGGER nd_keep_audited_session BEFORE DELETE ON ca_identity.user_session
FOR EACH ROW WHEN (current_user='studio_directory') EXECUTE FUNCTION nd.keep_audited_session();
