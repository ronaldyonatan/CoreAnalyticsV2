-- Docker Desktop, control database only. Never promote an existing customer account.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE ca_saas.review_audit ALTER COLUMN org_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS operator_id uuid,
    ADD COLUMN IF NOT EXISTS reason text;
CREATE INDEX IF NOT EXISTS review_changes ON ca_saas.review_audit(account_id,at_time DESC)
    WHERE operation IN ('grant','revoke','create');

-- The web role can edit ordinary seats, but only the controlled function below
-- may re-enable a revoked internal seat or disable an active one.
CREATE OR REPLACE FUNCTION ca_saas.protect_internal_seat() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF OLD.internal_access AND current_user='coreanalytics_app' THEN
    RAISE EXCEPTION 'Protected seat' USING ERRCODE='P5410';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ca_saas.protect_internal_seat() FROM PUBLIC;
CREATE OR REPLACE TRIGGER protect_internal_seat BEFORE UPDATE ON ca_saas.membership
  FOR EACH ROW EXECUTE FUNCTION ca_saas.protect_internal_seat();

CREATE OR REPLACE FUNCTION ca_saas.platform_reviewer(operator_id uuid, sid uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT u.username::text FROM ca_identity.user_session s
    JOIN ca_identity.user_account u ON u.user_id=s.user_id AND u.is_active AND NOT u.is_locked
    JOIN ca_identity.user_group_member ug ON ug.user_id=u.user_id
    JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.group_code='ADMIN' AND g.is_active
    JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
    JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
  WHERE s.user_id=operator_id AND s.session_id=sid AND s.revoked_at IS NULL
    AND s.expires_at>(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')
    AND (m.menu_code='USER_MANAGEMENT' OR (m.menu_code='GROUP_MANAGEMENT' AND gm.can_edit))
  GROUP BY u.username HAVING count(DISTINCT m.menu_code)=2
$$;
REVOKE ALL ON FUNCTION ca_saas.platform_reviewer(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ca_saas.reviewer_history(actor uuid, sid uuid)
RETURNS TABLE(person uuid, company uuid, op text, changed_at timestamptz, changed_by text, note text, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT account_id,org_id,operation,at_time,operator_name,reason,changes FROM (
    SELECT a.*, count(*) OVER (PARTITION BY account_id) AS changes,
      row_number() OVER (PARTITION BY account_id ORDER BY at_time DESC) AS n
    FROM ca_saas.review_audit a WHERE operation IN ('grant','revoke','create')
      AND ca_saas.platform_reviewer(actor,sid) IS NOT NULL
  ) h WHERE n<=10 ORDER BY at_time DESC
$$;
REVOKE ALL ON FUNCTION ca_saas.reviewer_history(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_saas.reviewer_history(uuid,uuid) TO coreanalytics_app;

CREATE OR REPLACE FUNCTION ca_saas.manage_reviewer(actor uuid, sid uuid, op text, person uuid,
  company uuid, expected bigint, note text, display text, address text, credential text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE operator_label text; active boolean;
BEGIN
  operator_label:=ca_saas.platform_reviewer(actor,sid);
  IF operator_label IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='P5410'; END IF;
  IF op IS NULL OR op NOT IN ('grant','revoke','create') OR note IS NULL
     OR length(btrim(note)) NOT BETWEEN 3 AND 250 THEN
    RAISE EXCEPTION 'Invalid action' USING ERRCODE='P5411';
  END IF;
  IF op='create' THEN
    IF person IS NOT NULL OR company IS NOT NULL OR coalesce(length(btrim(display)),0) NOT BETWEEN 1 AND 80
       OR address IS NULL OR credential IS NULL THEN
      RAISE EXCEPTION 'Invalid identity' USING ERRCODE='P5411';
    END IF;
    INSERT INTO ca_saas.account(email,full_name,password_hash,internal_admin,temporary_until)
      VALUES(address,display,credential,true,now()+interval '24 hours')
      ON CONFLICT(email) DO NOTHING RETURNING id INTO person;
    IF NOT FOUND THEN RAISE EXCEPTION 'Address in use' USING ERRCODE='P5412'; END IF;
  ELSE
    PERFORM 1 FROM ca_saas.account WHERE id=person AND internal_admin FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS(SELECT FROM ca_saas.organization WHERE id=company) THEN
      RAISE EXCEPTION 'Not a dedicated account or PT' USING ERRCODE='P5411';
    END IF;
    SELECT enabled INTO active FROM ca_saas.membership
      WHERE account_id=person AND org_id=company AND internal_access FOR UPDATE;
    IF coalesce(active,false)=(op='grant') OR expected IS DISTINCT FROM
        (SELECT count(*) FROM ca_saas.review_audit WHERE account_id=person AND operation IN ('grant','revoke','create')) THEN
      RAISE EXCEPTION 'Refresh access' USING ERRCODE='P5413';
    END IF;
    IF op='grant' AND active IS NULL THEN
      INSERT INTO ca_saas.membership(account_id,org_id,role,internal_access)
        VALUES(person,company,'Admin',true);
    ELSE
      UPDATE ca_saas.membership SET enabled=(op='grant')
        WHERE account_id=person AND org_id=company AND internal_access;
    END IF;
    DELETE FROM ca_saas.login_session WHERE account_id=person;
  END IF;
  INSERT INTO ca_saas.review_audit(account_id,org_id,operation,operator_name,operator_id,reason)
    VALUES(person,company,op,operator_label,actor,note);
  RETURN person;
END $$;
REVOKE ALL ON FUNCTION ca_saas.manage_reviewer(uuid,uuid,text,uuid,uuid,bigint,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ca_saas.manage_reviewer(uuid,uuid,text,uuid,uuid,bigint,text,text,text,text) TO coreanalytics_app;
COMMIT;
