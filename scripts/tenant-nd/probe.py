"""Run inside the new gateway only. No login, session creation or external requests."""
import gateway as api
from app.routes.c1_studio_native_connections_api import _key, _vault_key
from app.services.identity_pg_connection import identity_connect

if len(_key())!=32 or len(_vault_key())!=32:
    raise RuntimeError("Key configuration")
with api.directory() as db:
    api.binding(db)
    result,scope=api.profile(db, api.ACTOR)
    if result['active']['role']!='Internal Admin' or len(scope['modules'])!=2:
        raise RuntimeError("Unexpected role")
    # Provision the directory projection before the first entry. It cannot authenticate independently.
    if not db.execute('SELECT 1 FROM ca_identity.user_account WHERE user_id=%s',(api.ACTOR,)).fetchone():
        api.engine.sync(db,scope)

with identity_connect(application_name='tenant_readiness') as db:
    db.execute('SET TRANSACTION READ ONLY')
    if not db.execute("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()").fetchone()[0]:
        raise RuntimeError("TLS required")
    if db.execute("SELECT count(*) FROM ca_identity.user_account WHERE user_id=%s AND is_active", (api.ACTOR,)).fetchone()[0]!=1:
        raise RuntimeError("Missing projection")
print('PASS tenant binding, dedicated keys, TLS and internal directory projection')
