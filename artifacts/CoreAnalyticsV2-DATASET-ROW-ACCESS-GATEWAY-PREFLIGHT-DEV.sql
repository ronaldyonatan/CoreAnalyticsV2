/* Read-only BEAM gateway preflight: hash and backup matches only. */
USE [CoreAnalytics];
SET NOCOUNT ON;
DECLARE @d nvarchar(max), @sql nvarchar(max)=N'USE [BI]; SELECT @result=OBJECT_DEFINITION(OBJECT_ID(N''dbo.spDashboard''));';
IF DB_ID(N'BI') IS NOT NULL EXEC sys.sp_executesql @sql,N'@result nvarchar(max) OUTPUT',@d OUTPUT;
SELECT (SELECT DB_NAME() AS [database_name],SYSUTCDATETIME() AS [checked_at_utc],
 CASE WHEN @d IS NULL THEN 0 ELSE 1 END AS [gateway_visible],
 CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@d)),2) AS [gateway_sha256],
 CASE WHEN EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard'
   AND DATALENGTH(installed_definition)=DATALENGTH(@d) AND installed_definition COLLATE Latin1_General_100_BIN2=@d COLLATE Latin1_General_100_BIN2) THEN 1 ELSE 0 END AS [phase2d8_backup_matches],
 CASE WHEN EXISTS(SELECT 1 FROM studio.designer_gateway_backup WHERE object_name=N'BI.dbo.spDashboard'
   AND DATALENGTH(installed_definition)=DATALENGTH(@d) AND installed_definition COLLATE Latin1_General_100_BIN2=@d COLLATE Latin1_General_100_BIN2) THEN 1 ELSE 0 END AS [designer_backup_matches]
 FOR XML PATH('dataset_row_access_gateway_preflight'),TYPE) AS [OPEN_AND_SAVE_XML];
