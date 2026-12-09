BEGIN;
CREATE TABLE IF NOT EXISTS ca_ea.meeting_invitation (
  meeting_id text NOT NULL,
  project_id text NOT NULL,
  recipient text NOT NULL,
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  error_code text,
  PRIMARY KEY (meeting_id, recipient)
);
GRANT SELECT, INSERT, UPDATE ON ca_ea.meeting_invitation TO coreanalytics_app;
COMMIT;
