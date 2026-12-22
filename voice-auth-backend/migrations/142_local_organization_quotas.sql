-- Docker Desktop control database. Count enabled members including the owner.
BEGIN;
-- A write to this per-organization row serializes admissions with plan changes.
-- A stale repeatable-read transaction will fail rather than admit an extra user.
CREATE TABLE IF NOT EXISTS ca_saas.quota_guard (
    org_id uuid PRIMARY KEY REFERENCES ca_saas.organization(id) ON DELETE CASCADE,
    epoch bigint NOT NULL DEFAULT 1
);
REVOKE ALL ON ca_saas.quota_guard FROM PUBLIC, coreanalytics_app, coreanalytics_pipeline_worker;
CREATE OR REPLACE FUNCTION ca_saas.check_seats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE capacity integer; used bigint;
BEGIN
  IF TG_TABLE_NAME='membership' THEN
    IF NOT NEW.enabled THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND OLD.enabled AND OLD.org_id=NEW.org_id THEN RETURN NEW; END IF;
  END IF;
  INSERT INTO ca_saas.quota_guard AS g(org_id) VALUES (NEW.org_id)
      ON CONFLICT(org_id) DO UPDATE SET epoch=g.epoch+1;
  IF TG_TABLE_NAME='plan_history' THEN RETURN NEW; END IF;
  SELECT seats INTO capacity FROM ca_saas.plan_history
    WHERE org_id=NEW.org_id ORDER BY revision DESC LIMIT 1;
  SELECT count(*) INTO used FROM ca_saas.membership WHERE org_id=NEW.org_id AND enabled;
  -- Invitations do not reserve seats. Check again at redemption, including old codes.
  IF used>=coalesce(capacity,5) THEN
    RAISE EXCEPTION 'SEAT_QUOTA' USING ERRCODE='P5401';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.check_seats() FROM PUBLIC;
CREATE OR REPLACE TRIGGER check_seat_activation BEFORE INSERT OR UPDATE OF enabled,org_id
ON ca_saas.membership FOR EACH ROW EXECUTE FUNCTION ca_saas.check_seats();
CREATE OR REPLACE TRIGGER check_seat_invite BEFORE INSERT OR UPDATE
ON ca_saas.invitation FOR EACH ROW EXECUTE FUNCTION ca_saas.check_seats();
CREATE OR REPLACE TRIGGER lock_plan_change BEFORE INSERT ON ca_saas.plan_history
FOR EACH ROW EXECUTE FUNCTION ca_saas.check_seats();
COMMIT;
