/* DEV CANDIDATE. Reviewed hashes from 2026-11-15 preflight.
   Atomic migration of Dashboard Designer ownership and signed gateway.
   Run manually with no open transaction. Integration trials required.
   Does not change keys, database grants, source data or BI.spDashboard. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53410,'RUN_WITHOUT_OPEN_TRANSACTION',1;
BEGIN TRY
 BEGIN TRAN;
 IF OBJECT_ID(N'studio.dashboard_sharing_backup',N'U') IS NOT NULL
  THROW 53411,'DASHBOARD_SHARING_ALREADY_INSTALLED_OR_REVIEW_REQUIRED',1;
 DECLARE @object sysname,@old nvarchar(max),@new nvarchar(max),@actual nvarchar(max),@anchor nvarchar(max),@replacement nvarchar(max),@start int,@finish int;
 DECLARE @expected TABLE(object_name sysname,hash_value varchar(64));
 INSERT @expected VALUES
 (N'studio.fnStudioAccessLevel','CEDE466C17D77B32A557C53D100E0A372D3AA81631E76E94CD4F840C54CFBD98'),
 (N'studio.spObjectAccessControlV2','752B7E91D945624B8C15F621C18BAB7C1462742137818B358AD2E36255B9785D'),
 (N'studio.spObjectAccessRpc','9CD0B5B2EADD5E2D1A7F55D7D8EC499C508E526D2CD53674409D5C1C4C583AE1'),
 (N'studio.spDesignerDashboardRpc','86C1AAA4CC95346E7CC8C7D4F59EFC154E57A630D27AC88A258A794D81E949E3');
 IF EXISTS(SELECT 1 FROM @expected WHERE OBJECT_DEFINITION(OBJECT_ID(object_name)) IS NULL
    OR CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),OBJECT_DEFINITION(OBJECT_ID(object_name)))),2)<>hash_value)
  THROW 53412,'UNREVIEWED_DEFINITION_OR_NO_VISIBILITY',1;
 IF NOT EXISTS(SELECT 1 FROM studio.phase2d8_dataplane_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE database_name=N'CoreAnalytics' AND object_name=N'studio.fnStudioAccessLevel'
   AND DATALENGTH(installed_definition)=DATALENGTH(OBJECT_DEFINITION(OBJECT_ID(object_name)))
   AND installed_definition COLLATE Latin1_General_100_BIN2=OBJECT_DEFINITION(OBJECT_ID(object_name)) COLLATE Latin1_General_100_BIN2)
  OR NOT EXISTS(SELECT 1 FROM studio.phase2d8_schedule_check_backup WITH(UPDLOCK,HOLDLOCK)
   WHERE object_name=N'studio.spObjectAccessControlV2'
   AND DATALENGTH(installed_definition)=DATALENGTH(OBJECT_DEFINITION(OBJECT_ID(object_name)))
   AND installed_definition COLLATE Latin1_General_100_BIN2=OBJECT_DEFINITION(OBJECT_ID(object_name)) COLLATE Latin1_General_100_BIN2)
  THROW 53429,'AUTHORIZATION_BACKUP_MISMATCH',1;
 IF EXISTS(SELECT 1 FROM studio.designer_dashboard d WITH(UPDLOCK,HOLDLOCK)
  JOIN studio.object_ownership o WITH(UPDLOCK,HOLDLOCK) ON o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id
  WHERE o.owner_user_id<>d.owner_user_id)
  OR EXISTS(SELECT 1 FROM studio.object_ownership o WITH(UPDLOCK,HOLDLOCK)
    WHERE o.object_type='DASHBOARD' AND NOT EXISTS(SELECT 1 FROM studio.designer_dashboard d WITH(UPDLOCK,HOLDLOCK) WHERE d.dashboard_id=o.object_id))
  THROW 53413,'DASHBOARD_OWNERSHIP_INCONSISTENT',1;
 CREATE TABLE studio.dashboard_sharing_backup(object_name sysname NOT NULL PRIMARY KEY,previous_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NOT NULL);

 /* Existing primary owners are taken only from the installed designer table. */
 INSERT studio.object_ownership(object_type,object_id,owner_user_id)
 SELECT 'DASHBOARD',d.dashboard_id,d.owner_user_id FROM studio.designer_dashboard d WITH(UPDLOCK,HOLDLOCK)
 WHERE NOT EXISTS(SELECT 1 FROM studio.object_ownership o WITH(UPDLOCK,HOLDLOCK) WHERE o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id);

 SET @object=N'studio.fnStudioAccessLevel'; SET @old=OBJECT_DEFINITION(OBJECT_ID(@object));
 SET @anchor=N'IF @kind NOT IN (''CONNECTION'',''DATASET'',''PIPELINE'',''SCHEDULE'',''CHART'') RETURN 0;';
 SET @replacement=N'IF @kind NOT IN (''CONNECTION'',''DATASET'',''PIPELINE'',''SCHEDULE'',''CHART'',''DASHBOARD'') RETURN 0;';
 IF CHARINDEX(@anchor,@old)=0 THROW 53414,'FUNCTION_KIND_ANCHOR_MISSING',1;
 SET @new=REPLACE(@old,@anchor,@replacement);
 SET @anchor=N'IF @kind=''CHART'' AND NOT EXISTS(SELECT 1 FROM studio.chart WHERE chart_id=@id) RETURN 0;';
 IF CHARINDEX(@anchor,@new)=0 THROW 53415,'FUNCTION_OBJECT_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@anchor+NCHAR(10)+N' IF @kind=''DASHBOARD'' AND NOT EXISTS(SELECT 1 FROM studio.designer_dashboard WHERE dashboard_id=@id) RETURN 0;');
 SET @start=CHARINDEX(N'@actor',@new); IF @start=0 THROW 53416,'FUNCTION_SIGNATURE_MISSING',1;
 SET @new=N'ALTER FUNCTION '+@object+N'('+SUBSTRING(@new,@start,LEN(@new));
 EXEC sys.sp_executesql @new;
 INSERT studio.dashboard_sharing_backup VALUES(@object,@old,OBJECT_DEFINITION(OBJECT_ID(@object)));
 UPDATE studio.phase2d8_dataplane_backup SET installed_definition=OBJECT_DEFINITION(OBJECT_ID(@object)) WHERE database_name=N'CoreAnalytics' AND object_name=@object;

 /* Registration verifies the designer record's actual owner. */
 SET @object=N'studio.spObjectAccessControlV2'; SET @old=OBJECT_DEFINITION(OBJECT_ID(@object));
 SET @anchor=N'/* No studio.dashboard table was present in the supplied SQL export.';
 SET @start=CHARINDEX(@anchor,@old); IF @start=0 THROW 53417,'CONTROL_SOURCE_ANCHOR_MISSING',1;
 SET @new=STUFF(@old,@start,0,N'ELSE IF @ObjectType=''DASHBOARD'' SELECT @SourceExists=1,@SourceOwner=owner_user_id FROM studio.designer_dashboard WHERE dashboard_id=@ObjectID;'+NCHAR(10)+N'            ');
 SET @start=CHARINDEX(N'@ActorUserID',@new); IF @start=0 THROW 53418,'CONTROL_SIGNATURE_MISSING',1;
 SET @new=N'ALTER PROCEDURE '+@object+N' '+SUBSTRING(@new,@start,LEN(@new));
 EXEC sys.sp_executesql @new;
 INSERT studio.dashboard_sharing_backup VALUES(@object,@old,OBJECT_DEFINITION(OBJECT_ID(@object)));
 UPDATE studio.phase2d8_schedule_check_backup SET installed_definition=OBJECT_DEFINITION(OBJECT_ID(@object)) WHERE object_name=@object;

 /* The signed dashboard gateway remains the sole source of permission checks. */
 SET @object=N'studio.spDesignerDashboardRpc'; SET @old=OBJECT_DEFINITION(OBJECT_ID(@object)); SET @new=@old;
 SET @anchor=N'FROM studio.designer_dashboard WHERE owner_user_id=@Actor ORDER BY updated_at_utc DESC,dashboard_id FOR JSON PATH';
 SET @replacement=N'FROM studio.designer_dashboard WHERE studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id)>=10 ORDER BY updated_at_utc DESC,dashboard_id FOR JSON PATH';
 IF CHARINDEX(@anchor,@new)=0 THROW 53419,'LIST_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@replacement);
 SET @anchor=N'SELECT CONVERT(varchar(36),dashboard_id) dashboard_id,dashboard_name,version,created_at_utc,updated_at_utc';
 IF CHARINDEX(@anchor,@new)=0 THROW 53420,'LIST_COLUMNS_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@anchor+N',studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id) access_level');
 SET @anchor=N'IF @Dashboard IS NULL OR NOT EXISTS(SELECT 1 FROM studio.designer_dashboard WHERE dashboard_id=@Dashboard AND owner_user_id=@Actor)';
 SET @replacement=N'IF @Dashboard IS NULL OR studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',@Dashboard)<10';
 IF CHARINDEX(@anchor,@new)=0 THROW 53421,'GET_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@replacement);
 SET @anchor=N'FROM studio.designer_dashboard WHERE dashboard_id=@Dashboard AND owner_user_id=@Actor;';
 IF CHARINDEX(@anchor,@new)=0 THROW 53422,'GET_ROW_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,N'FROM studio.designer_dashboard WHERE dashboard_id=@Dashboard AND studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id)>=10;');
 SET @anchor=N'SELECT CAST(1 AS bit) success,CONVERT(varchar(36),dashboard_id) dashboard_id,dashboard_name,version,document_json';
 IF CHARINDEX(@anchor,@new)=0 THROW 53428,'GET_COLUMNS_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@anchor+N',studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id) access_level');
 SET @anchor=N'VALUES(@Dashboard,@Actor,LTRIM(RTRIM(@Name)),@Document,@CurrentVersion);';
 IF CHARINDEX(@anchor,@new)=0 THROW 53423,'CREATE_ANCHOR_MISSING',1;
 SET @new=REPLACE(@new,@anchor,@anchor+NCHAR(10)+N'    INSERT studio.object_ownership(object_type,object_id,owner_user_id) VALUES(''DASHBOARD'',@Dashboard,@Actor);'+NCHAR(10)+N'    INSERT studio.object_access_audit(actor_user_id,object_type,object_id,action_type,new_owner_user_id) VALUES(@Actor,''DASHBOARD'',@Dashboard,''REGISTER'',@Actor);');
 SET @anchor=N'SELECT @CurrentVersion=version FROM studio.designer_dashboard WITH(UPDLOCK,HOLDLOCK) WHERE dashboard_id=@Dashboard AND owner_user_id=@Actor;';
 /* First occurrence is SAVE; DELETE keeps owner-only check. */
 SET @start=CHARINDEX(@anchor,@new); IF @start=0 THROW 53424,'UPDATE_CHECK_ANCHOR_MISSING',1;
 SET @replacement=N'SELECT @CurrentVersion=version FROM studio.designer_dashboard WITH(UPDLOCK,HOLDLOCK) WHERE dashboard_id=@Dashboard AND studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id)>=20;';
 SET @new=STUFF(@new,@start,LEN(@anchor),@replacement);
 SET @anchor=N'WHERE dashboard_id=@Dashboard AND owner_user_id=@Actor;';
 SET @start=CHARINDEX(N'UPDATE studio.designer_dashboard SET dashboard_name=',@new);
 SET @finish=CHARINDEX(@anchor,@new,@start);
 IF @start=0 OR @finish=0 THROW 53425,'UPDATE_ROW_ANCHOR_MISSING',1;
 SET @new=STUFF(@new,@finish,LEN(@anchor),N'WHERE dashboard_id=@Dashboard AND studio.fnStudioAccessLevel(@Actor,''DASHBOARD'',dashboard_id)>=20;');
 SET @anchor=N'DELETE studio.designer_dashboard WHERE dashboard_id=@Dashboard AND owner_user_id=@Actor;';
 IF CHARINDEX(@anchor,@new)=0 THROW 53426,'DELETE_ANCHOR_MISSING',1;
 SET @replacement=N'DELETE studio.object_access WHERE object_type=''DASHBOARD'' AND object_id=@Dashboard;'+NCHAR(10)+N'  DELETE studio.object_ownership WHERE object_type=''DASHBOARD'' AND object_id=@Dashboard;'+NCHAR(10)+N'  '+@anchor;
 SET @new=REPLACE(@new,@anchor,@replacement);
 SET @start=CHARINDEX(N'@Payload',@new); IF @start=0 THROW 53427,'DESIGNER_SIGNATURE_MISSING',1;
 SET @new=N'ALTER PROCEDURE '+@object+N' '+SUBSTRING(@new,@start,LEN(@new));
 EXEC sys.sp_executesql @new;
 INSERT studio.dashboard_sharing_backup VALUES(@object,@old,OBJECT_DEFINITION(OBJECT_ID(@object)));
 COMMIT;
 SELECT (SELECT N'DASHBOARD_SHARING_INSTALLED_DEV_TRIALS_REQUIRED' AS [status],SYSUTCDATETIME() AS [verified_at_utc] FOR XML PATH('dashboard_sharing_install'),TYPE) AS [OPEN_AND_SAVE_XML];
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
