/* DEV migration. Run manually in CoreAnalytics after review; no source query or job runs.
   Refuses any RPC definition other than the preflight-reviewed hash. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53500,'RUN_WITHOUT_OPEN_TRANSACTION',1;
BEGIN TRY
 BEGIN TRAN;
 DECLARE @old nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetQueryRpc')),
         @new nvarchar(max), @a nvarchar(max), @b nvarchar(max), @head int;
 IF @old IS NULL OR CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),@old)),2)<>'1A23BDAF67D71F12381C54FCDF33EF20C04FFACE73C830A62C1900BD2622DB42'
  THROW 53501,'UNREVIEWED_DATASET_QUERY_RPC',1;
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'studio.dataset_query_source')
   AND name=N'CK_dataset_query_source_dialect' AND definition=N'([dialect]=''sqlserver'')' AND is_disabled=0 AND is_not_trusted=0)
  THROW 53502,'UNREVIEWED_DIALECT_CONSTRAINT',1;
 IF OBJECT_ID(N'studio.postgres_query_rpc_backup',N'U') IS NOT NULL THROW 53503,'EXISTING_POSTGRES_QUERY_BACKUP',1;
 SET @a=N'LOWER(connection_type)=''sqlserver''';
 SET @b=N'LOWER(connection_type) IN (''sqlserver'',''postgresql'')';
 IF CHARINDEX(@a,@old)=0 OR CHARINDEX(@a,@old,CHARINDEX(@a,@old)+LEN(@a))<>0 THROW 53504,'CONNECTION_ANCHOR_INVALID',1;
 SET @new=REPLACE(@old,@a,@b);
 SET @a=N'VALUES(@Dataset,@Query,''sqlserver'')';
 SET @b=N'SELECT @Dataset,@Query,LOWER(connection_type) FROM studio.connection WHERE connection_id=@Connection';
 IF CHARINDEX(@a,@new)=0 OR CHARINDEX(@a,@new,CHARINDEX(@a,@new)+LEN(@a))<>0 THROW 53505,'DIALECT_ANCHOR_INVALID',1;
 SET @new=REPLACE(@new,@a,@b);
 SET @head=CHARINDEX(N'CREATE PROCEDURE',UPPER(@new));
 IF @head=0 SET @head=CHARINDEX(N'ALTER PROCEDURE',UPPER(@new));
 IF @head<>1 THROW 53506,'RPC_HEADER_INVALID',1;
 SET @new=STUFF(@new,@head,6,N'ALTER');
 CREATE TABLE studio.postgres_query_rpc_backup(previous_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NOT NULL,
  installed_at_utc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 ALTER TABLE studio.dataset_query_source DROP CONSTRAINT CK_dataset_query_source_dialect;
 ALTER TABLE studio.dataset_query_source WITH CHECK ADD CONSTRAINT CK_dataset_query_source_dialect CHECK(dialect IN ('sqlserver','postgresql'));
 EXEC sys.sp_executesql @new;
 INSERT studio.postgres_query_rpc_backup(previous_definition,installed_definition)
 VALUES(@old,OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetQueryRpc')));
 COMMIT;
 SELECT (SELECT N'POSTGRES_QUERY_METADATA_INSTALLED_DEV_TRIALS_REQUIRED' AS [status],SYSUTCDATETIME() AS [verified_at_utc] FOR XML PATH('postgres_query_install'),TYPE) AS [OPEN_AND_SAVE_XML];
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
