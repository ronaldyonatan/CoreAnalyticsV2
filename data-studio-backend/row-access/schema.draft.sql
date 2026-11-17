/* DRAFT SOURCE ONLY — do not run independently.
   Deployment must be atomic with the signed gateway and fail-closed coverage. */
CREATE TABLE studio.dataset_row_policy (
 dataset_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy PRIMARY KEY,
 column_name nvarchar(128) NOT NULL,
 enabled bit NOT NULL CONSTRAINT DF_dataset_row_policy_enabled DEFAULT 0,
 version int NOT NULL CONSTRAINT DF_dataset_row_policy_version DEFAULT 1,
 updated_by uniqueidentifier NOT NULL,
 updated_at_utc datetime2(3) NOT NULL CONSTRAINT DF_dataset_row_policy_updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_dataset_row_policy_dataset FOREIGN KEY(dataset_id) REFERENCES studio.dataset(dataset_id) ON DELETE CASCADE,
 CONSTRAINT FK_dataset_row_policy_user FOREIGN KEY(updated_by) REFERENCES dbo.core_user(user_id),
 CONSTRAINT CK_dataset_row_policy_column CHECK(DATALENGTH(column_name)>0),
 CONSTRAINT CK_dataset_row_policy_version CHECK(version>0)
);
CREATE TABLE studio.dataset_row_policy_grant (
 grant_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy_grant PRIMARY KEY DEFAULT NEWID(),
 dataset_id uniqueidentifier NOT NULL,
 principal_type varchar(8) NOT NULL,
 principal_id uniqueidentifier NOT NULL,
 allowed_value nvarchar(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
 CONSTRAINT FK_dataset_row_policy_grant_policy FOREIGN KEY(dataset_id) REFERENCES studio.dataset_row_policy(dataset_id) ON DELETE CASCADE,
 CONSTRAINT CK_dataset_row_policy_principal CHECK(principal_type IN ('USER','GROUP')),
 CONSTRAINT CK_dataset_row_policy_value CHECK(DATALENGTH(allowed_value)>0)
);
CREATE INDEX IX_dataset_row_policy_grant_resolve ON studio.dataset_row_policy_grant(dataset_id,principal_type,principal_id) INCLUDE(allowed_value);
CREATE TABLE studio.dataset_row_policy_audit (
 audit_id uniqueidentifier NOT NULL CONSTRAINT PK_dataset_row_policy_audit PRIMARY KEY DEFAULT NEWID(),
 dataset_id uniqueidentifier NOT NULL,
 actor_user_id uniqueidentifier NOT NULL,
 action_type varchar(12) NOT NULL,
 previous_version int NULL,
 new_version int NOT NULL,
 occurred_at_utc datetime2(3) NOT NULL CONSTRAINT DF_dataset_row_policy_audit_at DEFAULT SYSUTCDATETIME(),
 CONSTRAINT CK_dataset_row_policy_audit_action CHECK(action_type IN ('CREATE','UPDATE','ENABLE','DISABLE'))
);
