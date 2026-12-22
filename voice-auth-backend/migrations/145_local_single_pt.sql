-- Docker Desktop only. Do not silently choose an organization for legacy multi-PT accounts.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE ca_saas.account
  ADD COLUMN IF NOT EXISTS internal_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS temporary_until timestamptz;
ALTER TABLE ca_saas.membership
  ADD COLUMN IF NOT EXISTS internal_access boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS initial_group uuid;
ALTER TABLE ca_saas.invitation ADD COLUMN IF NOT EXISTS group_id uuid;
-- Membership type must match the protected identity. Even a disabled seat stays bound.
CREATE UNIQUE INDEX IF NOT EXISTS account_kind ON ca_saas.account(id,internal_admin);
CREATE UNIQUE INDEX IF NOT EXISTS one_customer_pt ON ca_saas.membership(account_id) WHERE NOT internal_access;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='ca_saas.membership'::regclass AND conname='membership_kind') THEN
    ALTER TABLE ca_saas.membership ADD CONSTRAINT membership_kind
      FOREIGN KEY(account_id,internal_access) REFERENCES ca_saas.account(id,internal_admin),
      ADD CONSTRAINT reviewer_only CHECK (NOT internal_access OR role='Admin');
  END IF;
END $$;
REVOKE INSERT, UPDATE ON ca_saas.account,ca_saas.membership FROM coreanalytics_app;
GRANT INSERT(id,email,full_name,password_hash,temporary_until),
      UPDATE(password_hash,failures,locked_until,last_org_id,temporary_until)
  ON ca_saas.account TO coreanalytics_app;
GRANT INSERT(account_id,org_id,role,enabled,initial_group),UPDATE(role,enabled)
  ON ca_saas.membership TO coreanalytics_app;
-- Only the local database operator can authorize a dedicated, identity-checked
-- account. No automatic grants to existing Owner, Admin, or platform accounts.
CREATE TABLE IF NOT EXISTS ca_saas.review_audit (
  at_time timestamptz NOT NULL DEFAULT clock_timestamp(),
  account_id uuid NOT NULL, org_id uuid NOT NULL,
  operation text NOT NULL, operator_name text NOT NULL DEFAULT session_user
);
REVOKE ALL ON ca_saas.review_audit FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;
CREATE OR REPLACE FUNCTION ca_saas.review_grant(person uuid, company uuid, allowed boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF allowed THEN
    UPDATE ca_saas.account SET internal_admin=true WHERE id=person AND temporary_until IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid internal identity'; END IF;
    INSERT INTO ca_saas.membership(account_id,org_id,role,internal_access) VALUES(person,company,'Admin',true)
      ON CONFLICT (account_id,org_id) DO UPDATE SET enabled=true;
  ELSE
    UPDATE ca_saas.membership SET enabled=false WHERE account_id=person AND org_id=company AND internal_access;
    IF NOT FOUND THEN RAISE EXCEPTION 'Grant not found'; END IF;
  END IF;
  DELETE FROM ca_saas.login_session WHERE account_id=person;
  INSERT INTO ca_saas.review_audit(account_id,org_id,operation)
    VALUES(person,company,CASE WHEN allowed THEN 'grant' ELSE 'revoke' END);
END $$;
REVOKE ALL ON FUNCTION ca_saas.review_grant(uuid,uuid,boolean) FROM PUBLIC,coreanalytics_app,coreanalytics_pipeline_worker;

CREATE OR REPLACE FUNCTION ca_saas.audit_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.org_id IS NOT NULL AND EXISTS(SELECT FROM ca_saas.account WHERE id=NEW.account_id AND internal_admin) THEN
    INSERT INTO ca_saas.review_audit(account_id,org_id,operation) VALUES(NEW.account_id,NEW.org_id,'enter');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.audit_review() FROM PUBLIC;
CREATE OR REPLACE TRIGGER audit_review AFTER INSERT OR UPDATE OF org_id ON ca_saas.login_session
  FOR EACH ROW EXECUTE FUNCTION ca_saas.audit_review();

-- Bind the initial group in the same transaction as admission. Never use a client schema.
CREATE OR REPLACE FUNCTION ca_saas.initial_group() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ns text; changed uuid;
BEGIN
  SELECT schema_name INTO ns FROM ca_saas.tenant_registry WHERE org_id=NEW.org_id AND storage_mode='shared_schema';
  IF ns IS NULL OR NOT ca_saas.local_schema_ready(NEW.org_id) OR NEW.role IN ('Admin','Owner') THEN
    RAISE EXCEPTION 'Invalid group' USING ERRCODE='P5402';
  END IF;
  EXECUTE format('UPDATE %I.access_group SET revision=revision+1 WHERE id=$1 RETURNING id',ns)
    INTO changed USING NEW.initial_group;
  IF changed IS NULL THEN RAISE EXCEPTION 'Group no longer available' USING ERRCODE='P5402'; END IF;
  EXECUTE format('INSERT INTO %I.group_member(group_id,account_id) VALUES ($1,$2)',ns)
    USING changed,NEW.account_id;
  RETURN NEW;
END $$;
ALTER FUNCTION ca_saas.initial_group() OWNER TO ca_local_provisioner;
REVOKE ALL ON FUNCTION ca_saas.initial_group() FROM PUBLIC;
CREATE OR REPLACE TRIGGER initial_group AFTER INSERT ON ca_saas.membership
  FOR EACH ROW WHEN (NEW.initial_group IS NOT NULL) EXECUTE FUNCTION ca_saas.initial_group();
COMMIT;
