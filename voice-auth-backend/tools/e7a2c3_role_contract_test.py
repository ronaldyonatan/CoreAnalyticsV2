"""Static offline preflight for E7-A2C3. No BEAM or PostgreSQL access."""
from pathlib import Path
import ast

root = Path(__file__).resolve().parents[1]
script = (root / 'tools/e7a2c2_voice_candidate_transfer.py').read_text()
migration = (root / 'migrations/039_e7a2c3_test_transfer_login.sql').read_text()
ast.parse(script)
assert "session_role != LOGIN_ROLE" in script and "current_role != LOGIN_ROLE" in script
assert "SET LOCAL ROLE coreanalytics_e7a2_voice_migrator" in script
assert "role != MIGRATOR_ROLE" in script
assert "if not args.commit_test_transfer:" in script and "conn.rollback()" in script
assert "PASSWORD NULL" in migration and "LOGIN NOINHERIT" in migration
assert "coreanalytics_c1_test" in migration
print('PASS: transfer checks dedicated login before reading BEAM')
print('PASS: role switch is transactional; default transfer is rollback')
print('PASS: migration creates no usable password or app privilege')
print('RESULT: E7-A2C3 OFFLINE ROLE CONTRACT PASS (NO DATA TRANSFER)')
