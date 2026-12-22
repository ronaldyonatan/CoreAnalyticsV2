-- Local identity DB. Domain claims are exclusive and exact, including subdomains.
BEGIN;
SET LOCAL lock_timeout='5s';
LOCK TABLE ca_saas.membership, ca_saas.invitation, ca_saas.access_request IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS ca_saas.organization_domain (
    domain text PRIMARY KEY CHECK (domain=lower(domain) AND length(domain)<=253 AND
      domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'),
    org_id uuid NOT NULL REFERENCES ca_saas.organization ON DELETE CASCADE,
    is_primary boolean NOT NULL,
    verified_at timestamptz,
    CHECK (is_primary OR verified_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_primary_domain ON ca_saas.organization_domain(org_id) WHERE is_primary;
CREATE TABLE IF NOT EXISTS ca_saas.domain_proof (
    account_id uuid PRIMARY KEY REFERENCES ca_saas.account ON DELETE CASCADE,
    org_id uuid REFERENCES ca_saas.organization ON DELETE CASCADE,
    domain text NOT NULL, token text NOT NULL, expires_at timestamptz NOT NULL,
    verified_at timestamptz
);
REVOKE ALL ON ca_saas.organization_domain,ca_saas.domain_proof FROM PUBLIC,coreanalytics_pipeline_worker,coreanalytics_app;
GRANT SELECT ON ca_saas.organization_domain TO coreanalytics_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ca_saas.domain_proof TO coreanalytics_app;

-- Pin existing tenants to their Owner, without claiming that DNS was checked.
INSERT INTO ca_saas.organization_domain(domain,org_id,is_primary)
  SELECT split_part(a.email,'@',2),m.org_id,true FROM ca_saas.membership m
  JOIN ca_saas.account a ON a.id=m.account_id WHERE m.role='Owner'
    AND NOT EXISTS (SELECT FROM ca_saas.organization_domain d WHERE d.org_id=m.org_id AND is_primary);
DO $$
BEGIN
  IF EXISTS (SELECT FROM ca_saas.membership m JOIN ca_saas.account a ON a.id=m.account_id
      WHERE NOT m.internal_access AND NOT EXISTS(SELECT FROM ca_saas.organization_domain d
          WHERE d.org_id=m.org_id AND d.domain=split_part(a.email,'@',2))) THEN
    RAISE EXCEPTION 'Existing member domain conflict. Review before applying migration.';
  END IF;
END $$;

-- A primary claim is consumed inside create_org, extras require an active Owner.
CREATE OR REPLACE FUNCTION ca_saas.claim_domain(person uuid, company uuid, first_domain boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE proof ca_saas.domain_proof%ROWTYPE;
BEGIN
  SELECT * INTO proof FROM ca_saas.domain_proof WHERE account_id=person
    AND verified_at IS NOT NULL AND expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Verification required' USING ERRCODE='P5404'; END IF;
  IF first_domain THEN
    IF proof.org_id IS NOT NULL OR NOT EXISTS(SELECT FROM ca_saas.account a
        WHERE a.id=person AND NOT a.internal_admin AND split_part(a.email,'@',2)=proof.domain)
        OR EXISTS(SELECT FROM ca_saas.membership WHERE account_id=person OR org_id=company)
        OR EXISTS(SELECT FROM ca_saas.organization_domain WHERE org_id=company) THEN
      RAISE EXCEPTION 'Wrong primary' USING ERRCODE='P5404';
    END IF;
  ELSIF proof.org_id IS DISTINCT FROM company OR NOT EXISTS(SELECT FROM ca_saas.membership
      WHERE org_id=company AND account_id=person AND enabled AND role='Owner') THEN
    RAISE EXCEPTION 'Owner required' USING ERRCODE='P5404';
  END IF;
  INSERT INTO ca_saas.organization_domain AS d(domain,org_id,is_primary,verified_at)
    VALUES(proof.domain,company,first_domain,proof.verified_at)
    ON CONFLICT(domain) DO UPDATE SET verified_at=excluded.verified_at WHERE d.org_id=excluded.org_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Domain in use' USING ERRCODE='P5405'; END IF;
  DELETE FROM ca_saas.domain_proof WHERE account_id=person;
END $$;
REVOKE ALL ON FUNCTION ca_saas.claim_domain(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_saas.claim_domain(uuid,uuid,boolean) TO coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_saas.require_domain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE address text;
BEGIN
  IF TG_TABLE_NAME='membership' THEN
    -- 145 also enforces the protected account kind by composite FK.
    IF NEW.internal_access AND NEW.role='Admin' AND EXISTS(
       SELECT FROM ca_saas.account WHERE id=NEW.account_id AND internal_admin) THEN RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='invitation' THEN address:=NEW.email;
  ELSE SELECT email INTO address FROM ca_saas.account WHERE id=NEW.account_id;
  END IF;
  IF address IS NULL OR address !~ '^[^@[:space:]]+@[^@[:space:]]+$'
      OR NOT EXISTS(SELECT FROM ca_saas.organization_domain
        WHERE org_id=NEW.org_id AND domain=split_part(lower(address),'@',2)) THEN
    RAISE EXCEPTION 'Organization email domain required' USING ERRCODE='P5403';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.require_domain() FROM PUBLIC;
CREATE OR REPLACE TRIGGER check_member_domain BEFORE INSERT OR UPDATE ON ca_saas.membership
  FOR EACH ROW EXECUTE FUNCTION ca_saas.require_domain();
CREATE OR REPLACE TRIGGER check_invite_domain BEFORE INSERT OR UPDATE ON ca_saas.invitation
  FOR EACH ROW EXECUTE FUNCTION ca_saas.require_domain();
CREATE OR REPLACE TRIGGER check_request_domain BEFORE INSERT OR UPDATE ON ca_saas.access_request
  FOR EACH ROW EXECUTE FUNCTION ca_saas.require_domain();
COMMIT;
