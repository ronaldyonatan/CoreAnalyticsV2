/* Read-only DEV diagnostic. Does not start, claim, retry, or modify jobs.
   Shows recent PostgreSQL query datasets and safe job status, without SQL text or credentials. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF OBJECT_ID(N'studio.dataset_query_source', N'U') IS NULL OR OBJECT_ID(N'studio.dataset_ingest_run', N'U') IS NULL
 THROW 53520, 'QUERY_INGEST_METADATA_MISSING', 1;
SELECT (
 SELECT SYSUTCDATETIME() AS [checked_at_utc],
  (SELECT COUNT_BIG(*) FROM studio.dataset_ingest_run WHERE status='QUEUED') AS [total_queued_jobs],
  (SELECT TOP (10) d.dataset_name, CONVERT(varchar(36),d.dataset_id) AS dataset_id,
    d.storage_status, CONVERT(varchar(36),r.run_id) AS run_id, r.status AS job_status,
    r.error_code, r.created_at, r.started_at, r.finished_at, r.heartbeat_at, r.lease_expires_at
   FROM studio.dataset d JOIN studio.dataset_query_source q ON q.dataset_id=d.dataset_id AND q.dialect='postgresql'
   OUTER APPLY (SELECT TOP (1) * FROM studio.dataset_ingest_run x WHERE x.dataset_id=d.dataset_id ORDER BY x.created_at DESC, x.run_id DESC) r
   ORDER BY COALESCE(r.created_at, CONVERT(datetime2(3),'19000101',112)) DESC
   FOR XML PATH('dataset'),TYPE) AS [datasets]
 FOR XML PATH('postgres_query_ingest_diagnostic'),TYPE
) AS [OPEN_AND_SAVE_XML];
