/* Read-only DEV diagnostic. Does not modify data or expose recordings, names,
   embeddings or user IDs. Voice login and archive checks share this log; use
   timestamps to identify the controlled trials. Times are database-local. */
USE [CoreAnalytics];
SET NOCOUNT ON;
SELECT TOP (20) created_at, decision, best_score, second_best_score,
       score_margin, threshold_used, model_name
FROM dbo.core_voice_auth_log
ORDER BY created_at DESC;
