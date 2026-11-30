"""Build a guarded DEV-only draft installer; does not connect to SQL Server."""
from pathlib import Path
from c1_row_access_source_guard import validate_row_access_rpc

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = (ROOT / 'data-studio-backend/row-access/schema.draft.sql').read_text(encoding='utf-8')
RPC = (ROOT / 'data-studio-backend/row-access/spDatasetRowAccessRpc.sql').read_text(encoding='utf-8')
try:
    validate_row_access_rpc(RPC)
except ValueError:
    raise SystemExit('BLOCKED ROW_ACCESS_RPC_SOURCE_INVALID; installer was not written') from None
# Keep the older draft installer incapable of activating policies.
RPC = RPC.replace("@Action NOT IN ('RESOLVE','GET','SET','ENABLE','DISABLE','PIPELINE_SOURCE_STATUS')",
                  "@Action NOT IN ('RESOLVE','GET','SET','PIPELINE_SOURCE_STATUS')")

def literal(value):
    return "N'" + value.replace("'", "''") + "'"

sql = r"""/* DRAFT ONLY: metadata and signed BEAM route. Policies cannot be enabled.
   Do not install before the whole-system row-access enforcement is ready.
   No dataset contents or existing privileges are changed. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53620,'RUN_WITHOUT_OPEN_TRANSACTION',1;
BEGIN TRY
 BEGIN TRAN;
 IF DB_ID(N'BI') IS NULL OR OBJECT_ID(N'studio.fnStudioAccessLevel') IS NULL
  OR OBJECT_ID(N'studio.fnObjectAccessHmac256') IS NULL OR OBJECT_ID(N'studio.object_access_rpc_key',N'U') IS NULL
  OR OBJECT_ID(N'studio.object_access_rpc_nonce',N'U') IS NULL THROW 53621,'ROW_ACCESS_PREREQUISITES_REQUIRED',1;
 IF OBJECT_ID(N'studio.dataset_row_policy') IS NOT NULL OR OBJECT_ID(N'studio.dataset_row_policy_grant') IS NOT NULL
  OR OBJECT_ID(N'studio.dataset_row_policy_audit') IS NOT NULL OR OBJECT_ID(N'studio.spDatasetRowAccessRpc') IS NOT NULL
  OR OBJECT_ID(N'studio.dataset_row_access_gateway_backup') IS NOT NULL THROW 53622,'EXISTING_ROW_ACCESS_OBJECT_REVIEW_REQUIRED',1;
 DECLARE @before nvarchar(max),@after nvarchar(max),@installed nvarchar(max),@statement nvarchar(max),
  @marker int,@declaration int,@a int,@b int,
  @needle nvarchar(128)=N'IF @Mode = ''CoreStudioObjectAccess''',
  @insert nvarchar(max)=N'IF @Mode = ''CoreStudioDatasetRowAccess'' BEGIN EXEC [CoreAnalytics].studio.spDatasetRowAccessRpc @Payload=@Payload; RETURN; END;'+CHAR(10);
 SELECT @before=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
  JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
 IF @before IS NULL OR CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@before)),2)
  <> 'B4C386BDDD6EC1CE755CA460A741C36ED5E9FE1D8D4909CF2F32AE8F72599656' THROW 53623,'ROW_ACCESS_UNREVIEWED_GATEWAY',1;
 IF NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard' AND DATALENGTH(installed_definition)=DATALENGTH(@before)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@before COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.designer_gateway_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE object_name=N'BI.dbo.spDashboard' AND DATALENGTH(installed_definition)=DATALENGTH(@before)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@before COLLATE Latin1_General_100_BIN2)
  THROW 53624,'ROW_ACCESS_GATEWAY_BACKUP_MISMATCH',1;
 SET @declaration=CHARINDEX(N'CREATE PROCEDURE [dbo].[spDashboard]',@before);
 IF @declaration=0 SET @declaration=CHARINDEX(N'ALTER PROCEDURE [dbo].[spDashboard]',@before);
 SET @marker=CHARINDEX(@needle,@before);
 IF @declaration=0 OR @marker<=@declaration OR CHARINDEX(@needle,@before,@marker+1)>0 OR CHARINDEX(N'CoreStudioDatasetRowAccess',@before)>0
  THROW 53625,'ROW_ACCESS_GATEWAY_ANCHOR_INVALID',1;
 SET @after=STUFF(@before,@marker,0,@insert);
 IF SUBSTRING(@after,@declaration,6)=N'CREATE' SET @after=STUFF(@after,@declaration,6,N'ALTER');
 EXEC sys.sp_executesql __SCHEMA__;
 EXEC sys.sp_executesql __RPC__;
 CREATE TABLE studio.dataset_row_access_gateway_backup(previous_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NOT NULL,
   installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 SET @statement=N'USE [BI]; EXEC sys.sp_executesql @body;';
 EXEC sys.sp_executesql @statement,N'@body nvarchar(max)',@after;
 SELECT @installed=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
  JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
 SET @a=CHARINDEX(N'@Mode',@after); SET @b=CHARINDEX(N'@Mode',@installed);
 IF @installed IS NULL OR @a=0 OR @b=0 OR DATALENGTH(SUBSTRING(@after,@a,LEN(@after)))<>DATALENGTH(SUBSTRING(@installed,@b,LEN(@installed)))
  OR SUBSTRING(@after,@a,LEN(@after)) COLLATE Latin1_General_100_BIN2<>SUBSTRING(@installed,@b,LEN(@installed)) COLLATE Latin1_General_100_BIN2
  THROW 53626,'ROW_ACCESS_GATEWAY_VERIFY_FAILED',1;
 INSERT studio.dataset_row_access_gateway_backup(previous_definition,installed_definition) VALUES(@before,@installed);
 UPDATE studio.phase2d8_dataplane_backup SET installed_definition=@installed WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard';
 UPDATE studio.designer_gateway_backup SET installed_definition=@installed WHERE object_name=N'BI.dbo.spDashboard';
 COMMIT;
 SELECT (SELECT N'ROW_ACCESS_METADATA_DRAFT_INSTALLED_ENFORCEMENT_DISABLED' AS [status],SYSUTCDATETIME() AS [verified_at_utc]
  FOR XML PATH('dataset_row_access_install'),TYPE) AS [OPEN_AND_SAVE_XML];
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
""".replace('__SCHEMA__',literal(SCHEMA)).replace('__RPC__',literal(RPC))

output = ROOT / 'artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-DRAFT-INSTALL-DEV.sql'
output.write_text(sql,encoding='utf-8')
print('Draft only:',output)
