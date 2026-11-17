/* Read-only preflight for PostgreSQL query datasets. No data, grants or definitions change. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SELECT (
 SELECT DB_NAME() AS [database_name], SYSUTCDATETIME() AS [checked_at_utc],
  CASE WHEN OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetQueryRpc')) IS NULL THEN 0 ELSE 1 END AS [query_rpc_visible],
  CONVERT(varchar(64), HASHBYTES('SHA2_256', CONVERT(varbinary(max), OBJECT_DEFINITION(OBJECT_ID(N'studio.spDatasetQueryRpc')))), 2) AS [query_rpc_sha256],
  CASE WHEN OBJECT_ID(N'studio.dataset_query_source',N'U') IS NULL THEN 0 ELSE 1 END AS [query_source_table_present],
  (SELECT name, definition, is_disabled, is_not_trusted FROM sys.check_constraints
   WHERE parent_object_id=OBJECT_ID(N'studio.dataset_query_source') FOR XML PATH('constraint'), TYPE) AS [constraints],
  (SELECT connection_id, connection_name, connection_type, database_name, is_active
   FROM studio.connection WHERE LOWER(connection_type) IN ('postgres','postgresql')
   ORDER BY connection_name FOR XML PATH('connection'), TYPE) AS [postgres_connections]
 FOR XML PATH('postgres_query_preflight'),TYPE
) AS [OPEN_AND_SAVE_XML];
