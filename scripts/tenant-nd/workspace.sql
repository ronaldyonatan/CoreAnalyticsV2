-- Apply only inside a transaction on the bound, dedicated PT database.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '15s';
DO $guard$
DECLARE obsolete name;
BEGIN
 IF NOT EXISTS (SELECT FROM nd.installation JOIN public.studio_binding USING(tenant) WHERE active)
    OR EXISTS (SELECT FROM nd.team WHERE routes && ARRAY['Workspace','Presentation Designer','Meeting Presentation','Email Invitations','External Guests'])
    OR to_regclass('ca_ea.meeting_invitation') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected PT binding or previous workspace installation';
 END IF;
 SELECT conname INTO STRICT obsolete FROM pg_constraint
   WHERE conrelid='ca_ea.workspace'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%inviteOnCreate%presentationDeck%';
 EXECUTE format('ALTER TABLE ca_ea.workspace DROP CONSTRAINT %I',obsolete);
 PERFORM filter_settings FROM ca_studio.presentation_revision WHERE false;
END $guard$;

CREATE TABLE nd.feature_policy (
 tenant uuid PRIMARY KEY REFERENCES nd.installation(tenant),
 revision int NOT NULL DEFAULT 1, disabled text[] NOT NULL DEFAULT '{}'
);
INSERT INTO nd.feature_policy(tenant) SELECT tenant FROM nd.installation WHERE active;
CREATE TABLE nd.feature_history (
 tenant uuid NOT NULL REFERENCES nd.installation(tenant), revision int NOT NULL,
 actor uuid NOT NULL, disabled text[] NOT NULL, happened timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant,revision)
);
GRANT SELECT, UPDATE(revision,disabled) ON nd.feature_policy TO studio_directory;
GRANT INSERT ON nd.feature_history TO studio_directory;

CREATE TABLE ca_ea.meeting_invitation (
 meeting_id text NOT NULL, project_id text NOT NULL, recipient text NOT NULL,
 payload jsonb NOT NULL, sender uuid NOT NULL, internal_sender boolean NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), claimed_at timestamptz, sent_at timestamptz,
 error_code text, PRIMARY KEY(meeting_id,recipient)
);
CREATE INDEX nd_mail_pending ON ca_ea.meeting_invitation(created_at) WHERE state='pending';
GRANT SELECT, INSERT ON ca_ea.meeting_invitation TO coreanalytics_app;

-- The mailer gets only the invitation, never a workspace, account or deck.
CREATE ROLE nd_mailer NOLOGIN;
GRANT USAGE ON SCHEMA ca_ea TO nd_mailer;
GRANT SELECT(meeting_id,recipient,state,created_at,claimed_at),
 UPDATE(state,error_code,claimed_at,sent_at) ON ca_ea.meeting_invitation TO nd_mailer;
CREATE VIEW ca_ea.dispatchable WITH (security_barrier=true) AS
 SELECT q.meeting_id,q.recipient,q.payload
 FROM ca_ea.meeting_invitation q
 JOIN nd.installation i ON i.active
 JOIN public.studio_binding b ON b.tenant=i.tenant
 JOIN nd.feature_policy f ON f.tenant=i.tenant
 JOIN ca_ea.workspace w ON w.id='enterprise'
 CROSS JOIN LATERAL (SELECT ARRAY['Enterprise Architecture','Email Invitations'] ||
   CASE WHEN split_part(q.recipient,'@',2)='jec.co.id' THEN '{}'::text[] ELSE ARRAY['External Guests'] END AS needed) perms
 WHERE q.state='sending' AND NOT (perms.needed && f.disabled)
 AND (q.internal_sender OR perms.needed <@ ARRAY(
      SELECT unnest(t.routes) FROM nd.person p JOIN nd.assignment a ON p.id=a.person
      JOIN nd.team t ON t.id=a.team WHERE p.id=q.sender AND p.enabled AND p.initial_until IS NULL))
 AND EXISTS (SELECT FROM jsonb_array_elements(w.state#>ARRAY['projectWorkspaces',q.project_id,'records']) rec
    WHERE rec->>'id'=q.meeting_id AND rec->>'kind'='meeting' AND rec->'inviteOnCreate'='true'::jsonb
      AND NOT EXISTS (SELECT FROM unnest(ARRAY['title','date','startTime','endTime','room','meetingUrl','owner']) k
                      WHERE rec->>k IS DISTINCT FROM q.payload->'meeting'->>k)
      AND EXISTS (SELECT FROM jsonb_array_elements(rec->'invitees') invited
                  WHERE lower(trim(invited->>'email'))=q.recipient));
GRANT SELECT ON ca_ea.dispatchable TO nd_mailer;
