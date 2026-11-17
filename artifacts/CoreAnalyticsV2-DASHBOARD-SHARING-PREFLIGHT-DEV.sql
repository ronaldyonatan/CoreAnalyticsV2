/* Read-only DEV preflight for Dashboard Designer sharing.
   Does not change data, keys, permissions, definitions, or run jobs.
   Returns hashes, aggregate counts and schema constraints; no dashboard contents. */
USE [CoreAnalytics];
SET NOCOUNT ON;
IF OBJECT_ID(N'studio.designer_dashboard', N'U') IS NULL
 OR OBJECT_ID(N'studio.object_ownership', N'U') IS NULL
 OR OBJECT_ID(N'studio.object_access', N'U') IS NULL
 THROW 53400, 'DASHBOARD_SHARING_PREREQUISITES_MISSING', 1;

SELECT (
 SELECT DB_NAME() AS [database_name], SYSUTCDATETIME() AS [checked_at_utc],
  (SELECT v.object_name,
    CASE WHEN OBJECT_DEFINITION(OBJECT_ID(v.object_name)) IS NULL THEN 0 ELSE 1 END AS definition_visible,
    CONVERT(varchar(64), HASHBYTES('SHA2_256', CONVERT(varbinary(max), OBJECT_DEFINITION(OBJECT_ID(v.object_name)))), 2) AS definition_sha256
   FROM (VALUES (N'studio.fnStudioAccessLevel'), (N'studio.spObjectAccessControlV2'),
                (N'studio.spObjectAccessRpc'), (N'studio.spDesignerDashboardRpc')) v(object_name)
   FOR XML PATH('object'), TYPE) AS [definitions],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard) AS [dashboard_count],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard d
   LEFT JOIN studio.object_ownership o ON o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id
   WHERE o.object_id IS NULL) AS [dashboards_without_ownership],
  (SELECT COUNT_BIG(*) FROM studio.designer_dashboard d
   JOIN studio.object_ownership o ON o.object_type='DASHBOARD' AND o.object_id=d.dashboard_id
   WHERE o.owner_user_id<>d.owner_user_id) AS [owner_mismatches],
  (SELECT COUNT_BIG(*) FROM studio.object_ownership o
   WHERE o.object_type='DASHBOARD' AND NOT EXISTS
    (SELECT 1 FROM studio.designer_dashboard d WHERE d.dashboard_id=o.object_id)) AS [orphan_dashboard_ownership],
  (SELECT OBJECT_SCHEMA_NAME(c.parent_object_id) + N'.' + OBJECT_NAME(c.parent_object_id) AS [table_name],
          c.name AS [constraint_name], c.definition, c.is_disabled, c.is_not_trusted
   FROM sys.check_constraints c WHERE c.parent_object_id IN
     (OBJECT_ID(N'studio.designer_dashboard'), OBJECT_ID(N'studio.object_ownership'),
      OBJECT_ID(N'studio.object_access'), OBJECT_ID(N'studio.object_access_audit'))
   ORDER BY [table_name], c.name FOR XML PATH('constraint'), TYPE) AS [check_constraints],
  (SELECT OBJECT_SCHEMA_NAME(f.parent_object_id) + N'.' + OBJECT_NAME(f.parent_object_id) AS [table_name],
          f.name AS [constraint_name], OBJECT_SCHEMA_NAME(f.referenced_object_id) + N'.' + OBJECT_NAME(f.referenced_object_id) AS [references_table],
          f.delete_referential_action_desc AS [on_delete], f.is_disabled, f.is_not_trusted
   FROM sys.foreign_keys f WHERE f.parent_object_id IN
     (OBJECT_ID(N'studio.designer_dashboard'), OBJECT_ID(N'studio.object_ownership'),
      OBJECT_ID(N'studio.object_access'), OBJECT_ID(N'studio.object_access_audit'))
     OR f.referenced_object_id IN (OBJECT_ID(N'studio.designer_dashboard'), OBJECT_ID(N'studio.object_ownership'))
   ORDER BY [table_name], f.name FOR XML PATH('foreign_key'), TYPE) AS [foreign_keys]
 FOR XML PATH('dashboard_sharing_preflight'), TYPE
) AS [OPEN_AND_SAVE_XML];
