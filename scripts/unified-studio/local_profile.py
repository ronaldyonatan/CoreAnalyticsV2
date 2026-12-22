"""Fixed process-level PostgreSQL identity for the shared Docker Desktop cluster."""
import os
from uuid import UUID

SLOT = UUID(os.environ["CA_SHARED_SLOT"]).hex
DATABASE = 'studio_' + SLOT
APP = 'app_' + SLOT
WORKER = 'worker_' + SLOT
DIRECTORY = 'directory_' + SLOT


def physical(params, worker):
    # Logical names used by the existing native adapters are checked first.
    logical = 'coreanalytics_pipeline_worker' if worker else 'coreanalytics_app'
    if (params.get('dbname') != 'coreanalytics' or params.get('user') != logical
            or params.get('host') != 'postgres-db' or params.get('port') != 5432
            or params.get('hostaddr') or params.get('sslmode') != 'verify-full'
            or not params.get('sslrootcert') or not params.get('password')):
        raise ValueError('SHARED_PROFILE_INVALID')
    return dict(params,dbname=DATABASE,user=WORKER if worker else APP)
