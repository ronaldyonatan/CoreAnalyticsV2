"""One internal process and database per Studio instance. No published ports."""
import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
from pathlib import Path
from uuid import UUID, uuid5

import psycopg
from flask import Flask, request, jsonify, Response
from app.studio_native_runtime import register_native_studio

studio = Flask('isolated-native-studio')
register_native_studio(studio)
gateway = Flask('organization-dispatch')
gateway.config['MAX_CONTENT_LENGTH'] = 26*1024*1024
slot = UUID(os.environ['STUDIO_SLOT'])
shared = bool(os.getenv('CA_SHARED_SLOT'))
config = Path('/run/slots') / slot.hex if shared else Path('/run/studio')
secret = (config / 'bridge.key').read_text().strip()
database, directory = 'coreanalytics', 'studio_directory'
if shared:
    from local_profile import DATABASE, DIRECTORY
    database, directory = DATABASE, DIRECTORY
lock = threading.Lock()
routes = {'Connections':'data_studio','Datasets':'studio_datasets','ETL & Pipelines':'studio_pipelines',
          'Scheduler':'studio_scheduler','Data Forensics':'studio_forensics','Chart Library':'studio_charts',
          'Dashboard Designer':'studio_designer','Dashboard Library':'dashboards'}
cached = None


def sync(db,scope):
    # There are no password logins in this DB. Only directory attributes needed by Studio.
    members = {m['id']:m for m in scope['members']}
    db.execute("UPDATE ca_identity.user_account SET is_active=false WHERE is_active")
    for uid,m in members.items():
        db.execute("""INSERT INTO ca_identity.user_account(user_id,username,display_name)
            VALUES(%s,%s,%s) ON CONFLICT(user_id) DO UPDATE SET
            is_active=true,display_name=EXCLUDED.display_name""",(uid,UUID(uid).hex,m['name']))
    db.execute("DELETE FROM ca_identity.user_group_member")
    db.execute("DELETE FROM ca_identity.group_menu_access")
    db.execute("UPDATE ca_identity.user_group SET is_active=false")
    enabled = {name for name in routes if ('Dashboards' if name=='Dashboard Library' else 'Data Studio') in scope['modules']}
    managers=dict(id=str(uuid5(slot,'managers')),name='Organization managers',
                  routes=list(enabled),members=[uid for uid,m in members.items() if m['manager']])
    for group in [managers,*scope['groups']]:
        gid = group['id']
        db.execute("""INSERT INTO ca_identity.user_group(group_id,group_code,group_name)
            VALUES(%s,%s,%s) ON CONFLICT(group_id) DO UPDATE SET group_name=EXCLUDED.group_name,is_active=true""",
            (gid,UUID(gid).hex,group['name']))
        for uid in group['members']:
            if uid in members:
                db.execute("INSERT INTO ca_identity.user_group_member(group_id,user_id) VALUES(%s,%s)",(gid,uid))
        db.execute("""INSERT INTO ca_identity.group_menu_access(group_id,menu_id,can_view,can_create,can_edit,can_delete)
          SELECT %s,menu_id,true,true,true,true FROM ca_identity.menu WHERE route_key=ANY(%s) AND is_active""",
          (gid,[routes[r] for r in enabled.intersection(group['routes'])]))


def session(scope):
    global cached
    tenant=UUID(scope['tenant'])
    token=secrets.token_urlsafe(40)
    version=hashlib.sha256(json.dumps([scope[k] for k in ('tenant','members','groups','modules')],sort_keys=True).encode()).digest()
    with lock:
        with psycopg.connect(host='postgres-db',dbname=database,user=directory,
            password=os.environ['DIRECTORY_PASSWORD'],sslmode='verify-full',sslrootcert=os.environ['CORE_IDENTITY_PG_SSLROOTCERT'],
            connect_timeout=4,options='-c TimeZone=Asia/Jakarta -c statement_timeout=5000') as db:
            # A slot stays pinned even if the main enrollment database is restored.
            db.execute('INSERT INTO public.studio_binding(singleton,tenant) VALUES(1,%s) ON CONFLICT DO NOTHING',(tenant,))
            if db.execute('SELECT tenant FROM public.studio_binding WHERE singleton=1').fetchone()[0]!=tenant:
                raise PermissionError('tenant mismatch')
            if version!=cached:
                sync(db,scope)
            db.execute("DELETE FROM ca_identity.user_session WHERE expires_at<localtimestamp")
            db.execute("""INSERT INTO ca_identity.user_session(user_id,session_token_hash,auth_method,expires_at)
                VALUES(%s,%s,'PASSWORD',localtimestamp+interval '2 minutes')""",
                (scope['actor'],hashlib.sha256(token.encode()).hexdigest()))
        cached=version
    return token


@gateway.post('/dispatch')
def dispatch():
    if not secret or not hmac.compare_digest(request.headers.get('Authorization',''),'Bearer '+secret):
        return jsonify(code='FORBIDDEN'),403
    body=request.get_json()
    scope=body['scope']
    path=body['endpoint']
    if UUID(scope['slot'])!=slot or not path.startswith(('studio/native-','studio/historical-validation','user-appearance')):
        return jsonify(code='FORBIDDEN'),403
    try:
        token=session(scope)
    except Exception as exc:
        gateway.logger.error('Directory sync failed %s %s',type(exc).__name__,getattr(exc,'sqlstate',''))
        return jsonify(code='DIRECTORY_UNAVAILABLE'),503
    csrf=secrets.token_urlsafe(32)
    with studio.test_client(use_cookies=False) as client:
        res=client.open('/api/'+path,method=body['method'],data=base64.b64decode(body['data'],validate=True),
           query_string=body['query'],content_type=body['content_type'],base_url='http://localhost:8080',
           headers={'Cookie':'core_session=pg.'+token+'; core_csrf='+csrf,'Origin':'http://localhost:8080','X-CSRF-Token':csrf})
        if not res.is_json:
            return jsonify(code='STUDIO_INVALID_RESPONSE'),res.status_code if res.status_code>=400 else 502
        return Response(res.get_data(),status=res.status_code,mimetype='application/json')


if __name__=='__main__':
    if shared:
        if os.getenv('CA_READER_POOL')=='YES_LOCAL_ONLY':
            import reader_proxy
            reader_proxy.start(slot,config)
        from werkzeug.serving import make_server
        make_server('unix:///tmp/'+slot.hex+'.sock',0,gateway,threaded=True).serve_forever()
    else:
        gateway.run(host='0.0.0.0',port=5001,threaded=True,debug=False,use_reloader=False)
