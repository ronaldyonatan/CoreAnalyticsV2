-- Pemeriksaan oleh DBA dengan identitas koneksi yang digunakan CoreAnalytics.
-- Hanya membaca metadata. Tidak mengubah hak akses atau menampilkan baris pasien.
USE [JEC_HIS_LIVE];
GO
SELECT DB_NAME() AS database_name, USER_NAME() AS database_user,
  HAS_PERMS_BY_NAME(N'dbo.Registration', N'OBJECT', N'SELECT') AS can_read_registration,
  HAS_PERMS_BY_NAME(N'dbo.PatientIdentityTracking', N'OBJECT', N'SELECT') AS can_read_tracking;
GO
-- Uji masing-masing tabel secara terpisah jika objek tidak terlihat di metadata.
SELECT TOP (0) RegistrationNo FROM dbo.Registration;
GO
SELECT TOP (0) RegistrationNo FROM dbo.PatientIdentityTracking;
GO
