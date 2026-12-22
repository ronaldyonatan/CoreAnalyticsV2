-- Run only on Docker Desktop postgres-db. All identities and schemas are rolled back.
BEGIN;
DO $$
DECLARE reviewer uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid();
        a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
BEGIN
  IF has_column_privilege('coreanalytics_app','ca_saas.account','internal_admin','UPDATE')
    OR has_column_privilege('coreanalytics_app','ca_saas.account','internal_admin','INSERT')
    OR has_column_privilege('coreanalytics_app','ca_saas.membership','internal_access','INSERT')
    OR has_function_privilege('coreanalytics_app','ca_saas.review_grant(uuid,uuid,boolean)','execute')
    THEN RAISE EXCEPTION 'Privileged grants exposed'; END IF;
  INSERT INTO ca_saas.account(id,email,full_name,password_hash) VALUES
    (reviewer,reviewer::text||'@internal.example.org','Reviewer','!'),
    (customer,customer::text||'@example.org','Customer','!');
  INSERT INTO ca_saas.organization(id,slug,name,settings,modules)
    SELECT id,id::text,'Test','{}',ARRAY['Data Studio'] FROM unnest(ARRAY[a,b]) id;
  INSERT INTO ca_saas.organization_domain(domain,org_id,is_primary)
      VALUES ('example.org',a,true),('different.example.org',b,true);
  INSERT INTO ca_saas.membership(account_id,org_id,role) VALUES(customer,a,'Owner');
  BEGIN
    INSERT INTO ca_saas.invitation(org_id,email,role,digest,expires_at)
      VALUES(a,'unauthorized@internal.example.org','Admin','test',now());
    RAISE EXCEPTION 'External invite accepted';
  EXCEPTION WHEN SQLSTATE 'P5403' THEN NULL; END;
  BEGIN
    INSERT INTO ca_saas.membership(account_id,org_id,role) VALUES(reviewer,a,'Admin');
    RAISE EXCEPTION 'Customer Admin bypassed domain check';
  EXCEPTION WHEN SQLSTATE 'P5403' THEN NULL; END;
  BEGIN
    INSERT INTO ca_saas.membership(account_id,org_id,role) VALUES(customer,b,'Admin');
    RAISE EXCEPTION 'Customer crossed PT';
  EXCEPTION WHEN unique_violation OR SQLSTATE 'P5403' THEN NULL; END;
  BEGIN
    PERFORM ca_saas.review_grant(customer,b,true);
    RAISE EXCEPTION 'Customer promoted to reviewer';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  PERFORM ca_saas.review_grant(reviewer,a,true);
  PERFORM ca_saas.review_grant(reviewer,b,true);
  INSERT INTO ca_saas.login_session(digest,account_id,org_id) VALUES(decode(replace(reviewer::text,'-',''),'hex'),reviewer,a);
  UPDATE ca_saas.login_session SET org_id=b WHERE account_id=reviewer;
  UPDATE ca_saas.studio_instance SET state='ready' WHERE tenant IN (a,b);
  IF ca_saas.local_studio_context(decode(replace(reviewer::text,'-',''),'hex'),a::text,reviewer,true) IS NOT NULL
     OR ca_saas.local_studio_context(decode(replace(reviewer::text,'-',''),'hex'),b::text,customer,true) IS NOT NULL
     OR ca_saas.local_studio_context(decode(replace(reviewer::text,'-',''),'hex'),b::text,reviewer,true)->>'tenant' IS DISTINCT FROM b::text THEN
    RAISE EXCEPTION 'Wrong tenant for Studio';
  END IF;
  IF (SELECT count(*) FROM ca_saas.review_audit WHERE account_id=reviewer AND operation='enter')<>2 THEN RAISE EXCEPTION 'No audit'; END IF;
  PERFORM ca_saas.review_grant(reviewer,b,false);
  IF EXISTS(SELECT FROM ca_saas.login_session WHERE account_id=reviewer)
    OR (SELECT count(*) FROM ca_saas.membership WHERE account_id=reviewer AND enabled)<>1 THEN RAISE EXCEPTION 'Revocation failed'; END IF;
END $$;
ROLLBACK;
