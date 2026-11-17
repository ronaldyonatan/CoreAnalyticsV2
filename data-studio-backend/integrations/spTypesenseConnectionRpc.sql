CREATE OR ALTER PROCEDURE studio.spTypesenseConnectionRpc @Payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 -- TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108
 -- TYPESENSE_OWNERSHIP_AUDIT_FIX_V1
 DECLARE @actor uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@Payload,'$.UserID')),
  @id uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@Payload,'$.ConnectionID')),
  @action varchar(10)=JSON_VALUE(@Payload,'$.Action'),@secret varbinary(max),@encoded varchar(max),
  @name nvarchar(150)=JSON_VALUE(@Payload,'$.ConnectionName'),@host nvarchar(255)=JSON_VALUE(@Payload,'$.ServerHost'),
  @port int=TRY_CONVERT(int,JSON_VALUE(@Payload,'$.ServerPort')),@timeout int=TRY_CONVERT(int,JSON_VALUE(@Payload,'$.ConnectionTimeoutSeconds'));
 IF NOT EXISTS(SELECT 1 FROM dbo.core_user WHERE user_id=@actor AND is_active=1 AND ISNULL(is_locked,0)=0)
  THROW 53700,'INTEGRATION_ACTOR_INVALID',1;
 IF @action NOT IN ('CREATE','UPDATE') OR @action IS NULL OR NULLIF(@name,N'') IS NULL OR NULLIF(@host,N'') IS NULL
  OR @port IS NULL OR @port NOT BETWEEN 1 AND 65535 OR @timeout IS NULL OR @timeout NOT BETWEEN 1 AND 60
  OR ISNULL(JSON_VALUE(@Payload,'$.EncryptTransport'),'') NOT IN ('true','false')
  OR (JSON_VALUE(@Payload,'$.EncryptTransport')='false' AND (@host<>N'172.16.20.49' OR @port<>8108))
  OR ISNULL(JSON_VALUE(@Payload,'$.TrustServerCertificate'),'false')<>'false'
  THROW 53701,'INTEGRATION_CONNECTION_INVALID',1;
 SET @encoded=JSON_VALUE(@Payload,'$.EncryptedPasswordBase64');
 IF @encoded IS NOT NULL SET @secret=CAST(N'' AS xml).value('xs:base64Binary(sql:variable("@encoded"))','varbinary(max)');
 BEGIN TRY
  BEGIN TRAN;
  IF @action='CREATE'
  BEGIN
   IF @secret IS NULL THROW 53702,'INTEGRATION_SECRET_REQUIRED',1;
   SET @id=NEWID();
   INSERT studio.connection(connection_id,connection_name,connection_type,server_host,server_port,database_name,auth_type,login_username,
    encrypted_password,encryption_key_version,encrypt_transport,trust_server_certificate,connection_timeout_seconds,is_active,created_by)
   VALUES(@id,@name,'TYPESENSE',@host,@port,N'typesense','API_KEY',N'api-key',@secret,1,CASE WHEN JSON_VALUE(@Payload,'$.EncryptTransport')='true' THEN 1 ELSE 0 END,0,@timeout,1,CONVERT(nvarchar(100),@actor));
   INSERT studio.object_ownership(object_type,object_id,owner_user_id) VALUES('CONNECTION',@id,@actor);
   INSERT studio.object_access_audit(actor_user_id,object_type,object_id,action_type,new_owner_user_id) VALUES(@actor,'CONNECTION',@id,'REGISTER',@actor);
  END
  ELSE
  BEGIN
   IF ISNULL(studio.fnStudioAccessLevel(@actor,'CONNECTION',@id),0)<20
    OR NOT EXISTS(SELECT 1 FROM studio.connection WITH(UPDLOCK,HOLDLOCK) WHERE connection_id=@id AND connection_type='TYPESENSE')
    THROW 53703,'INTEGRATION_CONNECTION_DENIED',1;
   UPDATE studio.connection SET connection_name=@name,server_host=@host,server_port=@port,connection_timeout_seconds=@timeout,
    encrypt_transport=CASE WHEN JSON_VALUE(@Payload,'$.EncryptTransport')='true' THEN 1 ELSE 0 END,
    encrypted_password=COALESCE(@secret,encrypted_password),encryption_key_version=1,
    updated_by=CONVERT(nvarchar(100),@actor),updated_at=SYSUTCDATETIME() WHERE connection_id=@id;
   -- Connection metadata edits retain updated_by/updated_at, like the existing connection RPC.
  END;
  COMMIT;
  SELECT CAST(1 AS bit) success,CASE WHEN @action='CREATE' THEN 'STUDIO_CONNECTION_CREATED' ELSE 'STUDIO_CONNECTION_UPDATED' END code,
   CONVERT(varchar(36),@id) connection_id;
 END TRY
 BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK;
  THROW;
 END CATCH;
END;
