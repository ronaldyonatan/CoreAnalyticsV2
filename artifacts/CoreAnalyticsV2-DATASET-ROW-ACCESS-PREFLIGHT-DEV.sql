/* Read-only preflight for future dataset row-level access. No policy or grant changes.
   Shows object hashes and aggregate counts; does not return data, credentials or SQL text. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SELECT (
 SELECT DB_NAME() AS [database_name], SYSUTCDATETIME() AS [checked_at_utc],
  (SELECT v.object_name,
    CASE WHEN OBJECT_DEFINITION(OBJECT_ID(v.object_name)) IS NULL THEN 0 ELSE 1 END AS definition_visible,
    CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),OBJECT_DEFINITION(OBJECT_ID(v.object_name)))),2) AS definition_sha256
   FROM (VALUES (N'studio.fnStudioAccessLevel'),(N'studio.spObjectAccessControlV2'),
     (N'studio.spObjectAccessRpc'),(N'studio.spDesignerDashboardRpc'),(N'studio.spDatasetQueryRpc')) v(object_name)
   FOR XML PATH('object'),TYPE) AS [definitions],
  CASE WHEN OBJECT_ID(N'studio.dataset_row_policy',N'U') IS NULL THEN 0 ELSE 1 END AS [row_policy_table_present],
  CASE WHEN OBJECT_ID(N'studio.spDatasetRowAccessRpc',N'P') IS NULL THEN 0 ELSE 1 END AS [row_policy_rpc_present],
  (SELECT access_mode,COUNT_BIG(*) AS dataset_count FROM studio.dataset GROUP BY access_mode FOR XML PATH('kind'),TYPE) AS [dataset_modes],
  (SELECT COUNT_BIG(*) FROM studio.object_access WHERE object_type='DATASET') AS [dataset_share_count],
  CASE WHEN OBJECT_ID(N'studio.fnObjectAccessHmac256',N'FN') IS NULL THEN 0 ELSE 1 END AS [hmac_function_present],
  CASE WHEN EXISTS(SELECT 1 FROM studio.object_access_rpc_key WHERE key_id=1 AND enabled=1) THEN 1 ELSE 0 END AS [authorization_key_enabled]
 FOR XML PATH('dataset_row_access_preflight'),TYPE
) AS [OPEN_AND_SAVE_XML];
