DO $test$
BEGIN
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"DAILY","time_of_day":"07:00"}','2026-11-23 00:00+00')='2026-11-24 00:00+00';
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"DAILY","time_of_day":"07:00","repeat_minutes":60}','2026-11-23 01:03+00')='2026-11-23 02:00+00';
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"WEEKLY","time_of_day":"07:00","week_days_mask":5}','2026-11-23 00:01+00')='2026-11-25 00:00+00';
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"MONTHLY","time_of_day":"07:00","month_day":31}','2027-02-01 00:00+00')='2027-02-28 00:00+00';
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"INTERVAL","interval_minutes":5}','2026-11-23 00:00+00')='2026-11-23 00:05+00';
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"DAILY","time_of_day":"invalid"}','2026-11-23 00:00+00') IS NULL;
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"WEEKLY","time_of_day":"07:00","week_days_mask":0}','2026-11-23 00:00+00') IS NULL;
 ASSERT ca_studio.c1_native_schedule_next_fire('{"time_of_day":"07:00","month_day":10}','2026-11-23 00:00+00') IS NULL;
 ASSERT ca_studio.c1_native_schedule_next_fire('{"frequency":"MONTHLY","time_of_day":"07:00"}','2026-11-23 00:00+00') IS NULL;
 ASSERT NOT has_function_privilege('coreanalytics_app','ca_studio.c1_native_schedule_next_fire(jsonb,timestamptz)','EXECUTE');
END
$test$;
