/* Read-only DEV verification; no permissions, jobs or data are changed. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF OBJECT_ID(N'studio.dashboard_sharing_backup',N'U') IS NULL
 THROW 53430,'DASHBOARD_SHARING_NOT_INSTALLED',1;
SELECT (
 SELECT SYSUTCDATETIME() AS [checked_at_utc],DB_NAME() AS [database_name],
  (SELECT object_name,CASE WHEN OBJECT_DEFINITION(OBJECT_ID(object_name)) IS NOT NULL
    AND DATALENGTH(installed_definition)=DATALENGTH(OBJECT_DEFINITION(OBJECT_ID(object_name)))
    AND installed_definition COLLATE Latin1_General_100_BIN2=OBJECT_DEFINITION(OBJECT_ID(object_name)) COLLATE Latin1_General_100_BIN2
    THEN 1 ELSE 0 END AS [matches_installed_definition]
   FROM studio.dashboard_sharing_backup ORDER BY object_name FOR XML PATH('object'),TYPE) AS [definitions],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard) AS [dashboard_count],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard d LEFT JOIN studio.object_ownership o
   ON o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id WHERE o.object_id IS NULL) AS [missing_ownership_count],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard d JOIN studio.object_ownership o
   ON o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id WHERE o.owner_user_id<>d.owner_user_id) AS [owner_mismatch_count],
  (SELECT COUNT_BIG(*) FROM studio.object_ownership o WHERE o.object_type='DASHBOARD'
   AND NOT EXISTS(SELECT 1 FROM studio.designer_dashboard d WHERE d.dashboard_id=o.object_id)) AS [orphan_ownership_count],
  N'INSTALL_CHECK_ONLY_USER_GROUP_OWNER_DENIAL_REVOKE_AND_VIEWER_TRIALS_REQUIRED' AS [assessment]
 FOR XML PATH('dashboard_sharing_verify'),TYPE
) AS [OPEN_AND_SAVE_XML];
