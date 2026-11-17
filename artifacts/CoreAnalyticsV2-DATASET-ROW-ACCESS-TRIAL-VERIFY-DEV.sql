/* Read-only verification. Does not activate policies or expose grant values. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF OBJECT_ID(N'studio.dataset_row_policy',N'U') IS NULL
 OR OBJECT_ID(N'studio.spDatasetRowAccessRpc',N'P') IS NULL
 THROW 53640,'ROW_ACCESS_TRIAL_NOT_INSTALLED',1;
DECLARE @rpc nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetRowAccessRpc'));
SELECT (SELECT SYSUTCDATETIME() AS checked_at_utc,
 CASE WHEN CHARINDEX(N'DATASET_ROW_ACCESS_STATE_SAVED',@rpc)>0 THEN 1 ELSE 0 END AS activation_rpc_present,
 (SELECT COUNT_BIG(*) FROM studio.dataset_row_policy WHERE enabled=1) AS active_policy_count,
 (SELECT CONVERT(varchar(36),p.dataset_id) AS dataset_id,d.dataset_name,p.column_name,p.enabled,p.version,
   (SELECT COUNT_BIG(*) FROM studio.dataset_row_policy_grant g WHERE g.dataset_id=p.dataset_id) AS grant_count
  FROM studio.dataset_row_policy p JOIN studio.dataset d ON d.dataset_id=p.dataset_id
  ORDER BY d.dataset_name FOR XML PATH('policy'),TYPE) AS policies,
 (SELECT TOP (10) action_type,previous_version,new_version,occurred_at_utc
  FROM studio.dataset_row_policy_audit ORDER BY occurred_at_utc DESC,audit_id DESC
  FOR XML PATH('event'),TYPE) AS recent_audit
 FOR XML PATH('dataset_row_access_trial_verify'),TYPE) AS OPEN_AND_SAVE_XML;
