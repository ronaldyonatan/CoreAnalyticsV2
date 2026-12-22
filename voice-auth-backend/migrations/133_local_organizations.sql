-- Docker Desktop only. These identities must never confer legacy Studio access.
BEGIN;
CREATE SCHEMA IF NOT EXISTS ca_saas;
REVOKE ALL ON SCHEMA ca_saas FROM PUBLIC;
GRANT USAGE ON SCHEMA ca_saas TO coreanalytics_app;

CREATE TABLE IF NOT EXISTS ca_saas.account (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL UNIQUE CHECK (email=lower(btrim(email))),
 full_name text NOT NULL,
 password_hash text NOT NULL,
 failures int NOT NULL DEFAULT 0,
 locked_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ca_saas.organization (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 name text NOT NULL,
 settings jsonb NOT NULL,
 modules text[] NOT NULL CHECK (cardinality(modules)>0),
 logo text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ca_saas.membership (
 account_id uuid REFERENCES ca_saas.account ON DELETE CASCADE,
 org_id uuid REFERENCES ca_saas.organization ON DELETE CASCADE,
 role text NOT NULL CHECK (role IN ('Owner','Admin','Executive','Member','Analyst','Guest')),
 joined_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (account_id, org_id)
);
CREATE INDEX IF NOT EXISTS membership_organization ON ca_saas.membership(org_id);
CREATE TABLE IF NOT EXISTS ca_saas.login_session (
 digest bytea PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES ca_saas.account ON DELETE CASCADE,
 org_id uuid,
 FOREIGN KEY (account_id, org_id) REFERENCES ca_saas.membership ON DELETE CASCADE,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '8 hours'
);
CREATE INDEX IF NOT EXISTS login_expiration ON ca_saas.login_session(expires_at);
CREATE TABLE IF NOT EXISTS ca_saas.invitation (
 org_id uuid REFERENCES ca_saas.organization ON DELETE CASCADE,
 email text NOT NULL,
 role text NOT NULL CHECK (role IN ('Admin','Executive','Member','Analyst','Guest')),
 digest bytea UNIQUE NOT NULL,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY (org_id,email)
);
CREATE TABLE IF NOT EXISTS ca_saas.access_request (
 org_id uuid REFERENCES ca_saas.organization ON DELETE CASCADE,
 account_id uuid REFERENCES ca_saas.account ON DELETE CASCADE,
 requested_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,account_id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA ca_saas FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON ca_saas.account,ca_saas.organization,ca_saas.membership TO coreanalytics_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ca_saas.login_session,ca_saas.invitation,ca_saas.access_request TO coreanalytics_app;
COMMIT;
