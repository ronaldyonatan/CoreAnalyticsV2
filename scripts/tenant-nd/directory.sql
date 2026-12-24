-- Only in the new, dedicated PostgreSQL instance. No native grants or users are changed.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA nd;
CREATE TABLE nd.installation (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 tenant uuid NOT NULL UNIQUE, slot uuid NOT NULL UNIQUE,
 source_admin uuid NOT NULL UNIQUE,
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE nd.person (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text UNIQUE NOT NULL CHECK (email=lower(email) AND email ~ '^[a-z0-9._+-]+@jec[.]co[.]id$'),
 name text NOT NULL, role text NOT NULL CHECK (role IN ('Member','Guest','Executive','Analyst')),
 enabled boolean NOT NULL DEFAULT true,
 credential text NOT NULL, initial_until timestamptz, failures integer NOT NULL DEFAULT 0, locked_until timestamptz
);
CREATE TABLE nd.team (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE NOT NULL,
 revision int NOT NULL DEFAULT 1, routes text[] NOT NULL
);
CREATE TABLE nd.assignment (
 team uuid REFERENCES nd.team ON DELETE CASCADE,
 person uuid REFERENCES nd.person, PRIMARY KEY(team,person)
);
CREATE TABLE nd.ticket (
 digest bytea PRIMARY KEY, person uuid NOT NULL REFERENCES nd.person, expires timestamptz NOT NULL
);
CREATE TABLE nd.activity (
 happened timestamptz NOT NULL DEFAULT now(), actor uuid NOT NULL, action text NOT NULL, subject uuid
);
GRANT USAGE ON SCHEMA nd TO studio_directory;
GRANT SELECT ON nd.installation TO studio_directory;
GRANT SELECT, INSERT, UPDATE ON nd.person TO studio_directory;
GRANT SELECT, INSERT, UPDATE, DELETE ON nd.team, nd.assignment, nd.ticket TO studio_directory;
GRANT INSERT ON nd.activity TO studio_directory;

