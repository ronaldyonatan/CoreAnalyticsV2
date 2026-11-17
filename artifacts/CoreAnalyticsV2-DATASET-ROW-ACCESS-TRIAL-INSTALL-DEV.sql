/* Authorized DEV trial installation. Does not enable any dataset automatically.
   Supports fresh installation or upgrade of the matching guarded draft install.
   Existing gateway backup/hash guards apply. Never run with an open transaction. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF @@TRANCOUNT<>0 THROW 53620,'RUN_WITHOUT_OPEN_TRANSACTION',1;
IF OBJECT_ID(N'studio.dataset_row_policy',N'U') IS NULL
BEGIN
 EXEC sys.sp_executesql N'/* DRAFT ONLY: metadata and signed BEAM route. Policies cannot be enabled.
   Do not install before the whole-system row-access enforcement is ready.
   No dataset contents or existing privileges are changed. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53620,''RUN_WITHOUT_OPEN_TRANSACTION'',1;
BEGIN TRY
 BEGIN TRAN;
 IF DB_ID(N''BI'') IS NULL OR OBJECT_ID(N''studio.fnStudioAccessLevel'') IS NULL
  OR OBJECT_ID(N''studio.fnObjectAccessHmac256'') IS NULL OR OBJECT_ID(N''studio.object_access_rpc_key'',N''U'') IS NULL
  OR OBJECT_ID(N''studio.object_access_rpc_nonce'',N''U'') IS NULL THROW 53621,''ROW_ACCESS_PREREQUISITES_REQUIRED'',1;
 IF OBJECT_ID(N''studio.dataset_row_policy'') IS NOT NULL OR OBJECT_ID(N''studio.dataset_row_policy_grant'') IS NOT NULL
  OR OBJECT_ID(N''studio.dataset_row_policy_audit'') IS NOT NULL
  OR OBJECT_ID(N''studio.dataset_row_access_gateway_backup'') IS NOT NULL THROW 53622,''EXISTING_ROW_ACCESS_OBJECT_REVIEW_REQUIRED'',1;
 DECLARE @before nvarchar(max),@after nvarchar(max),@installed nvarchar(max),@statement nvarchar(max),
  @marker int,@declaration int,@a int,@b int,
  @needle nvarchar(128)=N''IF @Mode = ''''CoreStudioObjectAccess'''''',
  @insert nvarchar(max)=N''IF @Mode = ''''CoreStudioDatasetRowAccess'''' BEGIN EXEC [CoreAnalytics].studio.spDatasetRowAccessRpc @Payload=@Payload; RETURN; END;''+CHAR(10);
 SELECT @before=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
  JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N''dbo'' AND o.name=N''spDashboard'' AND o.type=''P'';
 IF @before IS NULL OR CONVERT(varchar(64),HASHBYTES(''SHA2_256'',CONVERT(varbinary(max),@before)),2)
  <> ''B4C386BDDD6EC1CE755CA460A741C36ED5E9FE1D8D4909CF2F32AE8F72599656'' THROW 53623,''ROW_ACCESS_UNREVIEWED_GATEWAY'',1;
 IF NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE database_name=N''BI'' AND object_name=N''dbo.spDashboard'' AND DATALENGTH(installed_definition)=DATALENGTH(@before)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@before COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.designer_gateway_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE object_name=N''BI.dbo.spDashboard'' AND DATALENGTH(installed_definition)=DATALENGTH(@before)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@before COLLATE Latin1_General_100_BIN2)
  THROW 53624,''ROW_ACCESS_GATEWAY_BACKUP_MISMATCH'',1;
 SET @declaration=CHARINDEX(N''CREATE PROCEDURE [dbo].[spDashboard]'',@before);
 IF @declaration=0 SET @declaration=CHARINDEX(N''ALTER PROCEDURE [dbo].[spDashboard]'',@before);
 SET @marker=CHARINDEX(@needle,@before);
 IF @declaration=0 OR @marker<=@declaration OR CHARINDEX(@needle,@before,@marker+1)>0 OR CHARINDEX(N''CoreStudioDatasetRowAccess'',@before)>0
  THROW 53625,''ROW_ACCESS_GATEWAY_ANCHOR_INVALID'',1;
 SET @after=STUFF(@before,@marker,0,@insert);
 IF SUBSTRING(@after,@declaration,6)=N''CREATE'' SET @after=STUFF(@after,@declaration,6,N''ALTER'');
 EXEC sys.sp_executesql N''/* DRAFT SOURCE ONLY — do not run independently.
   Deployment must be atomic with the signed gateway and fail-closed coverage. */
