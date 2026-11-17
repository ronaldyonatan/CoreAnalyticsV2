/* Read-only integration preflight. No credentials, source data, execution or DDL. */
USE [CoreAnalytics]; SET NOCOUNT ON;
DECLARE @gateway nvarchar(max),@pipeline nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spPipelineControl'));
SELECT @gateway=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
 JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
SELECT (SELECT SYSUTCDATETIME() AS checked_at_utc,
 CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@gateway)),2) AS gateway_sha256,
 CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@pipeline)),2) AS pipeline_sha256,
 CASE WHEN CHARINDEX(N'IF @Mode = ''CoreStudioObjectAccess''',@gateway)>0 THEN 1 ELSE 0 END AS gateway_anchor_present,
 CASE WHEN CHARINDEX(N'IF @status=''SUCCEEDED''',@pipeline)>0 AND CHARINDEX(N'UPDATE studio.pipeline_run SET status=@status',@pipeline)>0 THEN 1 ELSE 0 END AS pipeline_anchor_present,
 CASE WHEN OBJECT_ID(N'studio.integration_hub_backup',N'U') IS NULL THEN 0 ELSE 1 END AS already_installed,
 (SELECT name,definition,is_disabled,is_not_trusted FROM sys.check_constraints
  WHERE parent_object_id=OBJECT_ID(N'studio.connection') AND name IN ('CK_studio_connection_type','CK_studio_connection_auth')
  FOR XML PATH('constraint'),TYPE) AS connection_constraints,
 (SELECT COUNT_BIG(*) FROM studio.pipeline_run WHERE status IN ('QUEUED','RUNNING')) AS outstanding_jobs
 FOR XML PATH('integration_hub_preflight'),TYPE) AS OPEN_AND_SAVE_XML;
