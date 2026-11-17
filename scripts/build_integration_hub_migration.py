"""Build guarded metadata migration without querying or modifying a database."""
from pathlib import Path
from sql_procedure_header import DECLARATIONS, NORMALIZE, SELF_TESTS
root=Path(__file__).resolve().parents[1]
def literal(value):return "N'"+value.replace("'","''")+"'"
rpc=(root/'data-studio-backend/integrations/spTypesenseConnectionRpc.sql').read_text()
completion=(root/'data-studio-backend/integrations/external_completion.sql').read_text()
sql="""/* Migration 031: additive integration metadata and guarded procedure adapters.
 Run manually after reviewing the preflight. Keeps legacy Parquet completion intact.
 Never installs a Typesense server, changes secrets, or executes a pipeline. */
USE [CoreAnalytics]; SET NOCOUNT ON; SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53710,'RUN_WITHOUT_OPEN_TRANSACTION',1;
BEGIN TRY
 BEGIN TRAN;
 IF OBJECT_ID(N'studio.integration_hub_backup',N'U') IS NOT NULL
  THROW 53711,'INTEGRATION_ALREADY_INSTALLED_REVIEW_REQUIRED',1;
 DECLARE @gateway nvarchar(max),@pipeline nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spPipelineControl')),
 @next nvarchar(max),@marker int,@finish int,@legacy nvarchar(max),@hook nvarchar(max)=N'IF @Mode = ''CoreStudioTypesenseConnection'' BEGIN EXEC [CoreAnalytics].studio.spTypesenseConnectionRpc @Payload=@Payload; RETURN; END;'+CHAR(10);
__HEADER_DECLARATIONS__
__HEADER_SELF_TESTS__
 SELECT @gateway=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id JOIN BI.sys.schemas s ON s.schema_id=o.schema_id
 WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
 IF @pipeline IS NULL OR @gateway IS NULL THROW 53712,'INTEGRATION_PREREQUISITES_REQUIRED',1;
 IF CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@gateway)),2)<>'0F952D37BC1FD8446B57565205E1BA668465DD809A5730C31A49C39AF2411C3C'
  OR CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@pipeline)),2)<>'71EDC28F28C0BC27F8BD7B1B81891A414033A9BE165364BBD28D6247D1F2492A'
  THROW 53719,'INTEGRATION_PREFLIGHT_DEFINITION_CHANGED',1;
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'studio.connection')
  AND name=N'CK_studio_connection_auth' AND is_disabled=0 AND is_not_trusted=0
  AND definition=N'([connection_type]=''SQLSERVER'' AND [auth_type]=''SQL_LOGIN'' OR [connection_type]=''POSTGRESQL'' AND [auth_type]=''PASSWORD'')')
  OR NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'studio.connection')
  AND name=N'CK_studio_connection_type' AND is_disabled=0 AND is_not_trusted=0
  AND definition=N'([connection_type]=''POSTGRESQL'' OR [connection_type]=''SQLSERVER'')')
  THROW 53714,'INTEGRATION_CONSTRAINT_REVIEW_REQUIRED',1;
 IF OBJECT_ID(N'studio.pipeline_destination_result') IS NOT NULL OR OBJECT_ID(N'studio.spTypesenseConnectionRpc') IS NOT NULL OR OBJECT_ID(N'studio.fnIntegrationRunMetrics') IS NOT NULL
 THROW 53718,'INTEGRATION_EXISTING_OBJECT_REVIEW_REQUIRED',1;
 IF NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK) WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard'
 AND DATALENGTH(installed_definition)=DATALENGTH(@gateway) AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
 OR NOT EXISTS(SELECT 1 FROM studio.designer_gateway_backup WITH(UPDLOCK,HOLDLOCK) WHERE object_name=N'BI.dbo.spDashboard'
 AND DATALENGTH(installed_definition)=DATALENGTH(@gateway) AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
 THROW 53713,'INTEGRATION_GATEWAY_BACKUP_MISMATCH',1;
 CREATE TABLE studio.integration_hub_backup(object_name nvarchar(128) NOT NULL,previous_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NULL,installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT studio.integration_hub_backup(object_name,previous_definition) VALUES(N'BI.dbo.spDashboard',@gateway),(N'studio.spPipelineControl',@pipeline);
 INSERT studio.integration_hub_backup(object_name,previous_definition)
 SELECT name,definition FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'studio.connection') AND name IN ('CK_studio_connection_type','CK_studio_connection_auth');
 IF (SELECT COUNT(*) FROM studio.integration_hub_backup WHERE object_name IN ('CK_studio_connection_type','CK_studio_connection_auth'))<>2
 THROW 53714,'INTEGRATION_CONSTRAINT_REVIEW_REQUIRED',1;
 ALTER TABLE studio.connection DROP CONSTRAINT CK_studio_connection_type;
 ALTER TABLE studio.connection WITH CHECK ADD CONSTRAINT CK_studio_connection_type CHECK(connection_type IN ('SQLSERVER','POSTGRESQL','TYPESENSE'));
 ALTER TABLE studio.connection DROP CONSTRAINT CK_studio_connection_auth;
 ALTER TABLE studio.connection WITH CHECK ADD CONSTRAINT CK_studio_connection_auth CHECK(
  (connection_type='SQLSERVER' AND auth_type='SQL_LOGIN') OR
  (connection_type='POSTGRESQL' AND auth_type='PASSWORD') OR
  (connection_type='TYPESENSE' AND auth_type='API_KEY'));
 CREATE TABLE studio.pipeline_destination_result(run_id uniqueidentifier NOT NULL REFERENCES studio.pipeline_run(run_id),output_node_id nvarchar(80) NOT NULL,
 destination_kind varchar(30) NOT NULL,connection_id uniqueidentifier NOT NULL REFERENCES studio.connection(connection_id),metrics_json nvarchar(max) NOT NULL CHECK(ISJSON(metrics_json)=1),
 created_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CONSTRAINT PK_pipeline_destination_result PRIMARY KEY(run_id,output_node_id));
 EXEC sys.sp_executesql N'CREATE OR ALTER FUNCTION studio.fnIntegrationRunMetrics(@run uniqueidentifier) RETURNS nvarchar(max) AS BEGIN RETURN (SELECT destination_kind,connection_id,JSON_QUERY(metrics_json) AS metrics FROM studio.pipeline_destination_result WHERE run_id=@run FOR JSON PATH); END';
 EXEC sys.sp_executesql __RPC__;
 SET @marker=CHARINDEX(N'IF @Mode = ''CoreStudioObjectAccess''',@gateway);
 IF @marker=0 OR CHARINDEX(N'CoreStudioTypesenseConnection',@gateway)>0 THROW 53715,'INTEGRATION_GATEWAY_ANCHOR_INVALID',1;
 SET @next=STUFF(@gateway,@marker,0,@hook);
__NORMALIZE_HEADER__
 EXEC BI.sys.sp_executesql @next;
 SET @marker=CHARINDEX(N'IF @status=''SUCCEEDED''',@pipeline);
 SET @finish=CHARINDEX(N'UPDATE studio.pipeline_run SET status=@status',@pipeline,@marker);
 IF @marker=0 OR @finish=0 OR CHARINDEX(N'INSERT studio.pipeline_output_version',@pipeline,@marker)=0
 THROW 53716,'INTEGRATION_PIPELINE_ANCHOR_INVALID',1;
 SET @legacy=SUBSTRING(@pipeline,@marker,@finish-@marker);
 SET @next=__COMPLETION__;
 SET @next=REPLACE(@next,N'__LEGACY_SUCCESS__',@legacy);
 SET @next=STUFF(@pipeline,@marker,@finish-@marker,@next);
 IF CHARINDEX(N'outputs_json',@next)=0 THROW 53717,'INTEGRATION_JOB_METRICS_ANCHOR_INVALID',1;
 SET @next=REPLACE(@next,N') outputs_json',N') outputs_json,studio.fnIntegrationRunMetrics(r.run_id) AS integration_metrics_json');
 SET @next=REPLACE(@next,N') AS outputs_json',N') AS outputs_json,studio.fnIntegrationRunMetrics(r.run_id) AS integration_metrics_json');
 IF CHARINDEX(N' AS integration_metrics_json',@next)=0 THROW 53717,'INTEGRATION_JOB_METRICS_ANCHOR_INVALID',1;
__NORMALIZE_HEADER__
 EXEC sys.sp_executesql @next;
 UPDATE studio.integration_hub_backup SET installed_definition=OBJECT_DEFINITION(OBJECT_ID(N'studio.spPipelineControl')) WHERE object_name=N'studio.spPipelineControl';
 SELECT @gateway=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND o.name=N'spDashboard' AND o.type='P';
 UPDATE studio.integration_hub_backup SET installed_definition=@gateway WHERE object_name=N'BI.dbo.spDashboard';
 UPDATE studio.phase2d8_dataplane_backup SET installed_definition=@gateway WHERE database_name=N'BI' AND object_name=N'dbo.spDashboard';
 UPDATE studio.designer_gateway_backup SET installed_definition=@gateway WHERE object_name=N'BI.dbo.spDashboard';
 IF OBJECT_ID(N'studio.dataset_row_access_gateway_backup',N'U') IS NOT NULL
  EXEC sys.sp_executesql N'UPDATE studio.dataset_row_access_gateway_backup SET installed_definition=@definition',N'@definition nvarchar(max)',@gateway;
 COMMIT;
 SELECT N'INTEGRATION_HUB_METADATA_INSTALLED_RUNTIME_TRIAL_REQUIRED' AS status;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
""".replace('__RPC__',literal(rpc)).replace('__COMPLETION__',literal(completion)).replace('__HEADER_DECLARATIONS__',DECLARATIONS).replace('__HEADER_SELF_TESTS__',SELF_TESTS).replace('__NORMALIZE_HEADER__',NORMALIZE)
(root/'data-studio-backend/migrations/031_INTEGRATION_HUB_DEV.sql').write_text(sql)
