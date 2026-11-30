\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='10s';
DO $$ BEGIN
 IF current_database()<>'coreanalytics_c1_test' THEN RAISE EXCEPTION 'TEST DB ONLY'; END IF;
END $$;
-- Only synthetic test identities; all data stays inside this transaction.
INSERT INTO ca_identity.user_account(user_id,username,display_name,password_hash,is_active)
VALUES('847e3265-b593-58d4-86b3-83cce1facf21','e6e4b_rollback_owner','E6E4B test owner',NULL,true),
      ('847e3265-b593-58d4-86b3-83cce1facf22','e6e4b_rollback_outsider','E6E4B test outsider',NULL,true);
SET SESSION AUTHORIZATION coreanalytics_app;
SELECT ca_studio.e6e4b_write_test(
 '847e3265-b593-58d4-86b3-83cce1facf21','CREATE',
 '847e3265-b593-58d4-86b3-83cce1facf23','E6E4B synthetic',
 'POSTGRESQL','localhost',5433,'synthetic','PASSWORD','test_user',
 1::smallint,decode('000102030405060708090a0b','hex'),decode(repeat('ab',17),'hex')) AS create_result;
SELECT ca_studio.e6e4b_write_test(
 '847e3265-b593-58d4-86b3-83cce1facf21','UPDATE',
 '847e3265-b593-58d4-86b3-83cce1facf23',
 'E6E4B updated') AS update_result;
SELECT ca_studio.e6e4b_write_test(
 '847e3265-b593-58d4-86b3-83cce1facf21','REKEY',
 '847e3265-b593-58d4-86b3-83cce1facf23',
 NULL,NULL,NULL,NULL,NULL,NULL,NULL,
 1::smallint,decode('0b0a09080706050403020100','hex'),decode(repeat('cd',17),'hex')) AS rekey_result;
SELECT ca_studio.e6e4b_write_test(
 '847e3265-b593-58d4-86b3-83cce1facf21','DEACTIVATE',
 '847e3265-b593-58d4-86b3-83cce1facf23') AS deactivate_result;
DO $$
BEGIN
 BEGIN
   PERFORM ca_studio.e6e4b_write_test('847e3265-b593-58d4-86b3-83cce1facf22','UPDATE',
     '847e3265-b593-58d4-86b3-83cce1facf23','UNAUTHORIZED');
   RAISE EXCEPTION 'SECURITY TEST FAILED: outsider updated';
 EXCEPTION WHEN insufficient_privilege THEN
   RAISE NOTICE 'PASS: outsider modification denied';
 END;
 IF (SELECT count(*) FROM ca_studio.e6e4b_audit_test WHERE connection_id='847e3265-b593-58d4-86b3-83cce1facf23')<>4 THEN
   RAISE EXCEPTION 'Expected exactly 4 audit events'; END IF;
 IF (SELECT is_active FROM ca_studio.e6e4b_connection_test WHERE connection_id='847e3265-b593-58d4-86b3-83cce1facf23') THEN
   RAISE EXCEPTION 'Deactivate failed'; END IF;
 IF (SELECT connection_name FROM ca_studio.e6e4b_connection_test WHERE connection_id='847e3265-b593-58d4-86b3-83cce1facf23') <> 'E6E4B updated' THEN
   RAISE EXCEPTION 'Update failed'; END IF;
 RAISE NOTICE 'PASS: create, update, rekey, deactivate and audit in transaction';
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
SELECT count(*) AS permanent_e6e4b_test_connections FROM ca_studio.e6e4b_connection_test;
SELECT count(*) AS permanent_e6e4b_test_audit FROM ca_studio.e6e4b_audit_test;
