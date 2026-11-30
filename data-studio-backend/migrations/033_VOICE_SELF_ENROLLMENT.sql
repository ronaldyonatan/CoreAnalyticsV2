-- Run in the database that owns dbo.spDashboard, after backing up its definition.
SET NOCOUNT ON;
DECLARE @definition nvarchar(max) = OBJECT_DEFINITION(OBJECT_ID(N'dbo.spDashboard', N'P'));
IF @definition IS NULL
    THROW 51000, 'Cannot read dbo.spDashboard definition.', 1;

IF CHARINDEX(N'IF @Mode = ''CoreVoiceProfileSaveSelf''', @definition) > 0
    RETURN;

DECLARE @anchor nvarchar(100) = N'IF @Mode = ''CoreVoiceProfileCreate''';
DECLARE @position int = CHARINDEX(@anchor, @definition);
IF @position = 0 OR CHARINDEX(@anchor, @definition, @position + LEN(@anchor)) > 0
    THROW 51000, 'Expected one CoreVoiceProfileCreate dispatcher.', 1;

DECLARE @mode nvarchar(max) = N'IF @Mode = ''CoreVoiceProfileSaveSelf''
BEGIN
    SET XACT_ABORT ON;

    DECLARE @SelfVoiceID uniqueidentifier = NEWID();
    DECLARE @SelfVoiceUserID uniqueidentifier = TRY_CONVERT(uniqueidentifier, JSON_VALUE(@Payload, ''$.UserID''));
    DECLARE @SelfVoiceExpectedText nvarchar(4000) = JSON_VALUE(@Payload, ''$.ReplaceProfileID'');
    DECLARE @SelfVoiceExpected uniqueidentifier = TRY_CONVERT(uniqueidentifier, @SelfVoiceExpectedText);
    DECLARE @SelfVoiceCurrent uniqueidentifier;
    DECLARE @SelfVoiceDimension int = TRY_CONVERT(int, JSON_VALUE(@Payload, ''$.EmbeddingDimension''));
    DECLARE @SelfVoiceCentroidText varchar(max) = JSON_VALUE(@Payload, ''$.CentroidEmbeddingBase64'');
    DECLARE @SelfVoiceCentroid varbinary(max);
    DECLARE @SelfVoiceThreshold decimal(8,6) = TRY_CONVERT(decimal(8,6), JSON_VALUE(@Payload, ''$.Threshold''));
    DECLARE @SelfVoiceNow datetime2 = SYSDATETIME();
    DECLARE @SelfVoiceSamples TABLE (
        sample_no int PRIMARY KEY,
        storage_path nvarchar(1024) NOT NULL,
        duration_ms int NOT NULL,
        quality_score decimal(8,6) NOT NULL,
        embedding varbinary(max) NOT NULL
    );

    BEGIN TRY
        IF @SelfVoiceUserID IS NULL OR ISNULL(@SelfVoiceDimension, 0) <= 0
            OR @SelfVoiceThreshold IS NULL OR @SelfVoiceThreshold <= 0 OR @SelfVoiceThreshold > 1
            OR (@SelfVoiceExpectedText IS NOT NULL AND @SelfVoiceExpected IS NULL)
            THROW 51000, ''Invalid voice enrollment metadata.'', 1;

        SET @SelfVoiceCentroid = CAST(N'''' AS xml).value(
            ''xs:base64Binary(sql:variable("@SelfVoiceCentroidText"))'', ''varbinary(max)'');
        INSERT INTO @SelfVoiceSamples
        SELECT sample_no, storage_path, duration_ms, quality_score,
            CAST(N'''' AS xml).value(''xs:base64Binary(sql:column("src.embedding_text"))'', ''varbinary(max)'')
        FROM OPENJSON(@Payload, ''$.Samples'') WITH (
            sample_no int ''$.SampleNo'',
            storage_path nvarchar(1024) ''$.StoragePath'',
            duration_ms int ''$.DurationMs'',
            quality_score decimal(8,6) ''$.QualityScore'',
            embedding_text varchar(max) ''$.EmbeddingBase64''
        ) AS src;

        IF ISNULL(DATALENGTH(@SelfVoiceCentroid), 0) <> @SelfVoiceDimension * 4
            OR (SELECT COUNT(*) FROM @SelfVoiceSamples) <> 5
            OR EXISTS (SELECT 1 FROM @SelfVoiceSamples WHERE sample_no NOT BETWEEN 1 AND 5
                OR duration_ms <= 0 OR DATALENGTH(embedding) <> @SelfVoiceDimension * 4)
            THROW 51000, ''Invalid voice enrollment samples.'', 1;

        BEGIN TRANSACTION;
        IF NOT EXISTS (
            SELECT 1 FROM [CoreAnalytics].dbo.core_user WITH (UPDLOCK, HOLDLOCK)
            WHERE user_id = @SelfVoiceUserID AND is_active = 1 AND is_locked = 0
        )
            THROW 51000, ''Account unavailable.'', 1;

        SELECT TOP (1) @SelfVoiceCurrent = voice_profile_id
        FROM [CoreAnalytics].dbo.core_voice_profile WITH (UPDLOCK, HOLDLOCK)
        WHERE user_id = @SelfVoiceUserID AND is_active = 1
        ORDER BY created_at DESC, voice_profile_id DESC;

        IF (@SelfVoiceCurrent <> @SelfVoiceExpected)
            OR (@SelfVoiceCurrent IS NULL AND @SelfVoiceExpected IS NOT NULL)
            OR (@SelfVoiceCurrent IS NOT NULL AND @SelfVoiceExpected IS NULL)
        BEGIN
            ROLLBACK TRANSACTION;
            SELECT CAST(0 AS bit) AS success, ''VOICE_PROFILE_CHANGED'' AS code,
                ''Profil suara sudah berubah. Verifikasi akun kembali sebelum mendaftar.'' AS message;
            RETURN;
        END;

        UPDATE [CoreAnalytics].dbo.core_voice_profile
        SET is_active = 0, updated_at = @SelfVoiceNow
        WHERE user_id = @SelfVoiceUserID AND is_active = 1;

        INSERT INTO [CoreAnalytics].dbo.core_voice_profile (
            voice_profile_id, user_id, model_name, model_version, embedding_dimension,
            centroid_embedding, threshold, sample_count, is_active, created_at, updated_at
        ) VALUES (
            @SelfVoiceID, @SelfVoiceUserID, JSON_VALUE(@Payload, ''$.ModelName''),
            JSON_VALUE(@Payload, ''$.ModelVersion''), @SelfVoiceDimension, @SelfVoiceCentroid,
            @SelfVoiceThreshold, 5, 1, @SelfVoiceNow, @SelfVoiceNow
        );

        INSERT INTO [CoreAnalytics].dbo.core_voice_sample (
            voice_sample_id, voice_profile_id, sample_no, storage_path, duration_ms,
            quality_score, embedding, is_valid, created_at
        )
        SELECT NEWID(), @SelfVoiceID, sample_no, storage_path, duration_ms,
            quality_score, embedding, 1, @SelfVoiceNow
        FROM @SelfVoiceSamples;

        COMMIT TRANSACTION;
        SELECT CAST(1 AS bit) AS success, ''VOICE_ENROLLED'' AS code,
            CONVERT(varchar(36), @SelfVoiceID) AS voice_profile_id,
            JSON_VALUE(@Payload, ''$.ModelName'') AS model_name,
            JSON_VALUE(@Payload, ''$.ModelVersion'') AS model_version,
            5 AS sample_count, CAST(1 AS bit) AS is_active, @SelfVoiceNow AS updated_at;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        SELECT CAST(0 AS bit) AS success, ''VOICE_ENROLL_ERROR'' AS code,
            ''Profil suara tidak dapat disimpan.'' AS message;
    END CATCH;
    RETURN;
END;

';
SET @definition = STUFF(@definition, @position, 0, @mode);
DECLARE @procedure int = PATINDEX(N'%PROCEDURE%', @definition COLLATE Latin1_General_100_CI_AS);
IF @procedure = 0
    THROW 51000, 'Cannot find PROCEDURE header.', 1;
SET @definition = N'ALTER ' + SUBSTRING(@definition, @procedure, LEN(@definition));
EXEC sys.sp_executesql @definition;
