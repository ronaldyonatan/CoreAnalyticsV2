"""Embed the shared SQL header scanner in migration 032, with runtime fixtures."""
from pathlib import Path
from sql_procedure_header import DECLARATIONS, NORMALIZE, SELF_TESTS

ROOT = Path(__file__).resolve().parents[1]
PATH = ROOT / 'data-studio-backend/migrations/032_TYPESENSE_INTERNAL_HTTP_TRIAL_DEV.sql'
START = '-- BEGIN TYPESENSE RPC HEADER NORMALIZATION'
END = '-- END TYPESENSE RPC HEADER NORMALIZATION'
LEGACY = """-- Accept the known installed declaration forms; never CREATE over an existing RPC.
IF LEFT(@next,26)=N'CREATE OR ALTER PROCEDURE ' SET @next=STUFF(@next,1,26,N'ALTER PROCEDURE ');
ELSE IF LEFT(@next,17)=N'CREATE PROCEDURE ' SET @next=STUFF(@next,1,17,N'ALTER PROCEDURE ');
ELSE IF LEFT(@next,16)<>N'ALTER PROCEDURE ' THROW 53815,'TYPESENSE_RPC_HEADER_UNEXPECTED',1;"""


def generate(source):
    block = (START + '\n' + DECLARATIONS
             + '\n DECLARE @ddl_patched_rpc nvarchar(max)=@next;\n'
             + SELF_TESTS
             + '\n SET @next=@ddl_patched_rpc;\n'
             + NORMALIZE + '\n' + END)
    if START in source:
        before, remainder = source.split(START, 1)
        _, after = remainder.split(END, 1)
        return before + block + after
    if source.count(LEGACY) != 1:
        raise ValueError('TYPESENSE_HEADER_GENERATION_ANCHOR_MISMATCH')
    return source.replace(LEGACY, block)


if __name__ == '__main__':
    PATH.write_text(generate(PATH.read_text()))
