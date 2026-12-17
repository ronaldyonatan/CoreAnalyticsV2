"""Loopback-only object endpoint for the production Alibaba OSS client in Docker."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import shutil
import tempfile
import threading

import alibabacloud_oss_v2 as sdk
from oss_parquet_storage import OssStorage


@contextmanager
def loopback_storage(*, delete_log=None, disk=None):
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
            size = int(self.headers['Content-Length'])
            if disk is None:
                objects[self.path] = self.rfile.read(size)
            else:
                with tempfile.NamedTemporaryFile(dir=disk,delete=False) as output:
                    while size:
                        block = self.rfile.read(min(size, 1024*1024))
                        if not block:
                            raise EOFError()
                        output.write(block)
                        size -= len(block)
                    objects[self.path] = output.name
            self.reply(200)

        def do_GET(self):
            if disk is not None and self.path in objects:
                with open(objects[self.path], 'rb') as source:
                    self.send_response(200)
                    self.send_header('Content-Length', str(source.seek(0,2)))
                    self.send_header('x-oss-request-id', 'fixture')
                    self.end_headers()
                    source.seek(0)
                    shutil.copyfileobj(source, self.wfile, 1024*1024)
            elif self.path in objects:
                self.reply(200, objects[self.path])
            else:
                self.reply(404, b'<Error><Code>NoSuchKey</Code></Error>')

        def do_DELETE(self):
            if delete_log is not None:
                delete_log.append(self.path)
                if not self.path.startswith(('/fixture/fixture/parquet/_candidates/',
                                             '/fixture/fixture/parquet/_preflight/134/')):
                    self.reply(403, b'<Error><Code>AccessDenied</Code></Error>')
                    return
            removed = objects.pop(self.path, None)
            if removed and disk is not None:
                from pathlib import Path
                Path(removed).unlink()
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
