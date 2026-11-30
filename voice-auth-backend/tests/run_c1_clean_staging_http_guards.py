"""One-command offline HTTP guard regression against the real management blueprint.

No database connections, no HTTP network traffic, and no runtime source modifications.
The real route module is imported; BEAM and PG providers are mocked at request time.
"""
import json
import os
import sys
import unittest
from pathlib import Path

TARGET = 'coreanalytics_c1_migration_test'

def main():
    if Path('app/routes/management_api.py').is_file() is False:
        raise SystemExit('FAIL: run from voice-auth-backend project root')
    from tests import test_c1_clean_staging_http_guards as suite_module
    suite = unittest.defaultTestLoader.loadTestsFromModule(suite_module)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    print(json.dumps({
        'status': 'PASS_C1_CLEAN_STAGING_HTTP_GUARD_OFFLINE' if result.wasSuccessful() else 'FAIL_C1_CLEAN_STAGING_HTTP_GUARD_OFFLINE',
        'database_target': TARGET,
        'tests_run': result.testsRun,
        'failures': len(result.failures),
        'errors': len(result.errors),
        'http_simulation': 'Flask test_client + mocked adapter/verifier/BEAM',
        'real_http_login_tested': False,
        'real_db_adapter_tested': False,
        'db_writes': False,
        'production_modified': False,
        'cutover_allowed': False,
    }, indent=2))
    return 0 if result.wasSuccessful() else 1

if __name__ == '__main__':
    sys.exit(main())
