"""Guarded repair of Typesense ownership audit vocabulary; never changes constraints."""
from pathlib import Path
from sql_procedure_header import DECLARATIONS, NORMALIZE, SELF_TESTS

ROOT = Path(__file__).resolve().parents[1]
PATH = ROOT/'data-studio-backend/migrations/032C_TYPESENSE_AUDIT_FIX_DEV.sql'
MARKER = 'TYPESENSE_OWNERSHIP_AUDIT_FIX_V1'
PAIRS = [
    ("VALUES(@actor,'CONNECTION',@id,'CREATE',@actor);", "VALUES(@actor,'CONNECTION',@id,'REGISTER',@actor);"),
    ("INSERT studio.object_access_audit(actor_user_id,object_type,object_id,action_type) VALUES(@actor,'CONNECTION',@id,'UPDATE');", '-- Connection metadata edits retain updated_by/updated_at, like the existing connection RPC.'),
    (' -- TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108', ' -- TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108\n -- '+MARKER),
]

def literal(text): return "N'"+text.replace("'", "''")+"'"

def generate():
    text = """-- Run in COREANALYTICS after patch 032. No connection records or constraints are changed.
-- The live ownership audit must support REGISTER before this patch can run.
SET NOCOUNT ON; SET XACT_ABORT ON;
IF DB_NAME()<>N'COREANALYTICS' THROW 53840,'TYPESENSE_AUDIT_WRONG_DATABASE',1;
IF @@TRANCOUNT<>0 THROW 53841,'RUN_WITHOUT_OPEN_TRANSACTION',1;
DECLARE @current nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'studio.spTypesenseConnectionRpc')),
 @next nvarchar(max),@needle nvarchar(max),@replacement nvarchar(max);
IF @current IS NULL THROW 53842,'TYPESENSE_RPC_NOT_VISIBLE',1;
IF CHARINDEX(N'TYPESENSE_OWNERSHIP_AUDIT_FIX_V1',@current)>0
BEGIN SELECT N'TYPESENSE_AUDIT_FIX_ALREADY_INSTALLED' AS result; RETURN; END;
IF CHARINDEX(N'TYPESENSE_INTERNAL_HTTP_TRIAL_172_16_20_49_8108',@current)=0
 THROW 53843,'RUN_TYPESENSE_HTTP_PATCH_032_FIRST',1;
IF OBJECT_ID(N'studio.typesense_audit_fix_backup',N'U') IS NOT NULL
 THROW 53844,'TYPESENSE_AUDIT_BACKUP_EXISTS_REVIEW_REQUIRED',1;
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'studio.object_access_audit')
 AND UPPER(definition) LIKE N'%ACTION_TYPE%' AND UPPER(definition) LIKE N'%REGISTER%' AND is_disabled=0)
 THROW 53845,'TYPESENSE_AUDIT_REGISTER_CONTRACT_NOT_CONFIRMED',1;
SET @next=@current;
"""
    for before, after in PAIRS:
        text += 'SET @needle='+literal(before)+';\nSET @replacement='+literal(after)+';\n'
        text += "IF (LEN(@next)-LEN(REPLACE(@next,@needle,N'')))/LEN(@needle)<>1 THROW 53846,'TYPESENSE_AUDIT_PATCH_ANCHOR_MISMATCH',1;\nSET @next=REPLACE(@next,@needle,@replacement);\n"
    text += DECLARATIONS + '\n DECLARE @ddl_patched_rpc nvarchar(max)=@next;\n' + SELF_TESTS + '\n SET @next=@ddl_patched_rpc;\n' + NORMALIZE
    text += """
BEGIN TRY
 BEGIN TRAN;
 CREATE TABLE studio.typesense_audit_fix_backup (
  backup_id tinyint NOT NULL PRIMARY KEY CHECK(backup_id=1),
  original_definition nvarchar(max) NOT NULL,installed_definition nvarchar(max) NOT NULL,
  installed_at_utc datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME()
 );
 INSERT studio.typesense_audit_fix_backup(backup_id,original_definition,installed_definition) VALUES(1,@current,@next);
 EXEC sys.sp_executesql @next;
 COMMIT;
 SELECT N'TYPESENSE_OWNERSHIP_AUDIT_FIXED' AS result;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
"""
    return text

if __name__ == '__main__': PATH.write_text(generate())
