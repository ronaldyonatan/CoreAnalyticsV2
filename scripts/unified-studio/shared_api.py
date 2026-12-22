"""One local Studio API. Keep at most four active tenant runtimes, each with a
fixed environment and its own bounded pool. No per-request changes to os.environ.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import hmac
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
from uuid import UUID

from flask import Flask, request, jsonify, Response

api = Flask('shared-studio')
api.config['MAX_CONTENT_LENGTH'] = 26*1024*1024
lock = threading.Lock()
runtimes = {}
LIMIT = 4
IDLE = 90


class LocalClient(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=100)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


@dataclass
class Runtime:
    process: subprocess.Popen
    path: Path
    revision: int
    active: int = 0
    last: float = 0


def retire(key):
    entry = runtimes.pop(key)
    entry.process.terminate()
    try:
        entry.process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        entry.process.kill()
        entry.process.wait()
    entry.path.unlink(missing_ok=True)


def reap():
    while True:
        time.sleep(10)
        with lock:
            for key, item in list(runtimes.items()):
                if not item.active and (time.monotonic()-item.last > IDLE or item.process.poll() is not None):
                    retire(key)


@contextmanager
def runtime(key, config):
    with lock:
        item = runtimes.get(key)
        revision = config.stat().st_mtime_ns
        if item and (item.process.poll() is not None or item.revision != revision):
            if item.active:
                raise RuntimeError('Configuration changed')
            retire(key)
            item = None
        if not item:
            if len(runtimes) >= LIMIT:
                idle = [(v.last,k) for k,v in runtimes.items() if not v.active]
                if not idle:
                    raise RuntimeError('Busy')
                retire(min(idle)[1])
            path = Path('/tmp') / (key+'.sock')
            path.unlink(missing_ok=True)
            env = dict(os.environ, **json.loads(config.read_text()))
            if env['CA_SHARED_SLOT'] != key or UUID(env['STUDIO_SLOT']).hex != key:
                raise RuntimeError('Configuration mismatch')
            process = subprocess.Popen([sys.executable, '/app/tenant_service.py'],env=env)
            item = Runtime(process,path,revision)
            runtimes[key] = item
        item.active += 1
    try:
        for _ in range(200):
            if item.process.poll() is not None:
                raise RuntimeError('Unavailable')
            if item.path.exists():
                break
            time.sleep(.05)
        yield item.path
    finally:
        with lock:
            item.active -= 1
            item.last = time.monotonic()


@api.post('/dispatch')
def dispatch():
    try:
        scope = request.get_json()['scope']
        key = UUID(scope['slot']).hex
        folder = Path('/run/slots') / key
        expected = (folder/'bridge.key').read_text().strip()
        if (not expected or not hmac.compare_digest(request.headers.get('Authorization',''), 'Bearer '+expected)
                or scope.get('deployment')!='shared' or str(UUID(scope['tenant']))!=(folder/'tenant').read_text()):
            raise ValueError()
    except (ValueError, KeyError, TypeError, AttributeError, OSError):
        return jsonify(code='FORBIDDEN'),403
    try:
        with runtime(key,folder/'api.json') as path:
            client = LocalClient(path)
            try:
                client.request('POST','/dispatch',request.get_data(),{
                    'Content-Type':'application/json','Authorization':request.headers['Authorization']})
                response = client.getresponse()
                if not response.getheader('Content-Type','').startswith('application/json'):
                    raise RuntimeError('Invalid response')
                return Response(response.read(), status=response.status, mimetype='application/json')
            finally:
                client.close()
    except (ValueError,RuntimeError,OSError,http.client.HTTPException):
        return jsonify(code='STUDIO_TEMPORARILY_UNAVAILABLE'),503


if __name__=='__main__':
    os.umask(0o077)
    threading.Thread(target=reap,daemon=True).start()
    api.run(host='0.0.0.0',port=5001,threaded=True,debug=False,use_reloader=False)
