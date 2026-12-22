"""Docker Desktop only. Proxy a verified local organization to its dedicated Studio."""
import base64
import os
from pathlib import Path
from uuid import UUID

import requests
from flask import request, jsonify, Response
from app.services.identity_pg_connection import identity_connect
from app.routes.local_organizations import org_bp, COOKIE, digest, quota


def grows_storage(method, endpoint):
    path = endpoint.rstrip('/')
    if method=='POST':
        return (path in {'studio/native-connections','studio/native-pipeline-drafts',
                'studio/native-charts','studio/native-designer/dashboards','studio/native-scheduler'}
                or path.endswith(('/runs','/stored-datasets','/sql-query-datasets','/direct-datasets','/refresh','/saved')))
    return method=='PUT' and path.startswith(('studio/native-charts/','studio/native-designer/dashboards/',
                                              'studio/native-pipeline-drafts/'))


@org_bp.route('/api/local-org/native/<slug>/<uuid:actor>/<path:endpoint>', methods=['GET','POST','PATCH','PUT','DELETE'])
def native_studio(slug, actor, endpoint):
    origin = 'http://' + request.host
    if (os.getenv('CORE_LOCAL_STUDIO_BRIDGE') != 'YES_LOCAL_ONLY'
            or os.getenv('CORE_LOCAL_ORGANIZATIONS') != 'YES_LOCAL_ONLY'
            or os.getenv('CORE_IDENTITY_PG_HOST') != 'postgres-db'
            or request.host not in ('localhost:8080','127.0.0.1:8080')
            or request.headers.get('X-Core-Organization') != 'local'
            or request.headers.get('Origin',origin if request.method=='GET' else '') != origin
            or request.headers.get('Sec-Fetch-Site','same-origin') != 'same-origin'
            or not endpoint.startswith(('studio/native-', 'studio/historical-validation', 'user-appearance'))
            or '..' in endpoint or '\\' in endpoint):
        return jsonify(success=False,code='FORBIDDEN'),403
    request.max_content_length=16*1024*1024
    session_key = digest(request.cookies.get(COOKIE, ''))
    with identity_connect(application_name='local_studio_bridge') as db:
        scope = db.execute('SELECT ca_saas.local_studio_context(%s,%s,%s,true)',
                           (session_key,slug,actor)).fetchone()[0]
        if scope and grows_storage(request.method,endpoint):
            limits=quota(db,scope['tenant'])
            if limits['bytes'] is not None and limits['bytes']>=limits['gib']*1024**3:
                return jsonify(success=False,code='STORAGE_QUOTA'),409
    if not scope:
        return jsonify(success=False,code='FORBIDDEN'),403
    slot = UUID(scope['slot']).hex
    try:
        credential = (Path('/run/tenant-services') / slot).read_text().strip()
        with requests.Session() as client:
            client.trust_env = False
            host = 'studio-shared' if scope.get('deployment') == 'shared' else 'studio-'+slot
            response = client.post('http://'+host+':5001/dispatch',
                headers={'Authorization':'Bearer '+credential}, allow_redirects=False, timeout=(3,105),
                json=dict(scope=scope,method=request.method,endpoint=endpoint,
                          query=request.query_string.decode('ascii'),content_type=request.content_type,
                          data=base64.b64encode(request.get_data()).decode()))
        if response.is_redirect or not response.headers.get('Content-Type','').startswith('application/json'):
            return jsonify(success=False,code='STUDIO_RESPONSE_INVALID'),502
        return Response(response.content, status=response.status_code, mimetype='application/json')
    except (OSError, requests.RequestException, UnicodeError):
        return jsonify(success=False,code='ORGANIZATION_STUDIO_UNAVAILABLE'),503
