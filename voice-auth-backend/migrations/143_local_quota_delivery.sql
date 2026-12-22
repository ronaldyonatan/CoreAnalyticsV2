-- Local control plane only. Do not link native user IDs to SaaS accounts.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_saas.quota_channel (
  org_id uuid NOT NULL,
  account_id uuid NOT NULL,
  channel text NOT NULL CHECK(channel IN ('telegram','email')),
  destination text NOT NULL,
  bot_version uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  challenge bytea,
  guesses integer NOT NULL DEFAULT 0,
  verified boolean NOT NULL DEFAULT false,
  seat_level integer NOT NULL DEFAULT 0,
  storage_level integer NOT NULL DEFAULT 0,
  claim uuid,
  claimed_at timestamptz,
  last_at timestamptz,
  outcome text CHECK(outcome IN ('sent','retry','failed','unknown')),
  failures integer NOT NULL DEFAULT 0,
  retry_at timestamptz,
  PRIMARY KEY(org_id,account_id,channel),
  FOREIGN KEY(account_id,org_id) REFERENCES ca_saas.membership(account_id,org_id) ON DELETE CASCADE,
  CHECK ((channel='telegram')=(bot_version IS NOT NULL)),
  CHECK (NOT verified OR challenge IS NULL)
);
-- Throttle challenges across organizations, including disconnect and re-link.
CREATE TABLE IF NOT EXISTS ca_saas.quota_code_limit (
  key_hash bytea PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ca_saas.quota_channel,ca_saas.quota_code_limit FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON ca_saas.quota_channel,ca_saas.quota_code_limit TO coreanalytics_app;

-- A removed owner's old preferences must not come back with a later role change.
CREATE OR REPLACE FUNCTION ca_saas.revoke_quota_channel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  DELETE FROM ca_saas.quota_channel WHERE org_id=OLD.org_id AND account_id=OLD.account_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.revoke_quota_channel() FROM PUBLIC;
CREATE OR REPLACE TRIGGER revoke_quota_channel AFTER UPDATE OF role,enabled ON ca_saas.membership
FOR EACH ROW WHEN (NEW.role<>'Owner' OR NOT NEW.enabled)
EXECUTE FUNCTION ca_saas.revoke_quota_channel();
COMMIT;
