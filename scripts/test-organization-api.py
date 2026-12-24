"""Check the production organization API without any credentials or network."""
import os
from unittest.mock import MagicMock, patch
from flask import Flask
os.environ.update(CORE_API_URL='https://fixture.invalid', BEAM_X_CONNECTION='fixture', BEAM_X_TOKEN='fixture',
                  CORE_PG_POOL_PROFILE='production',CORE_PG_POOL_SERVICE='voice-auth',STUDIO_PARQUET_STORAGE='oss')
from app.studio_native_runtime import register_native_studio
from app.routes import organization_registry as registry

app=Flask(__name__)
register_native_studio(app)
client=app.test_client()
url='/api/studio/saas-admin'
assert client.get(url).status_code==401
client.set_cookie('core_session','pg.example')
with patch.object(registry,'current_session',return_value={'user_id':'native-actor'}), patch.object(registry,'identity_connect') as connect:
    query=connect.return_value.__enter__.return_value.execute
    query.return_value.fetchone.return_value=([],)
    assert client.get(url+'?access=1').json=={'allowed':False}
    assert client.get(url).status_code==403
    assert client.get(url+'?actor=another').status_code==400
    query.return_value.fetchone.return_value=([{'slug':'one'}],)
    assert client.get(url+'?access=1').json=={'allowed':True}
    result=client.get(url)
    assert result.json=={'organizations':[{'slug':'one'}]} and 'no-store' in result.headers['Cache-Control']
    assert query.call_args.args[1]==('native-actor',)
    assert client.post(url,json={'actor':'other'}).status_code>=400
    query.side_effect=RuntimeError('private')
    failure=client.get(url)
    assert failure.status_code==503 and b'private' not in failure.data
print('PASS organization registry, authentication, access and read-only API')
