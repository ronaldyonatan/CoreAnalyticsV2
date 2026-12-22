"""Loopback only, inside an authenticated, single-slot Studio API runtime."""
import hmac
import http.client
import os
from pathlib import Path
import re
import threading
import time
from uuid import UUID, uuid4

from flask import Flask, request, jsonify, Response
from werkzeug.serving import make_server, WSGIRequestHandler

ACTIONS = {'output-page','output-aggregate','historical-audit-page','historical-diff','analyze','duplicates'}


class Quiet(WSGIRequestHandler):
    def log_request(self,*args,**kwargs):
        pass


def start(slot, config):
    if UUID(os.environ['CA_SHARED_SLOT'])!=slot or config.name!=slot.hex:
        raise ValueError('Reader slot mismatch')
    token = (config/'reader.key').read_text().strip()
    if not re.fullmatch('[a-f0-9]{64}',token):
        raise ValueError('Reader token invalid')
    host = 'ca-local-reader-'+slot.hex
    demand = Path('/run/reader-demand')/slot.hex
    app = Flask('slot-reader')
    app.config['MAX_CONTENT_LENGTH'] = 65536

    @app.post('/internal/<action>')
    def forward(action):
        if action not in ACTIONS or not hmac.compare_digest(
                request.headers.get('X-Studio-Reader-Token','').encode(),token.encode()):
            return jsonify(success=False),403
        body=request.get_data()
        # Only the UUID filename and mtime are signals. Never write a request payload.
        lease = demand.with_suffix('.'+uuid4().hex)
        lease.touch()
        try:
            demand.touch()
            return send(action,body)
        finally:
            demand.touch()
            lease.unlink(missing_ok=True)

    def send(action,body):
        deadline=time.monotonic()+12
        conn=http.client.HTTPConnection(host,8090,timeout=1)
        while True:
            try:
                conn.connect()
                break
            except OSError:
                conn.close()
                if time.monotonic()>=deadline:
                    return jsonify(success=False,code='READER_BUSY'),503
                time.sleep(.15)
        try:
            # A request can be retried while connecting, never after submission.
            conn.sock.settimeout(55)
            conn.request('POST','/internal/'+action,body,headers={
                'Content-Type':'application/json','X-Studio-Reader-Token':token})
            res=conn.getresponse()
            if not res.getheader('Content-Type','').startswith('application/json'):
                raise ValueError()
            data=res.read(16*1024*1024+1)
            if len(data)>16*1024*1024:
                raise ValueError()
            return Response(data,status=res.status,mimetype='application/json',
                            headers={'Cache-Control':'no-store'})
        except (OSError,http.client.HTTPException,ValueError):
            return jsonify(success=False,code='READER_UNAVAILABLE'),503
        finally:
            conn.close()

    server=make_server('127.0.0.1',0,app,threaded=True,request_handler=Quiet)
    url='http://127.0.0.1:'+str(server.server_port)
    os.environ.update(STUDIO_PARQUET_READER_URL=url,STUDIO_HEALTH_READER_URL=url)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    return url
