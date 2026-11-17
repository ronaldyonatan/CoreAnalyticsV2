-- COREANALYTICS only. Preserves the deployed procedure body and ownership checks.
-- Adds HTTP only for the user-approved internal trial endpoint 172.16.20.49:8108.
-- Run AFTER migration 031; do not rerun migration 031.
-- Header scanner accepts whitespace/comments/BOM, PROC/PROCEDURE and mixed case.
-- Safe to retry after TYPESENSE_RPC_HEADER_UNEXPECTED from the earlier revision:
-- that revision stopped before creating the backup or altering the procedure.
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME() <> N'COREANALYTICS' THROW 53810,'TYPESENSE_HTTP_WRONG_DATABASE',1;
IF OBJECT_ID(N'studio.spTypesenseConnectionRpc',N'P') IS NULL THROW 53811,'TYPESENSE_RPC_NOT_INSTALLED',1;
DECLARE @current nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spTypesenseConnectionRpc')),
 @next nvarchar(max),@needle nvarchar(max),@replacement nvarchar(max);
IF @current IS NULL THROW 53812,'TYPESENSE_DEFINITION_NOT_VISIBLE',1;
IF CHARINDEX(N'TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108',@current)>0
BEGIN SELECT N'TYPESENSE_HTTP_TRIAL_ALREADY_INSTALLED' AS result; RETURN; END;
IF OBJECT_ID(N'studio.typesense_http_trial_backup') IS NOT NULL THROW 53813,'TYPESENSE_HTTP_BACKUP_EXISTS_REVIEW_REQUIRED',1;
SET @next=@current;
SET @needle=N'  OR ISNULL(JSON_VALUE(@Payload,''$.EncryptTransport''),''false'')<>''true''';
SET @replacement=N'  OR ISNULL(JSON_VALUE(@Payload,''$.EncryptTransport''),'''') NOT IN (''true'',''false'')
  OR (JSON_VALUE(@Payload,''$.EncryptTransport'')=''false'' AND (@host<>N''172.16.20.49'' OR @port<>8108))';
IF (LEN(@next)-LEN(REPLACE(@next,@needle,N'')))/LEN(@needle)<>1 THROW 53814,'TYPESENSE_HTTP_PATCH_ANCHOR_MISMATCH',1;
SET @next=REPLACE(@next,@needle,@replacement);
SET @needle=N'@secret,1,1,0,@timeout';
SET @replacement=N'@secret,1,CASE WHEN JSON_VALUE(@Payload,''$.EncryptTransport'')=''true'' THEN 1 ELSE 0 END,0,@timeout';
IF (LEN(@next)-LEN(REPLACE(@next,@needle,N'')))/LEN(@needle)<>1 THROW 53814,'TYPESENSE_HTTP_PATCH_ANCHOR_MISMATCH',1;
SET @next=REPLACE(@next,@needle,@replacement);
SET @needle=N'server_port=@port,connection_timeout_seconds=@timeout,';
SET @replacement=N'server_port=@port,connection_timeout_seconds=@timeout,
    encrypt_transport=CASE WHEN JSON_VALUE(@Payload,''$.EncryptTransport'')=''true'' THEN 1 ELSE 0 END,';
IF (LEN(@next)-LEN(REPLACE(@next,@needle,N'')))/LEN(@needle)<>1 THROW 53814,'TYPESENSE_HTTP_PATCH_ANCHOR_MISMATCH',1;
SET @next=REPLACE(@next,@needle,@replacement);
SET @needle=N' SET NOCOUNT ON; SET XACT_ABORT ON;';
SET @replacement=N' SET NOCOUNT ON; SET XACT_ABORT ON;
 -- TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108';
IF (LEN(@next)-LEN(REPLACE(@next,@needle,N'')))/LEN(@needle)<>1 THROW 53814,'TYPESENSE_HTTP_PATCH_ANCHOR_MISMATCH',1;
SET @next=REPLACE(@next,@needle,@replacement);
-- BEGIN TYPESENSE RPC HEADER NORMALIZATION

 DECLARE @ddl_words TABLE(ordinal int PRIMARY KEY,start_pos int,end_pos int,word nvarchar(32));
 DECLARE @ddl_pos int,@ddl_limit int,@ddl_count int,@ddl_depth int,@ddl_start int,
  @ddl_word nvarchar(32),@ddl_first int,@ddl_finish int;

 DECLARE @ddl_patched_rpc nvarchar(max)=@next;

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

 SET @next=@ddl_patched_rpc;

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

-- END TYPESENSE RPC HEADER NORMALIZATION
BEGIN TRY
 BEGIN TRAN;
 CREATE TABLE studio.typesense_http_trial_backup (
  backup_id tinyint NOT NULL PRIMARY KEY CHECK(backup_id=1),
  original_definition nvarchar(max) NOT NULL,
  installed_definition nvarchar(max) NOT NULL,
  installed_at_utc datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME()
 );
 INSERT studio.typesense_http_trial_backup(backup_id,original_definition,installed_definition) VALUES(1,@current,@next);
 EXEC sys.sp_executesql @next;
 COMMIT;
 SELECT N'TYPESENSE_INTERNAL_HTTP_TRIAL_INSTALLED' AS result;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
