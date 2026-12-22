"""Offline native service gates. No database connection or notification delivery."""
import os
from datetime import datetime
os.environ.update(CORE_API_URL='https://fixture.invalid', BEAM_X_CONNECTION='fixture', BEAM_X_TOKEN='fixture',
    STUDIO_PARQUET_STORAGE='oss',CORE_PG_POOL_PROFILE='production',CORE_PG_POOL_SERVICE='voice-auth',
    CORE_DATA_ALERTS='oss',STUDIO_PRESENTATION_DESIGNER='oss', STUDIO_DATASET_HEALTH='oss',
    STUDIO_DATASET_REFRESH='oss',STUDIO_LINEAGE='oss',STUDIO_ANALYZE='oss',
    STUDIO_PARQUET_ALLOW_HTTP='true',STUDIO_PARQUET_READER_URL='http://parquet-reader:8090',
    C1_STUDIO_NATIVE_CONNECTIONS_ENABLED='YES_LOCAL_ONLY', C1_STUDIO_NATIVE_PIPELINE_DIRECT='YES_LOCAL_ONLY')
from app.services import notification_card as cards, data_notifications, dataset_analyze, studio_lineage, core_pg_pool
from app.routes import enterprise_architecture_api,studio_dataset_refresh_api

assert enterprise_architecture_api.PRESENTATIONS
assert data_notifications.enabled() and studio_dataset_refresh_api.health_enabled()
assert studio_lineage.enabled() and dataset_analyze.enabled()
assert dataset_analyze.analysis_reader()=='http://parquet-reader:8090'
assert sum(core_pg_pool.LIMITS.values())==24
assert sum(core_pg_pool.LIMITS[k] for k in core_pg_pool._WORKER_SERVICES)==13
os.environ['CORE_PG_POOL_SERVICE']='data-alert-worker'
assert data_notifications.enabled()
assert cards.render(cards.summary([],{k:True for k in cards.LABELS}),datetime.now()).startswith(b'\x89PNG')
os.environ['STUDIO_PARQUET_STORAGE']='local'
assert not data_notifications.enabled() and not dataset_analyze.enabled() and not studio_dataset_refresh_api.health_enabled()
print('PASS native API, pool budget, storage gates and Telegram card PNG')

os.environ['STUDIO_PARQUET_STORAGE']='oss'
os.environ['CORE_PG_POOL_SERVICE']='voice-auth'
from flask import Flask
from app.studio_native_runtime import register_native_studio
app = Flask(__name__)
register_native_studio(app)
client = app.test_client()
for method in ('get','post'):
    assert getattr(client,method)('/api/studio/notifications').status_code==401
assert not any(r.endpoint.startswith(('local_org.', 'local_saas_admin.')) for r in app.url_map.iter_rules())
print('PASS notification authentication and native-only route registration')
