"""Synthetic accounts on loopback trial only. Never use production identity or credentials."""
import http.client
import json

HOST = '127.0.0.1:18094'
slug = 'nitrasanata-dharma'
ADMIN = 'core_session=pg.'+'a'*64

def req(path, payload=None, status=200, cookie=ADMIN, member=False, organization=slug, origin=None, method=None):
    conn = http.client.HTTPConnection(HOST, timeout=20)
    headers = {'Origin':origin or 'http://'+HOST,'Content-Type':'application/json','Cookie':cookie,
               'X-Core-Scope':'member' if member else 'internal','X-Core-Organization':organization}
    body = json.dumps(payload if path.startswith('native/') else {'slug':slug,**payload}) if payload is not None else None
    conn.request(method or ('GET' if body is None else 'POST'),'/voice-api/api/nd/'+path,body,headers)
    response = conn.getresponse()
    obj = json.loads(response.read())
    conn.close()
    assert response.status==status,(path,response.status,obj.get('code'))
    if response.getheader('Set-Cookie'):
        obj['cookie'] = response.getheader('Set-Cookie').split(';')[0]
    return obj

