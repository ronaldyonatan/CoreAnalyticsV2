/* Migration 031: additive integration metadata and guarded procedure adapters.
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

 DECLARE @ddl_words TABLE(ordinal int PRIMARY KEY,start_pos int,end_pos int,word nvarchar(32));
 DECLARE @ddl_pos int,@ddl_limit int,@ddl_count int,@ddl_depth int,@ddl_start int,
  @ddl_word nvarchar(32),@ddl_first int,@ddl_finish int;


 /* Read-only header regression fixtures: normalize strings, never execute DDL. */
 DECLARE @ddl_fixtures TABLE(id int PRIMARY KEY,source nvarchar(max),expected nvarchar(max));
 INSERT @ddl_fixtures VALUES
 (1,N'CREATE PROCEDURE dbo.p AS SELECT ''CREATE PROCEDURE body'';',N'ALTER PROCEDURE dbo.p AS SELECT ''CREATE PROCEDURE body'';'),
 (2,N'-- CREATE PROCEDURE fake'+CHAR(13)+CHAR(10)+N'  create procedure dbo.p AS SELECT 1;',N'-- CREATE PROCEDURE fake'+CHAR(13)+CHAR(10)+N'  ALTER procedure dbo.p AS SELECT 1;'),
 (3,N'/* outer /* CREATE PROCEDURE fake */ end */'+CHAR(10)+N'CREATE'+CHAR(9)+N'PROC dbo.p AS SELECT 1;',N'/* outer /* CREATE PROCEDURE fake */ end */'+CHAR(10)+N'ALTER'+CHAR(9)+N'PROC dbo.p AS SELECT 1;'),
 (4,NCHAR(65279)+N'  CREATE OR ALTER PROCEDURE dbo.p AS SELECT 1;',NCHAR(65279)+N'  ALTER PROCEDURE dbo.p AS SELECT 1;'),
 (5,N'/* header */ ALTER PROCEDURE dbo.p AS SELECT 1;',N'/* header */ ALTER PROCEDURE dbo.p AS SELECT 1;'),
 (6,N'CREATE /* note */ OR -- note'+CHAR(10)+N'ALTER /* keep */ PROC dbo.p AS SELECT ''CREATE'';',N'ALTER /* keep */ PROC dbo.p AS SELECT ''CREATE'';');
 DECLARE @ddl_test int=1,@ddl_expected nvarchar(max);
 WHILE @ddl_test<=6
 BEGIN
  SELECT @next=source,@ddl_expected=expected FROM @ddl_fixtures WHERE id=@ddl_test;
 
 DELETE FROM @ddl_words;
 SELECT @ddl_pos=1,@ddl_limit=DATALENGTH(@next)/2,@ddl_count=0;
 WHILE @ddl_count<4
 BEGIN
  /* Skip SQL whitespace, BOM, line comments and nested block comments. */
  WHILE @ddl_pos<=@ddl_limit
  BEGIN
   IF UNICODE(SUBSTRING(@next,@ddl_pos,1)) IN (9,10,11,12,13,32,65279)
   BEGIN SET @ddl_pos+=1; CONTINUE; END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'--'
   BEGIN
    WHILE @ddl_pos<=@ddl_limit AND UNICODE(SUBSTRING(@next,@ddl_pos,1)) NOT IN (10,13) SET @ddl_pos+=1;
    CONTINUE;
   END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'/*'
   BEGIN
    SET @ddl_depth=1; SET @ddl_pos+=2;
    WHILE @ddl_depth>0 AND @ddl_pos<=@ddl_limit
    BEGIN
     IF SUBSTRING(@next,@ddl_pos,2)=N'/*' BEGIN SET @ddl_depth+=1; SET @ddl_pos+=2; END
     ELSE IF SUBSTRING(@next,@ddl_pos,2)=N'*/' BEGIN SET @ddl_depth-=1; SET @ddl_pos+=2; END
     ELSE SET @ddl_pos+=1;
    END;
    IF @ddl_depth<>0 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
    CONTINUE;
   END;
   BREAK;
  END;
  SET @ddl_start=@ddl_pos;
  WHILE @ddl_pos<=@ddl_limit AND SUBSTRING(@next,@ddl_pos,1) COLLATE Latin1_General_100_BIN2 LIKE N'[A-Za-z]' SET @ddl_pos+=1;
  IF @ddl_pos=@ddl_start OR @ddl_pos-@ddl_start>32 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
  SET @ddl_word=UPPER(SUBSTRING(@next,@ddl_start,@ddl_pos-@ddl_start));
  SET @ddl_count+=1;
  INSERT @ddl_words VALUES(@ddl_count,@ddl_start,@ddl_pos,@ddl_word);
  IF @ddl_word IN (N'PROC',N'PROCEDURE') BREAK;
 END;
 IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SET @ddl_finish=NULL; END
 ELSE IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=1; END
 ELSE IF @ddl_count=4 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word=N'OR')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=3 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=4 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=3; END
 ELSE THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
 IF @ddl_finish IS NOT NULL
 BEGIN
  SELECT @ddl_first=start_pos FROM @ddl_words WHERE ordinal=1;
  SET @next=STUFF(@next,@ddl_first,@ddl_finish-@ddl_first,N'ALTER');
 END;

  IF DATALENGTH(@next)<>DATALENGTH(@ddl_expected) OR @next COLLATE Latin1_General_100_BIN2<>@ddl_expected COLLATE Latin1_General_100_BIN2
   THROW 53721,'INTEGRATION_HEADER_SELF_TEST_FAILED',1;
  SET @ddl_test+=1;
 END;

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
 EXEC sys.sp_executesql N'CREATE OR ALTER PROCEDURE studio.spTypesenseConnectionRpc @Payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 DECLARE @actor uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@Payload,''$.UserID'')),
  @id uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@Payload,''$.ConnectionID'')),
  @action varchar(10)=JSON_VALUE(@Payload,''$.Action''),@secret varbinary(max),@encoded varchar(max),
  @name nvarchar(150)=JSON_VALUE(@Payload,''$.ConnectionName''),@host nvarchar(255)=JSON_VALUE(@Payload,''$.ServerHost''),
  @port int=TRY_CONVERT(int,JSON_VALUE(@Payload,''$.ServerPort'')),@timeout int=TRY_CONVERT(int,JSON_VALUE(@Payload,''$.ConnectionTimeoutSeconds''));
 IF NOT EXISTS(SELECT 1 FROM dbo.core_user WHERE user_id=@actor AND is_active=1 AND ISNULL(is_locked,0)=0)
  THROW 53700,''INTEGRATION_ACTOR_INVALID'',1;
 IF @action NOT IN (''CREATE'',''UPDATE'') OR @action IS NULL OR NULLIF(@name,N'''') IS NULL OR NULLIF(@host,N'''') IS NULL
  OR @port IS NULL OR @port NOT BETWEEN 1 AND 65535 OR @timeout IS NULL OR @timeout NOT BETWEEN 1 AND 60
  OR ISNULL(JSON_VALUE(@Payload,''$.EncryptTransport''),''false'')<>''true''
  OR ISNULL(JSON_VALUE(@Payload,''$.TrustServerCertificate''),''false'')<>''false''
  THROW 53701,''INTEGRATION_CONNECTION_INVALID'',1;
 SET @encoded=JSON_VALUE(@Payload,''$.EncryptedPasswordBase64'');
 IF @encoded IS NOT NULL SET @secret=CAST(N'''' AS xml).value(''xs:base64Binary(sql:variable("@encoded"))'',''varbinary(max)'');
 BEGIN TRY
  BEGIN TRAN;
  IF @action=''CREATE''
  BEGIN
   IF @secret IS NULL THROW 53702,''INTEGRATION_SECRET_REQUIRED'',1;
   SET @id=NEWID();
   INSERT studio.connection(connection_id,connection_name,connection_type,server_host,server_port,database_name,auth_type,login_username,
    encrypted_password,encryption_key_version,encrypt_transport,trust_server_certificate,connection_timeout_seconds,is_active,created_by)
   VALUES(@id,@name,''TYPESENSE'',@host,@port,N''typesense'',''API_KEY'',N''api-key'',@secret,1,1,0,@timeout,1,CONVERT(nvarchar(100),@actor));
   INSERT studio.object_ownership(object_type,object_id,owner_user_id) VALUES(''CONNECTION'',@id,@actor);
   INSERT studio.object_access_audit(actor_user_id,object_type,object_id,action_type,new_owner_user_id) VALUES(@actor,''CONNECTION'',@id,''CREATE'',@actor);
  END
  ELSE
  BEGIN
   IF ISNULL(studio.fnStudioAccessLevel(@actor,''CONNECTION'',@id),0)<20
    OR NOT EXISTS(SELECT 1 FROM studio.connection WITH(UPDLOCK,HOLDLOCK) WHERE connection_id=@id AND connection_type=''TYPESENSE'')
    THROW 53703,''INTEGRATION_CONNECTION_DENIED'',1;
   UPDATE studio.connection SET connection_name=@name,server_host=@host,server_port=@port,connection_timeout_seconds=@timeout,
    encrypted_password=COALESCE(@secret,encrypted_password),encryption_key_version=1,
    updated_by=CONVERT(nvarchar(100),@actor),updated_at=SYSUTCDATETIME() WHERE connection_id=@id;
   INSERT studio.object_access_audit(actor_user_id,object_type,object_id,action_type) VALUES(@actor,''CONNECTION'',@id,''UPDATE'');
  END;
  COMMIT;
  SELECT CAST(1 AS bit) success,CASE WHEN @action=''CREATE'' THEN ''STUDIO_CONNECTION_CREATED'' ELSE ''STUDIO_CONNECTION_UPDATED'' END code,
   CONVERT(varchar(36),@id) connection_id;
 END TRY
 BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK;
  THROW;
 END CATCH;
END;
';
 SET @marker=CHARINDEX(N'IF @Mode = ''CoreStudioObjectAccess''',@gateway);
 IF @marker=0 OR CHARINDEX(N'CoreStudioTypesenseConnection',@gateway)>0 THROW 53715,'INTEGRATION_GATEWAY_ANCHOR_INVALID',1;
 SET @next=STUFF(@gateway,@marker,0,@hook);

 DELETE FROM @ddl_words;
 SELECT @ddl_pos=1,@ddl_limit=DATALENGTH(@next)/2,@ddl_count=0;
 WHILE @ddl_count<4
 BEGIN
  /* Skip SQL whitespace, BOM, line comments and nested block comments. */
  WHILE @ddl_pos<=@ddl_limit
  BEGIN
   IF UNICODE(SUBSTRING(@next,@ddl_pos,1)) IN (9,10,11,12,13,32,65279)
   BEGIN SET @ddl_pos+=1; CONTINUE; END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'--'
   BEGIN
    WHILE @ddl_pos<=@ddl_limit AND UNICODE(SUBSTRING(@next,@ddl_pos,1)) NOT IN (10,13) SET @ddl_pos+=1;
    CONTINUE;
   END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'/*'
   BEGIN
    SET @ddl_depth=1; SET @ddl_pos+=2;
    WHILE @ddl_depth>0 AND @ddl_pos<=@ddl_limit
    BEGIN
     IF SUBSTRING(@next,@ddl_pos,2)=N'/*' BEGIN SET @ddl_depth+=1; SET @ddl_pos+=2; END
     ELSE IF SUBSTRING(@next,@ddl_pos,2)=N'*/' BEGIN SET @ddl_depth-=1; SET @ddl_pos+=2; END
     ELSE SET @ddl_pos+=1;
    END;
    IF @ddl_depth<>0 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
    CONTINUE;
   END;
   BREAK;
  END;
  SET @ddl_start=@ddl_pos;
  WHILE @ddl_pos<=@ddl_limit AND SUBSTRING(@next,@ddl_pos,1) COLLATE Latin1_General_100_BIN2 LIKE N'[A-Za-z]' SET @ddl_pos+=1;
  IF @ddl_pos=@ddl_start OR @ddl_pos-@ddl_start>32 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
  SET @ddl_word=UPPER(SUBSTRING(@next,@ddl_start,@ddl_pos-@ddl_start));
  SET @ddl_count+=1;
  INSERT @ddl_words VALUES(@ddl_count,@ddl_start,@ddl_pos,@ddl_word);
  IF @ddl_word IN (N'PROC',N'PROCEDURE') BREAK;
 END;
 IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SET @ddl_finish=NULL; END
 ELSE IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=1; END
 ELSE IF @ddl_count=4 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word=N'OR')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=3 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=4 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=3; END
 ELSE THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
 IF @ddl_finish IS NOT NULL
 BEGIN
  SELECT @ddl_first=start_pos FROM @ddl_words WHERE ordinal=1;
  SET @next=STUFF(@next,@ddl_first,@ddl_finish-@ddl_first,N'ALTER');
 END;

 EXEC BI.sys.sp_executesql @next;
 SET @marker=CHARINDEX(N'IF @status=''SUCCEEDED''',@pipeline);
 SET @finish=CHARINDEX(N'UPDATE studio.pipeline_run SET status=@status',@pipeline,@marker);
 IF @marker=0 OR @finish=0 OR CHARINDEX(N'INSERT studio.pipeline_output_version',@pipeline,@marker)=0
 THROW 53716,'INTEGRATION_PIPELINE_ANCHOR_INVALID',1;
 SET @legacy=SUBSTRING(@pipeline,@marker,@finish-@marker);
 SET @next=N' IF @status=''SUCCEEDED'' OR (@status IN (''FAILED'',''CANCELLED'') AND ISJSON(@outputs)=1 AND @outputs<>N''[]'')
 BEGIN
 IF ISJSON(@outputs)<>1 OR LEFT(LTRIM(@outputs),1)<>''['' THROW 50001,''PIPELINE_OUTPUT_INVALID'',1;
 DECLARE @integration_document nvarchar(max),@integration_external bit=0;
 SELECT @integration_document=v.graph_json FROM studio.pipeline_run r JOIN studio.pipeline_version v ON v.pipeline_id=r.pipeline_id AND v.version=r.version WHERE r.run_id=@run;
 IF EXISTS(SELECT 1 FROM OPENJSON(@integration_document,''$.graph.outputs'') x WHERE JSON_VALUE(x.value,''$.destination.kind'')=''typesense'') SET @integration_external=1;
 IF @integration_external=1
 BEGIN
  IF (SELECT COUNT(*) FROM OPENJSON(@outputs))<>1 OR (SELECT COUNT(*) FROM OPENJSON(@integration_document,''$.graph.outputs''))<>1
   THROW 50001,''PIPELINE_OUTPUT_INVALID'',1;
  DECLARE @receipt nvarchar(max)=(SELECT value FROM OPENJSON(@outputs));
  DECLARE @expected_output nvarchar(max)=(SELECT value FROM OPENJSON(@integration_document,''$.graph.outputs''));
  IF JSON_VALUE(@receipt,''$.kind'')<>''typesense'' OR JSON_VALUE(@receipt,''$.id'')<>JSON_VALUE(@expected_output,''$.id'')
   OR JSON_VALUE(@receipt,''$.connection_id'')<>JSON_VALUE(@expected_output,''$.destination.connection_id'')
   OR JSON_QUERY(@receipt,''$.metrics'') IS NULL THROW 50001,''PIPELINE_OUTPUT_INVALID'',1;
  INSERT studio.pipeline_destination_result(run_id,output_node_id,destination_kind,connection_id,metrics_json)
   VALUES(@run,JSON_VALUE(@receipt,''$.id''),''typesense'',TRY_CONVERT(uniqueidentifier,JSON_VALUE(@receipt,''$.connection_id'')),JSON_QUERY(@receipt,''$.metrics''));
 END
 ELSE
 BEGIN
 __LEGACY_SUCCESS__
 END;
 END;
';
 SET @next=REPLACE(@next,N'__LEGACY_SUCCESS__',@legacy);
 SET @next=STUFF(@pipeline,@marker,@finish-@marker,@next);
 IF CHARINDEX(N'outputs_json',@next)=0 THROW 53717,'INTEGRATION_JOB_METRICS_ANCHOR_INVALID',1;
 SET @next=REPLACE(@next,N') outputs_json',N') outputs_json,studio.fnIntegrationRunMetrics(r.run_id) AS integration_metrics_json');
 SET @next=REPLACE(@next,N') AS outputs_json',N') AS outputs_json,studio.fnIntegrationRunMetrics(r.run_id) AS integration_metrics_json');
 IF CHARINDEX(N' AS integration_metrics_json',@next)=0 THROW 53717,'INTEGRATION_JOB_METRICS_ANCHOR_INVALID',1;

 DELETE FROM @ddl_words;
 SELECT @ddl_pos=1,@ddl_limit=DATALENGTH(@next)/2,@ddl_count=0;
 WHILE @ddl_count<4
 BEGIN
  /* Skip SQL whitespace, BOM, line comments and nested block comments. */
  WHILE @ddl_pos<=@ddl_limit
  BEGIN
   IF UNICODE(SUBSTRING(@next,@ddl_pos,1)) IN (9,10,11,12,13,32,65279)
   BEGIN SET @ddl_pos+=1; CONTINUE; END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'--'
   BEGIN
    WHILE @ddl_pos<=@ddl_limit AND UNICODE(SUBSTRING(@next,@ddl_pos,1)) NOT IN (10,13) SET @ddl_pos+=1;
    CONTINUE;
   END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'/*'
   BEGIN
    SET @ddl_depth=1; SET @ddl_pos+=2;
    WHILE @ddl_depth>0 AND @ddl_pos<=@ddl_limit
    BEGIN
     IF SUBSTRING(@next,@ddl_pos,2)=N'/*' BEGIN SET @ddl_depth+=1; SET @ddl_pos+=2; END
     ELSE IF SUBSTRING(@next,@ddl_pos,2)=N'*/' BEGIN SET @ddl_depth-=1; SET @ddl_pos+=2; END
     ELSE SET @ddl_pos+=1;
    END;
    IF @ddl_depth<>0 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
    CONTINUE;
   END;
   BREAK;
  END;
  SET @ddl_start=@ddl_pos;
  WHILE @ddl_pos<=@ddl_limit AND SUBSTRING(@next,@ddl_pos,1) COLLATE Latin1_General_100_BIN2 LIKE N'[A-Za-z]' SET @ddl_pos+=1;
  IF @ddl_pos=@ddl_start OR @ddl_pos-@ddl_start>32 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
  SET @ddl_word=UPPER(SUBSTRING(@next,@ddl_start,@ddl_pos-@ddl_start));
  SET @ddl_count+=1;
  INSERT @ddl_words VALUES(@ddl_count,@ddl_start,@ddl_pos,@ddl_word);
  IF @ddl_word IN (N'PROC',N'PROCEDURE') BREAK;
 END;
 IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SET @ddl_finish=NULL; END
 ELSE IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=1; END
 ELSE IF @ddl_count=4 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word=N'OR')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=3 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=4 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=3; END
 ELSE THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
 IF @ddl_finish IS NOT NULL
 BEGIN
  SELECT @ddl_first=start_pos FROM @ddl_words WHERE ordinal=1;
  SET @next=STUFF(@next,@ddl_first,@ddl_finish-@ddl_first,N'ALTER');
 END;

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