CREATE TABLE studio.dataset_row_policy (
 dataset_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy PRIMARY KEY,
 column_name nvarchar(128) NOT NULL,
 enabled bit NOT NULL CONSTRAINT DF_dataset_row_policy_enabled DEFAULT 0,
 version int NOT NULL CONSTRAINT DF_dataset_row_policy_version DEFAULT 1,
 updated_by uniqueidentifier NOT NULL,
 updated_at_utc datetime2(3) NOT NULL CONSTRAINT DF_dataset_row_policy_updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_dataset_row_policy_dataset FOREIGN KEY(dataset_id) REFERENCES studio.dataset(dataset_id) ON DELETE CASCADE,
 CONSTRAINT FK_dataset_row_policy_user FOREIGN KEY(updated_by) REFERENCES dbo.core_user(user_id),
 CONSTRAINT CK_dataset_row_policy_column CHECK(DATALENGTH(column_name)>0),
 CONSTRAINT CK_dataset_row_policy_version CHECK(version>0)
);
CREATE TABLE studio.dataset_row_policy_grant (
 grant_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy_grant PRIMARY KEY DEFAULT NEWID(),
 dataset_id uniqueidentifier NOT NULL,
 principal_type varchar(8) NOT NULL,
 principal_id uniqueidentifier NOT NULL,
 allowed_value nvarchar(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
 CONSTRAINT FK_dataset_row_policy_grant_policy FOREIGN KEY(dataset_id) REFERENCES studio.dataset_row_policy(dataset_id) ON DELETE CASCADE,
 CONSTRAINT CK_dataset_row_policy_principal CHECK(principal_type IN (''''USER'''',''''GROUP'''')),
 CONSTRAINT CK_dataset_row_policy_value CHECK(DATALENGTH(allowed_value)>0)
);
CREATE INDEX IX_dataset_row_policy_grant_resolve ON studio.dataset_row_policy_grant(dataset_id,principal_type,principal_id) INCLUDE(allowed_value);
CREATE TABLE studio.dataset_row_policy_audit (
 audit_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy_audit PRIMARY KEY DEFAULT NEWID(),
 dataset_id uniqueidentifier NOT NULL,
 actor_user_id uniqueidentifier NOT NULL,
 action_type varchar(12) NOT NULL,
 previous_version int NULL,
 new_version int NOT NULL,
 occurred_at_utc datetime2(3) NOT NULL CONSTRAINT DF_dataset_row_policy_audit_at DEFAULT SYSUTCDATETIME(),
 CONSTRAINT CK_dataset_row_policy_audit_action CHECK(action_type IN (''''CREATE'''',''''UPDATE'''',''''ENABLE'''',''''DISABLE''''))
);
'';
 EXEC sys.sp_executesql N''/* DEV TRIAL SOURCE — install through the guarded trial installer.
   ENABLE/DISABLE require owner identity and an exact saved policy version. */
CREATE OR ALTER PROCEDURE studio.spDatasetRowAccessRpc @Payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @Request nvarchar(max), @IssuedAt varchar(19), @NonceText varchar(36), @Signature varchar(64),
  @Nonce uniqueidentifier, @Issued datetime2(0), @Secret varbinary(32), @Expected varchar(64);
 IF ISJSON(@Payload)<>1 THROW 53600,''''ROW_ACCESS_ENVELOPE_INVALID'''',1;
 SELECT @Request=req,@IssuedAt=issued,@NonceText=nonce,@Signature=signature
 FROM OPENJSON(@Payload) WITH (req nvarchar(max) ''''$.Request'''',issued varchar(19) ''''$.IssuedAtUtc'''',
                              nonce varchar(36) ''''$.Nonce'''',signature varchar(64) ''''$.Signature'''');
 SET @Nonce=TRY_CONVERT(uniqueidentifier,@NonceText); SET @Issued=TRY_CONVERT(datetime2(0),@IssuedAt,126);
 IF @Request IS NULL OR ISJSON(@Request)<>1 OR @Nonce IS NULL OR @Issued IS NULL
  OR @NonceText COLLATE Latin1_General_100_BIN2<>LOWER(CONVERT(varchar(36),@Nonce)) COLLATE Latin1_General_100_BIN2
  OR LEN(@IssuedAt)<>19 OR @Signature IS NULL OR LEN(@Signature)<>64 OR ABS(DATEDIFF(SECOND,@Issued,SYSUTCDATETIME()))>120
  THROW 53600,''''ROW_ACCESS_ENVELOPE_INVALID'''',1;
 SELECT @Secret=key_bytes FROM studio.object_access_rpc_key WHERE key_id=1 AND enabled=1;
 IF @Secret IS NULL THROW 53601,''''ROW_ACCESS_GATEWAY_DISABLED'''',1;
 SET @Expected=studio.fnObjectAccessHmac256(@Secret,CONVERT(nvarchar(max),@IssuedAt)+N''''|''''+CONVERT(nvarchar(max),@NonceText)+N''''|''''+@Request);
 IF @Expected IS NULL OR UPPER(@Signature) COLLATE Latin1_General_100_BIN2<>UPPER(@Expected) COLLATE Latin1_General_100_BIN2
  THROW 53602,''''ROW_ACCESS_SIGNATURE_INVALID'''',1;

 DECLARE @Purpose varchar(40),@Action varchar(24),@Actor uniqueidentifier,@Dataset uniqueidentifier,
  @Pipeline uniqueidentifier,@PipelineVersion int,@Column nvarchar(128),@Enabled bit,@values nvarchar(max),@json nvarchar(max),@version int;
 SELECT @Purpose=purpose,@Action=action,@Actor=TRY_CONVERT(uniqueidentifier,actor),@Dataset=TRY_CONVERT(uniqueidentifier,dataset),
  @Pipeline=TRY_CONVERT(uniqueidentifier,pipeline),@PipelineVersion=pipeline_version
 FROM OPENJSON(@Request) WITH (purpose varchar(40) ''''$.Purpose'''',action varchar(24) ''''$.Action'''',
  actor varchar(36) ''''$.ActorUserID'''',dataset varchar(36) ''''$.DatasetID'''',pipeline varchar(36) ''''$.PipelineID'''',pipeline_version int ''''$.PipelineVersion'''');
 IF @Purpose IS NULL OR @Purpose COLLATE Latin1_General_100_BIN2<>''''DATASET_ROW_ACCESS_V1'''' COLLATE Latin1_General_100_BIN2
  OR @Action IS NULL OR @Action NOT IN (''''RESOLVE'''',''''GET'''',''''SET'''',''''ENABLE'''',''''DISABLE'''',''''PIPELINE_SOURCE_STATUS'''') OR @Actor IS NULL OR @Dataset IS NULL
  THROW 53603,''''ROW_ACCESS_REQUEST_INVALID'''',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.core_user WHERE user_id=@Actor AND is_active=1 AND ISNULL(is_locked,0)=0)
  THROW 53604,''''ROW_ACCESS_ACTOR_INACTIVE'''',1;
 BEGIN TRY
  BEGIN TRAN;
  IF EXISTS(SELECT 1 FROM studio.object_access_rpc_nonce WITH(UPDLOCK,HOLDLOCK) WHERE nonce_id=@Nonce)
   THROW 53605,''''ROW_ACCESS_NONCE_REPLAY'''',1;
  INSERT studio.object_access_rpc_nonce(nonce_id) VALUES(@Nonce);
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;

 BEGIN TRY
  BEGIN TRAN;
  IF @Action=''''PIPELINE_SOURCE_STATUS''''
  BEGIN
   /* Check only the protection state of a dataset actually named by this
      accessible, immutable pipeline version; never return policy values. */
   IF @Pipeline IS NULL OR @PipelineVersion IS NULL OR @PipelineVersion<1
    OR ISNULL(studio.fnStudioAccessLevel(@Actor,''''PIPELINE'''',@Pipeline),0)<10
    OR NOT EXISTS(SELECT 1 FROM studio.pipeline_version v WITH(HOLDLOCK)
     CROSS APPLY OPENJSON(v.graph_json,''''$.graph.sources'''') WITH(kind varchar(20) ''''$.kind'''',dataset_id varchar(36) ''''$.dataset_id'''') src
     WHERE v.pipeline_id=@Pipeline AND v.version=@PipelineVersion AND src.kind=''''dataset''''
      AND TRY_CONVERT(uniqueidentifier,src.dataset_id)=@Dataset)
     THROW 53606,''''ROW_ACCESS_DATASET_DENIED'''',1;
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_SOURCE_STATUS'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,
    CAST(CASE WHEN EXISTS(SELECT 1 FROM studio.dataset_row_policy WITH(HOLDLOCK)
      WHERE dataset_id=@Dataset AND enabled=1) THEN 1 ELSE 0 END AS bit) AS protected;
   COMMIT;
   RETURN;
  END;
  IF ISNULL(studio.fnStudioAccessLevel(@Actor,''''DATASET'''',@Dataset),0)<10
   THROW 53606,''''ROW_ACCESS_DATASET_DENIED'''',1;
  IF @Action IN (''''GET'''',''''SET'''',''''ENABLE'''',''''DISABLE'''') AND NOT EXISTS(SELECT 1 FROM studio.object_ownership WITH(HOLDLOCK)
       WHERE object_type=''''DATASET'''' AND object_id=@Dataset AND owner_user_id=@Actor)
   THROW 53607,''''ROW_ACCESS_OWNER_REQUIRED'''',1;
  SELECT @Column=column_name,@Enabled=enabled,@version=version
   FROM studio.dataset_row_policy WITH(UPDLOCK,HOLDLOCK) WHERE dataset_id=@Dataset;
  IF @Action IN (''''ENABLE'''',''''DISABLE'''')
  BEGIN
   DECLARE @ActivationVersion int=TRY_CONVERT(int,JSON_VALUE(@Request,''''$.ExpectedVersion''''));
   IF @version IS NULL THROW 53611,''''ROW_ACCESS_POLICY_NOT_FOUND'''',1;
   IF @ActivationVersion IS NULL OR @ActivationVersion<>@version THROW 53610,''''ROW_ACCESS_VERSION_CONFLICT'''',1;
   IF @Action=''''ENABLE'''' AND NOT EXISTS(SELECT 1 FROM studio.dataset_row_policy_grant WITH(HOLDLOCK) WHERE dataset_id=@Dataset)
    THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   SET @Enabled=CASE WHEN @Action=''''ENABLE'''' THEN 1 ELSE 0 END;
   UPDATE studio.dataset_row_policy SET enabled=@Enabled,version=@version+1,updated_by=@Actor,updated_at_utc=SYSUTCDATETIME()
    WHERE dataset_id=@Dataset;
   INSERT studio.dataset_row_policy_audit(dataset_id,actor_user_id,action_type,previous_version,new_version)
    VALUES(@Dataset,@Actor,@Action,@version,@version+1);
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_STATE_SAVED'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,@version+1 AS version,@Enabled AS enabled;
   COMMIT;
   RETURN;
  END;
  IF @Action=''''SET''''
  BEGIN
   /* Only drafts can be saved until every data path enforces row access. */
   IF @Enabled=1 THROW 53608,''''ROW_ACCESS_ENFORCEMENT_NOT_READY'''',1;
   DECLARE @InputColumn nvarchar(max),@ExpectedVersion int,@EnabledInput int,@Items nvarchar(max);
   SELECT @InputColumn=column_name,@ExpectedVersion=expected_version,@EnabledInput=enabled,@Items=items
   FROM OPENJSON(@Request) WITH (column_name nvarchar(max) ''''$.Column'''',expected_version int ''''$.ExpectedVersion'''',
     enabled int ''''$.Enabled'''',items nvarchar(max) ''''$.Items'''' AS JSON);
   IF @EnabledInput IS NULL OR @EnabledInput<>0 THROW 53608,''''ROW_ACCESS_ENFORCEMENT_NOT_READY'''',1;
   IF @InputColumn IS NULL OR DATALENGTH(@InputColumn)=0 OR DATALENGTH(@InputColumn)>256
     OR @ExpectedVersion IS NULL OR @ExpectedVersion<0 OR @Items IS NULL OR ISJSON(@Items)<>1
     OR LEFT(LTRIM(@Items),1)<>N''''['''' OR DATALENGTH(@Items)>1048576
     THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   IF EXISTS(SELECT 1 FROM OPENJSON(@Items) WHERE [type]<>5) OR (SELECT COUNT_BIG(*) FROM OPENJSON(@Items))>1000
     THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   DECLARE @grants TABLE(principal_type varchar(8),principal_id uniqueidentifier,allowed_value nvarchar(max));
   INSERT @grants(principal_type,principal_id,allowed_value)
   SELECT x.principal_type,TRY_CONVERT(uniqueidentifier,x.principal_id),x.allowed_value
   FROM OPENJSON(@Items) j CROSS APPLY OPENJSON(j.[value]) WITH
    (principal_type varchar(8) ''''$.principal_type'''',principal_id varchar(36) ''''$.principal_id'''',allowed_value nvarchar(max) ''''$.value'''') x;
   IF EXISTS(SELECT 1 FROM @grants WHERE principal_type IS NULL OR principal_type NOT IN (''''USER'''',''''GROUP'''')
      OR principal_id IS NULL OR allowed_value IS NULL OR DATALENGTH(allowed_value)=0 OR DATALENGTH(allowed_value)>512)
     OR EXISTS(SELECT 1 FROM @grants g WHERE
      (g.principal_type=''''USER'''' AND NOT EXISTS(SELECT 1 FROM dbo.core_user u WITH(HOLDLOCK)
       WHERE u.user_id=g.principal_id AND u.is_active=1 AND ISNULL(u.is_locked,0)=0)) OR
      (g.principal_type=''''GROUP'''' AND NOT EXISTS(SELECT 1 FROM dbo.core_group c WITH(HOLDLOCK)
       WHERE c.group_id=g.principal_id AND c.is_active=1)))
    THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   IF ISNULL(@version,0)<>@ExpectedVersion THROW 53610,''''ROW_ACCESS_VERSION_CONFLICT'''',1;
   IF @version IS NULL
   BEGIN
    SET @version=1;
    INSERT studio.dataset_row_policy(dataset_id,column_name,enabled,version,updated_by)
     VALUES(@Dataset,@InputColumn,0,@version,@Actor);
   END
   ELSE
   BEGIN
    SET @version=@version+1;
    UPDATE studio.dataset_row_policy SET column_name=@InputColumn,enabled=0,version=@version,
      updated_by=@Actor,updated_at_utc=SYSUTCDATETIME() WHERE dataset_id=@Dataset;
    DELETE studio.dataset_row_policy_grant WHERE dataset_id=@Dataset;
   END;
   INSERT studio.dataset_row_policy_grant(dataset_id,principal_type,principal_id,allowed_value)
    SELECT @Dataset,principal_type,principal_id,CONVERT(nvarchar(256),allowed_value) FROM @grants;
   INSERT studio.dataset_row_policy_audit(dataset_id,actor_user_id,action_type,previous_version,new_version)
    VALUES(@Dataset,@Actor,CASE WHEN @ExpectedVersion=0 THEN ''''CREATE'''' ELSE ''''UPDATE'''' END,NULLIF(@ExpectedVersion,0),@version);
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_DRAFT_SAVED'''' AS code,
     CONVERT(varchar(36),@Dataset) AS dataset_id,@version AS version;
   COMMIT;
   RETURN;
  END;
  IF @Action=''''GET''''
  BEGIN
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_INFO'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,@Column AS column_name,@Enabled AS enabled,@version AS version,
    (SELECT principal_type,CONVERT(varchar(36),principal_id) AS principal_id,allowed_value
     FROM studio.dataset_row_policy_grant WITH(HOLDLOCK) WHERE dataset_id=@Dataset
     ORDER BY principal_type,principal_id,allowed_value FOR JSON PATH) AS grants_json;
   COMMIT;
   RETURN;
  END;
  IF ISNULL(@Enabled,0)=0 SET @json=N''''{"protected":false}'''';
  ELSE
  BEGIN
   /* Matching user and active group filters combine as a union.
      No matching configuration means no additional dataset filter.
      Dataset object access is still required above. */
   SELECT @values=STUFF((SELECT N'''',"''''+STRING_ESCAPE(x.allowed_value,''''json'''')+N''''"''''
     FROM (SELECT g.allowed_value COLLATE Latin1_General_100_BIN2 AS allowed_value
      FROM studio.dataset_row_policy_grant g WITH(HOLDLOCK)
      WHERE g.dataset_id=@Dataset AND ((g.principal_type=''''USER'''' AND g.principal_id=@Actor)
       OR (g.principal_type=''''GROUP'''' AND EXISTS(SELECT 1 FROM dbo.core_user_group ug WITH(HOLDLOCK)
        JOIN dbo.core_group gr WITH(HOLDLOCK) ON gr.group_id=ug.group_id AND gr.is_active=1
        WHERE ug.user_id=@Actor AND ug.group_id=g.principal_id)))) x
     ORDER BY x.allowed_value FOR XML PATH(''''''''),TYPE).value(''''.'''',''''nvarchar(max)''''),1,1,N'''''''');
   IF NULLIF(@values,N'''''''') IS NULL SET @json=N''''{"protected":false}'''';
   ELSE SET @json=N''''{"protected":true,"column":"''''+STRING_ESCAPE(@Column,''''json'''')+N''''","values":[''''+@values+N'''']}'''';
  END;
  SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_RESOLVED'''' AS code,
   CONVERT(varchar(36),@Dataset) AS dataset_id,@version AS policy_version,@json AS policy_json;
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;
END;
'';
 CREATE TABLE studio.dataset_row_access_gateway_backup(previous_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NOT NULL,
   installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 SET @statement=N''USE [BI]; EXEC sys.sp_executesql @body;'';
 EXEC sys.sp_executesql @statement,N''@body nvarchar(max)'',@after;
 SELECT @installed=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
  JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N''dbo'' AND o.name=N''spDashboard'' AND o.type=''P'';
 SET @a=CHARINDEX(N''@Mode'',@after); SET @b=CHARINDEX(N''@Mode'',@installed);
 IF @installed IS NULL OR @a=0 OR @b=0 OR DATALENGTH(SUBSTRING(@after,@a,LEN(@after)))<>DATALENGTH(SUBSTRING(@installed,@b,LEN(@installed)))
  OR SUBSTRING(@after,@a,LEN(@after)) COLLATE Latin1_General_100_BIN2<>SUBSTRING(@installed,@b,LEN(@installed)) COLLATE Latin1_General_100_BIN2
  THROW 53626,''ROW_ACCESS_GATEWAY_VERIFY_FAILED'',1;
 INSERT studio.dataset_row_access_gateway_backup(previous_definition,installed_definition) VALUES(@before,@installed);
 UPDATE studio.phase2d8_dataplane_backup SET installed_definition=@installed WHERE database_name=N''BI'' AND object_name=N''dbo.spDashboard'';
 UPDATE studio.designer_gateway_backup SET installed_definition=@installed WHERE object_name=N''BI.dbo.spDashboard'';
 COMMIT;
 SELECT (SELECT N''ROW_ACCESS_TRIAL_INSTALLED_POLICIES_REMAIN_DISABLED'' AS [status],SYSUTCDATETIME() AS [verified_at_utc]
  FOR XML PATH(''dataset_row_access_install''),TYPE) AS [OPEN_AND_SAVE_XML];
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
';
END
ELSE
BEGIN
 EXEC sys.sp_executesql N'
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRAN;
 IF OBJECT_ID(N''studio.dataset_row_policy_grant'',N''U'') IS NULL
  OR OBJECT_ID(N''studio.dataset_row_policy_audit'',N''U'') IS NULL
  OR OBJECT_ID(N''studio.dataset_row_access_gateway_backup'',N''U'') IS NULL
  THROW 53630,''ROW_ACCESS_PARTIAL_INSTALL_REVIEW_REQUIRED'',1;
 IF EXISTS(SELECT 1 FROM studio.dataset_row_policy WITH(UPDLOCK,HOLDLOCK) WHERE enabled=1)
  THROW 53631,''DISABLE_POLICIES_BEFORE_UPGRADE'',1;
 DECLARE @gateway nvarchar(max),@before nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N''studio.spDatasetRowAccessRpc''));
 SELECT @gateway=m.definition FROM BI.sys.sql_modules m JOIN BI.sys.objects o ON o.object_id=m.object_id
 JOIN BI.sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N''dbo'' AND o.name=N''spDashboard'' AND o.type=''P'';
 IF @before IS NULL OR @gateway IS NULL OR CHARINDEX(N''CoreStudioDatasetRowAccess'',@gateway)=0
  THROW 53632,''ROW_ACCESS_GATEWAY_NOT_INSTALLED'',1;
 IF NOT EXISTS(SELECT 1 FROM studio.dataset_row_access_gateway_backup WITH(UPDLOCK,HOLDLOCK)
  WHERE DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE database_name=N''BI'' AND object_name=N''dbo.spDashboard'' AND DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.designer_gateway_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE object_name=N''BI.dbo.spDashboard'' AND DATALENGTH(installed_definition)=DATALENGTH(@gateway)
   AND installed_definition COLLATE Latin1_General_100_BIN2=@gateway COLLATE Latin1_General_100_BIN2)
  THROW 53633,''ROW_ACCESS_GATEWAY_BACKUP_MISMATCH'',1;
 IF OBJECT_ID(N''studio.dataset_row_access_trial_backup'',N''U'') IS NULL
  CREATE TABLE studio.dataset_row_access_trial_backup(previous_definition nvarchar(max) NOT NULL,installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT studio.dataset_row_access_trial_backup(previous_definition) VALUES(@before);
 ALTER TABLE studio.dataset_row_policy_audit DROP CONSTRAINT CK_dataset_row_policy_audit_action;
 ALTER TABLE studio.dataset_row_policy_audit WITH CHECK ADD CONSTRAINT CK_dataset_row_policy_audit_action
  CHECK(action_type IN (''CREATE'',''UPDATE'',''ENABLE'',''DISABLE''));
 EXEC sys.sp_executesql N''/* DEV TRIAL SOURCE — install through the guarded trial installer.
   ENABLE/DISABLE require owner identity and an exact saved policy version. */
CREATE OR ALTER PROCEDURE studio.spDatasetRowAccessRpc @Payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @Request nvarchar(max), @IssuedAt varchar(19), @NonceText varchar(36), @Signature varchar(64),
  @Nonce uniqueidentifier, @Issued datetime2(0), @Secret varbinary(32), @Expected varchar(64);
 IF ISJSON(@Payload)<>1 THROW 53600,''''ROW_ACCESS_ENVELOPE_INVALID'''',1;
 SELECT @Request=req,@IssuedAt=issued,@NonceText=nonce,@Signature=signature
 FROM OPENJSON(@Payload) WITH (req nvarchar(max) ''''$.Request'''',issued varchar(19) ''''$.IssuedAtUtc'''',
                              nonce varchar(36) ''''$.Nonce'''',signature varchar(64) ''''$.Signature'''');
 SET @Nonce=TRY_CONVERT(uniqueidentifier,@NonceText); SET @Issued=TRY_CONVERT(datetime2(0),@IssuedAt,126);
 IF @Request IS NULL OR ISJSON(@Request)<>1 OR @Nonce IS NULL OR @Issued IS NULL
  OR @NonceText COLLATE Latin1_General_100_BIN2<>LOWER(CONVERT(varchar(36),@Nonce)) COLLATE Latin1_General_100_BIN2
  OR LEN(@IssuedAt)<>19 OR @Signature IS NULL OR LEN(@Signature)<>64 OR ABS(DATEDIFF(SECOND,@Issued,SYSUTCDATETIME()))>120
  THROW 53600,''''ROW_ACCESS_ENVELOPE_INVALID'''',1;
 SELECT @Secret=key_bytes FROM studio.object_access_rpc_key WHERE key_id=1 AND enabled=1;
 IF @Secret IS NULL THROW 53601,''''ROW_ACCESS_GATEWAY_DISABLED'''',1;
 SET @Expected=studio.fnObjectAccessHmac256(@Secret,CONVERT(nvarchar(max),@IssuedAt)+N''''|''''+CONVERT(nvarchar(max),@NonceText)+N''''|''''+@Request);
 IF @Expected IS NULL OR UPPER(@Signature) COLLATE Latin1_General_100_BIN2<>UPPER(@Expected) COLLATE Latin1_General_100_BIN2
  THROW 53602,''''ROW_ACCESS_SIGNATURE_INVALID'''',1;

 DECLARE @Purpose varchar(40),@Action varchar(24),@Actor uniqueidentifier,@Dataset uniqueidentifier,
  @Pipeline uniqueidentifier,@PipelineVersion int,@Column nvarchar(128),@Enabled bit,@values nvarchar(max),@json nvarchar(max),@version int;
 SELECT @Purpose=purpose,@Action=action,@Actor=TRY_CONVERT(uniqueidentifier,actor),@Dataset=TRY_CONVERT(uniqueidentifier,dataset),
  @Pipeline=TRY_CONVERT(uniqueidentifier,pipeline),@PipelineVersion=pipeline_version
 FROM OPENJSON(@Request) WITH (purpose varchar(40) ''''$.Purpose'''',action varchar(24) ''''$.Action'''',
  actor varchar(36) ''''$.ActorUserID'''',dataset varchar(36) ''''$.DatasetID'''',pipeline varchar(36) ''''$.PipelineID'''',pipeline_version int ''''$.PipelineVersion'''');
 IF @Purpose IS NULL OR @Purpose COLLATE Latin1_General_100_BIN2<>''''DATASET_ROW_ACCESS_V1'''' COLLATE Latin1_General_100_BIN2
  OR @Action IS NULL OR @Action NOT IN (''''RESOLVE'''',''''GET'''',''''SET'''',''''ENABLE'''',''''DISABLE'''',''''PIPELINE_SOURCE_STATUS'''') OR @Actor IS NULL OR @Dataset IS NULL
  THROW 53603,''''ROW_ACCESS_REQUEST_INVALID'''',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.core_user WHERE user_id=@Actor AND is_active=1 AND ISNULL(is_locked,0)=0)
  THROW 53604,''''ROW_ACCESS_ACTOR_INACTIVE'''',1;
 BEGIN TRY
  BEGIN TRAN;
  IF EXISTS(SELECT 1 FROM studio.object_access_rpc_nonce WITH(UPDLOCK,HOLDLOCK) WHERE nonce_id=@Nonce)
   THROW 53605,''''ROW_ACCESS_NONCE_REPLAY'''',1;
  INSERT studio.object_access_rpc_nonce(nonce_id) VALUES(@Nonce);
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;

 BEGIN TRY
  BEGIN TRAN;
  IF @Action=''''PIPELINE_SOURCE_STATUS''''
  BEGIN
   /* Check only the protection state of a dataset actually named by this
      accessible, immutable pipeline version; never return policy values. */
   IF @Pipeline IS NULL OR @PipelineVersion IS NULL OR @PipelineVersion<1
    OR ISNULL(studio.fnStudioAccessLevel(@Actor,''''PIPELINE'''',@Pipeline),0)<10
    OR NOT EXISTS(SELECT 1 FROM studio.pipeline_version v WITH(HOLDLOCK)
     CROSS APPLY OPENJSON(v.graph_json,''''$.graph.sources'''') WITH(kind varchar(20) ''''$.kind'''',dataset_id varchar(36) ''''$.dataset_id'''') src
     WHERE v.pipeline_id=@Pipeline AND v.version=@PipelineVersion AND src.kind=''''dataset''''
      AND TRY_CONVERT(uniqueidentifier,src.dataset_id)=@Dataset)
     THROW 53606,''''ROW_ACCESS_DATASET_DENIED'''',1;
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_SOURCE_STATUS'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,
    CAST(CASE WHEN EXISTS(SELECT 1 FROM studio.dataset_row_policy WITH(HOLDLOCK)
      WHERE dataset_id=@Dataset AND enabled=1) THEN 1 ELSE 0 END AS bit) AS protected;
   COMMIT;
   RETURN;
  END;
  IF ISNULL(studio.fnStudioAccessLevel(@Actor,''''DATASET'''',@Dataset),0)<10
   THROW 53606,''''ROW_ACCESS_DATASET_DENIED'''',1;
  IF @Action IN (''''GET'''',''''SET'''',''''ENABLE'''',''''DISABLE'''') AND NOT EXISTS(SELECT 1 FROM studio.object_ownership WITH(HOLDLOCK)
       WHERE object_type=''''DATASET'''' AND object_id=@Dataset AND owner_user_id=@Actor)
   THROW 53607,''''ROW_ACCESS_OWNER_REQUIRED'''',1;
  SELECT @Column=column_name,@Enabled=enabled,@version=version
   FROM studio.dataset_row_policy WITH(UPDLOCK,HOLDLOCK) WHERE dataset_id=@Dataset;
  IF @Action IN (''''ENABLE'''',''''DISABLE'''')
  BEGIN
   DECLARE @ActivationVersion int=TRY_CONVERT(int,JSON_VALUE(@Request,''''$.ExpectedVersion''''));
   IF @version IS NULL THROW 53611,''''ROW_ACCESS_POLICY_NOT_FOUND'''',1;
   IF @ActivationVersion IS NULL OR @ActivationVersion<>@version THROW 53610,''''ROW_ACCESS_VERSION_CONFLICT'''',1;
   IF @Action=''''ENABLE'''' AND NOT EXISTS(SELECT 1 FROM studio.dataset_row_policy_grant WITH(HOLDLOCK) WHERE dataset_id=@Dataset)
    THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   SET @Enabled=CASE WHEN @Action=''''ENABLE'''' THEN 1 ELSE 0 END;
   UPDATE studio.dataset_row_policy SET enabled=@Enabled,version=@version+1,updated_by=@Actor,updated_at_utc=SYSUTCDATETIME()
    WHERE dataset_id=@Dataset;
   INSERT studio.dataset_row_policy_audit(dataset_id,actor_user_id,action_type,previous_version,new_version)
    VALUES(@Dataset,@Actor,@Action,@version,@version+1);
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_STATE_SAVED'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,@version+1 AS version,@Enabled AS enabled;
   COMMIT;
   RETURN;
  END;
  IF @Action=''''SET''''
  BEGIN
   /* Only drafts can be saved until every data path enforces row access. */
   IF @Enabled=1 THROW 53608,''''ROW_ACCESS_ENFORCEMENT_NOT_READY'''',1;
   DECLARE @InputColumn nvarchar(max),@ExpectedVersion int,@EnabledInput int,@Items nvarchar(max);
   SELECT @InputColumn=column_name,@ExpectedVersion=expected_version,@EnabledInput=enabled,@Items=items
   FROM OPENJSON(@Request) WITH (column_name nvarchar(max) ''''$.Column'''',expected_version int ''''$.ExpectedVersion'''',
     enabled int ''''$.Enabled'''',items nvarchar(max) ''''$.Items'''' AS JSON);
   IF @EnabledInput IS NULL OR @EnabledInput<>0 THROW 53608,''''ROW_ACCESS_ENFORCEMENT_NOT_READY'''',1;
   IF @InputColumn IS NULL OR DATALENGTH(@InputColumn)=0 OR DATALENGTH(@InputColumn)>256
     OR @ExpectedVersion IS NULL OR @ExpectedVersion<0 OR @Items IS NULL OR ISJSON(@Items)<>1
     OR LEFT(LTRIM(@Items),1)<>N''''['''' OR DATALENGTH(@Items)>1048576
     THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   IF EXISTS(SELECT 1 FROM OPENJSON(@Items) WHERE [type]<>5) OR (SELECT COUNT_BIG(*) FROM OPENJSON(@Items))>1000
     THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   DECLARE @grants TABLE(principal_type varchar(8),principal_id uniqueidentifier,allowed_value nvarchar(max));
   INSERT @grants(principal_type,principal_id,allowed_value)
   SELECT x.principal_type,TRY_CONVERT(uniqueidentifier,x.principal_id),x.allowed_value
   FROM OPENJSON(@Items) j CROSS APPLY OPENJSON(j.[value]) WITH
    (principal_type varchar(8) ''''$.principal_type'''',principal_id varchar(36) ''''$.principal_id'''',allowed_value nvarchar(max) ''''$.value'''') x;
   IF EXISTS(SELECT 1 FROM @grants WHERE principal_type IS NULL OR principal_type NOT IN (''''USER'''',''''GROUP'''')
      OR principal_id IS NULL OR allowed_value IS NULL OR DATALENGTH(allowed_value)=0 OR DATALENGTH(allowed_value)>512)
     OR EXISTS(SELECT 1 FROM @grants g WHERE
      (g.principal_type=''''USER'''' AND NOT EXISTS(SELECT 1 FROM dbo.core_user u WITH(HOLDLOCK)
       WHERE u.user_id=g.principal_id AND u.is_active=1 AND ISNULL(u.is_locked,0)=0)) OR
      (g.principal_type=''''GROUP'''' AND NOT EXISTS(SELECT 1 FROM dbo.core_group c WITH(HOLDLOCK)
       WHERE c.group_id=g.principal_id AND c.is_active=1)))
    THROW 53609,''''ROW_ACCESS_INPUT_INVALID'''',1;
   IF ISNULL(@version,0)<>@ExpectedVersion THROW 53610,''''ROW_ACCESS_VERSION_CONFLICT'''',1;
   IF @version IS NULL
   BEGIN
    SET @version=1;
    INSERT studio.dataset_row_policy(dataset_id,column_name,enabled,version,updated_by)
     VALUES(@Dataset,@InputColumn,0,@version,@Actor);
   END
   ELSE
   BEGIN
    SET @version=@version+1;
    UPDATE studio.dataset_row_policy SET column_name=@InputColumn,enabled=0,version=@version,
      updated_by=@Actor,updated_at_utc=SYSUTCDATETIME() WHERE dataset_id=@Dataset;
    DELETE studio.dataset_row_policy_grant WHERE dataset_id=@Dataset;
   END;
   INSERT studio.dataset_row_policy_grant(dataset_id,principal_type,principal_id,allowed_value)
    SELECT @Dataset,principal_type,principal_id,CONVERT(nvarchar(256),allowed_value) FROM @grants;
   INSERT studio.dataset_row_policy_audit(dataset_id,actor_user_id,action_type,previous_version,new_version)
    VALUES(@Dataset,@Actor,CASE WHEN @ExpectedVersion=0 THEN ''''CREATE'''' ELSE ''''UPDATE'''' END,NULLIF(@ExpectedVersion,0),@version);
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_DRAFT_SAVED'''' AS code,
     CONVERT(varchar(36),@Dataset) AS dataset_id,@version AS version;
   COMMIT;
   RETURN;
  END;
  IF @Action=''''GET''''
  BEGIN
   SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_INFO'''' AS code,
    CONVERT(varchar(36),@Dataset) AS dataset_id,@Column AS column_name,@Enabled AS enabled,@version AS version,
    (SELECT principal_type,CONVERT(varchar(36),principal_id) AS principal_id,allowed_value
     FROM studio.dataset_row_policy_grant WITH(HOLDLOCK) WHERE dataset_id=@Dataset
     ORDER BY principal_type,principal_id,allowed_value FOR JSON PATH) AS grants_json;
   COMMIT;
   RETURN;
  END;
  IF ISNULL(@Enabled,0)=0 SET @json=N''''{"protected":false}'''';
  ELSE
  BEGIN
   /* Matching user and active group filters combine as a union.
      No matching configuration means no additional dataset filter.
      Dataset object access is still required above. */
   SELECT @values=STUFF((SELECT N'''',"''''+STRING_ESCAPE(x.allowed_value,''''json'''')+N''''"''''
     FROM (SELECT g.allowed_value COLLATE Latin1_General_100_BIN2 AS allowed_value
      FROM studio.dataset_row_policy_grant g WITH(HOLDLOCK)
      WHERE g.dataset_id=@Dataset AND ((g.principal_type=''''USER'''' AND g.principal_id=@Actor)
       OR (g.principal_type=''''GROUP'''' AND EXISTS(SELECT 1 FROM dbo.core_user_group ug WITH(HOLDLOCK)
        JOIN dbo.core_group gr WITH(HOLDLOCK) ON gr.group_id=ug.group_id AND gr.is_active=1
        WHERE ug.user_id=@Actor AND ug.group_id=g.principal_id)))) x
     ORDER BY x.allowed_value FOR XML PATH(''''''''),TYPE).value(''''.'''',''''nvarchar(max)''''),1,1,N'''''''');
   IF NULLIF(@values,N'''''''') IS NULL SET @json=N''''{"protected":false}'''';
   ELSE SET @json=N''''{"protected":true,"column":"''''+STRING_ESCAPE(@Column,''''json'''')+N''''","values":[''''+@values+N'''']}'''';
  END;
  SELECT CAST(1 AS bit) AS success,''''DATASET_ROW_ACCESS_RESOLVED'''' AS code,
   CONVERT(varchar(36),@Dataset) AS dataset_id,@version AS policy_version,@json AS policy_json;
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH;
END;
'';
 COMMIT;
 SELECT N''ROW_ACCESS_TRIAL_UPGRADED_POLICIES_REMAIN_DISABLED'' AS status;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
';
END;
