USE master;
GO

-- Informasi database sumber
SELECT
    name AS DatabaseName,
    state_desc AS DatabaseStatus,
    recovery_model_desc AS RecoveryModel,
    compatibility_level AS CompatibilityLevel
FROM sys.databases
WHERE name = 'COREANALYTICS';


-- Ukuran database
SELECT
    DB_NAME(database_id) AS DatabaseName,
    type_desc AS FileType,
    SUM(size) * 8.0 / 1024 AS SizeMB
FROM sys.master_files
WHERE database_id = DB_ID('COREANALYTICS')
GROUP BY database_id, type_desc;


-- Lima backup FULL terbaru
SELECT TOP (5)
    bs.database_name,
    bs.backup_start_date,
    bs.backup_finish_date,
    bs.type AS BackupType,
    CAST(
        bs.backup_size / 1024.0 / 1024
        AS DECIMAL(18,2)
    ) AS BackupSizeMB,
    CAST(
        bs.compressed_backup_size / 1024.0 / 1024
        AS DECIMAL(18,2)
    ) AS CompressedSizeMB,
    bs.is_copy_only,
    bs.is_password_protected,
    bs.key_algorithm AS EncryptionAlgorithm,
    bs.encryptor_type AS EncryptorType,
    bmf.physical_device_name AS BackupLocation
FROM msdb.dbo.backupset bs
LEFT JOIN msdb.dbo.backupmediafamily bmf
    ON bs.media_set_id = bmf.media_set_id
WHERE bs.database_name = 'COREANALYTICS'
  AND bs.type = 'D'
ORDER BY bs.backup_finish_date DESC;