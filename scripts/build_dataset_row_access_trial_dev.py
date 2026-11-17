"""Build the explicitly requested DEV trial installer; never connects to SQL."""
from pathlib import Path
import runpy

root = Path(__file__).resolve().parents[1]
draft = runpy.run_path(str(root/'scripts/build_dataset_row_access_dev.py'))
base = draft['sql']
def literal(value):
    return "N'" + value.replace("'", "''") + "'"
rpc = (root/'data-studio-backend/row-access/spDatasetRowAccessRpc.sql').read_text()
base = base.replace(literal(draft['RPC']), literal(rpc))
# A manually created RPC without tables is replaceable by CREATE OR ALTER.
base = base.replace(" OR OBJECT_ID(N'studio.spDatasetRowAccessRpc') IS NOT NULL", '')
base = base.replace('ROW_ACCESS_METADATA_DRAFT_INSTALLED_ENFORCEMENT_DISABLED', 'ROW_ACCESS_TRIAL_INSTALLED_POLICIES_REMAIN_DISABLED')
upgrade = """
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRAN;
 IF OBJECT_ID(N'studio.dataset_row_policy_grant',N'U') IS NULL
  OR OBJECT_ID(N'studio.dataset_row_policy_audit',N'U') IS NULL
  OR OBJECT_ID(N'studio.dataset_row_access_gateway_backup',N'U') IS NULL
  THROW 53630,'ROW_ACCESS_PARTIAL_INSTALL_REVIEW_REQUIRED',1;
 IF EXISTS(SELECT 1 FROM studio.dataset_row_policy WITH(UPDLOCK,HOLDLOCK) WHERE enabled=1)
  THROW 53631,'DISABLE_POLICIES_BEFORE_UPGRADE',1;
 DECLARE @gateway nvarchar(max),@before nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetRowAccessRpc'));
 SELECT @gateway=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
 JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
 IF @before IS NULL OR @gateway IS NULL OR CHARINDEX(N'CoreStudioDatasetRowAccess',@gateway)=0
  THROW 53632,'ROW_ACCESS_GATEWAY_NOT_INSTALLED',1;
 IF NOT EXISTS(SELECT 1 FROM studio.dataset_row_access_gateway_backup WITH(UPDLOCK,HOLDLOCK)
  WHERE DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard' AND DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.designer_gateway_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE object_name=N'BI.dbo.spDashboard' AND DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  THROW 53633,'ROW_ACCESS_GATEWAY_BACKUP_MISMATCH',1;
 IF OBJECT_ID(N'studio.dataset_row_access_trial_backup',N'U') IS NULL
  CREATE TABLE studio.dataset_row_access_trial_backup(previous_definition nvarchar(max) NOT NULL,installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT studio.dataset_row_access_trial_backup(previous_definition) VALUES(@before);
 ALTER TABLE studio.dataset_row_policy_audit DROP CONSTRAINT CK_dataset_row_policy_audit_action;
 ALTER TABLE studio.dataset_row_policy_audit WITH CHECK ADD CONSTRAINT CK_dataset_row_policy_audit_action
  CHECK(action_type IN ('CREATE','UPDATE','ENABLE','DISABLE'));
 EXEC sys.sp_executesql __RPC__;
 COMMIT;
 SELECT N'ROW_ACCESS_TRIAL_UPGRADED_POLICIES_REMAIN_DISABLED' AS status;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
""".replace('__RPC__', literal(rpc))
output = root/'artifacts/CoreAnalyticsV2-DATASET-ROW-ACCESS-TRIAL-INSTALL-DEV.sql'
output.write_text("""/* Authorized DEV trial installation. Does not enable any dataset automatically.
   Supports fresh installation or upgrade of the matching guarded draft install.
   Existing gateway backup/hash guards apply. Never run with an open transaction. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF @@TRANCOUNT<>0 THROW 53620,'RUN_WITHOUT_OPEN_TRANSACTION',1;
IF OBJECT_ID(N'studio.dataset_row_policy',N'U') IS NULL
BEGIN
 EXEC sys.sp_executesql """ + literal(base) + ";\nEND\nELSE\nBEGIN\n EXEC sys.sp_executesql " + literal(upgrade) + ";\nEND;\n")
print(output)
