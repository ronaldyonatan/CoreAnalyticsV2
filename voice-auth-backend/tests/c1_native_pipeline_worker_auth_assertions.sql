DO $test$
DECLARE
    worker uuid := gen_random_uuid();
    claimed record;
BEGIN
    SELECT * INTO claimed FROM ca_studio.c1_pipeline_claim(worker,30);
    ASSERT claimed.run_id IS NOT NULL;
    ASSERT ca_studio.c1_pipeline_execution_authorize(claimed.run_id,worker,claimed.lease_generation);
    ASSERT NOT ca_studio.c1_pipeline_execution_authorize(claimed.run_id,gen_random_uuid(),claimed.lease_generation);
    ASSERT NOT ca_studio.c1_pipeline_execution_authorize(claimed.run_id,worker,claimed.lease_generation+1);
    UPDATE ca_identity.user_account SET is_active=false WHERE user_id=claimed.requested_by;
    ASSERT NOT ca_studio.c1_pipeline_execution_authorize(claimed.run_id,worker,claimed.lease_generation);
    ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_pipeline_execution_authorize(uuid,uuid,bigint)','EXECUTE');
END
$test$;
