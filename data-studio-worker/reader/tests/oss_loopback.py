"""Loopback-only object endpoint for the production Alibaba OSS client in Docker."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

import alibabacloud_oss_v2 as sdk
from oss_parquet_storage import OssStorage


@contextmanager
def loopback_storage():
    objects = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, code, data=b''):
            self.send_response(code)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('x-oss-request-id', 'fixture')
            self.end_headers()
            self.wfile.write(data)

        def do_PUT(self):
            if self.headers.get('x-oss-forbid-overwrite') != 'true' or self.path in objects:
                self.reply(409, b'<Error><Code>FileAlreadyExists</Code></Error>')
                return
            objects[self.path] = self.rfile.read(int(self.headers['Content-Length']))
            self.reply(200)

        def do_GET(self):
            if self.path in objects:
                self.reply(200, objects[self.path])
            else:
                self.reply(404, b'<Error><Code>NoSuchKey</Code></Error>')

        def do_DELETE(self):
            objects.pop(self.path, None)
            self.reply(204)

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            config = sdk.config.load_default()
            config.region = 'ap-southeast-5'
            config.use_path_style = True
            config.endpoint = 'http://127.0.0.1:' + str(server.server_port)
            config.credentials_provider = sdk.credentials.StaticCredentialsProvider('fixture', 'test-only')
            yield OssStorage(sdk, sdk.Client(config), 'fixture', 'fixture/parquet'), objects
        finally:
            server.shutdown()
            thread.join()
