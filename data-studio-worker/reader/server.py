"""Private Parquet reader. Output preview and full-dataset chart aggregation."""
import hashlib
import hmac
import json
import os
import re
import tempfile
from contextlib import contextmanager
from pathlib import Path
from flask import Flask, jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge
from parquet_reader import OutputError, read_page, output_index, build_output_index, safe_file, validate_request
from chart_aggregate_duckdb import aggregate_parquet
from oss_parquet_storage import configured_storage


@contextmanager
def artifact_root(root, storage, run_id, node_id):
    if storage is None:
        yield root
        return
    manifest = storage.manifest(run_id)
    matches = [] if manifest is None else [item for item in manifest['outputs'] if item.get('id') == node_id]
    if len(matches) != 1:
        raise OutputError('PARQUET_OUTPUT_NOT_FOUND', 404)
    output = matches[0]
    with tempfile.TemporaryDirectory(prefix='studio-oss-reader-') as work:
        run = Path(work) / run_id
        storage.download_output(manifest, output, run / output['path'])
        (run / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
        yield work


def create_app(root, token, storage=None):
    if not re.fullmatch(r'[A-Za-z0-9]{32,256}', token):
        raise RuntimeError('Reader secret must contain 32–256 alphanumeric characters.')
    app = Flask(__name__)
    app.config['MAX_CONTENT_LENGTH'] = 16384

    @app.after_request
    def no_cache(response):
        response.headers['Cache-Control'] = 'no-store'
        return response

    def authenticated():
        supplied = request.headers.get('X-Studio-Reader-Token', '')
        return hmac.compare_digest(supplied.encode('utf-8'), token.encode('ascii'))

    @app.post('/internal/output-page')
    def page():
        if not authenticated():
            return jsonify(success=False, code='PARQUET_READER_AUTH_REQUIRED'), 403
        try:
            payload = request.get_json(silent=True)
            if storage is None:
                result = read_page(root, payload)
            else:
                run_id, node_id, _ = validate_request(payload)
                with artifact_root(root, storage, run_id, node_id) as materialized:
                    result = read_page(materialized, payload, index=build_output_index)
            return jsonify(success=True, data=result)
        except OutputError as exc:
            return jsonify(success=False, code=str(exc)), exc.http_status
        except RequestEntityTooLarge:
            return jsonify(success=False, code='PARQUET_REQUEST_TOO_LARGE'), 413
        except Exception:
            app.logger.exception('Parquet preview failed')
            return jsonify(success=False, code='PARQUET_READ_FAILED'), 503

    @app.post('/internal/output-aggregate')
    def aggregate():
        if not authenticated():
            return jsonify(success=False, code='PARQUET_READER_AUTH_REQUIRED'), 403
        try:
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict) or not {'run_id','node_id','spec'}.issubset(payload) or set(payload)-{'run_id','node_id','spec','row_access','expected_output'}:
                raise OutputError('PARQUET_REQUEST_INVALID',400)
            run_id, node_id = payload['run_id'], payload['node_id']
            # Validate IDs through the existing immutable-output validation contract.
            validate_request({'run_id':run_id,'node_id':node_id,'page':1})
            spec=payload['spec']
            if not isinstance(spec,dict):
                raise OutputError('CHART_QUERY_INVALID',400)
            if 'row_access' in payload and not isinstance(payload['row_access'], dict):
                raise OutputError('CHART_ROW_ACCESS_INVALID',400)
            index = build_output_index if storage else output_index
            if 'expected_output' in payload:
                expected = payload['expected_output']
                if (not isinstance(expected,dict) or set(expected)!={'schema_digest','row_count'}
                        or not isinstance(expected['schema_digest'],str)
                        or not re.fullmatch(r'[0-9a-f]{64}',expected['schema_digest'])
                        or type(expected['row_count']) is not int or expected['row_count']<0):
                    raise OutputError('PARQUET_REQUEST_INVALID',400)
                index = build_output_index
            with artifact_root(root, storage, run_id, node_id) as materialized:
                schema, _, row_count = index(str(Path(materialized).resolve()),run_id,node_id)
                if 'expected_output' in payload:
                    canonical = json.dumps(schema,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
                    if row_count!=expected['row_count'] or hashlib.sha256(canonical).hexdigest()!=expected['schema_digest']:
                        raise OutputError('PARQUET_VERSION_MISMATCH')
                # output_index verified manifest, row count, _SUCCESS, and part files.
                artifact_dir=Path(materialized).resolve()/run_id
                manifest=artifact_dir/'manifest.json'
                outputs=json.loads(manifest.read_text(encoding='utf-8'))['outputs']
                matches=[(i,o) for i,o in enumerate(outputs) if o.get('id')==node_id]
                if len(matches)!=1:
                    raise OutputError('PARQUET_OUTPUT_NOT_FOUND',404)
                directory=safe_file(Path(materialized).resolve(),artifact_dir/('output-'+str(matches[0][0])))
                result=aggregate_parquet(directory,spec,payload.get('row_access')) if 'row_access' in payload else aggregate_parquet(directory,spec)
                if 'expected_output' in payload:
                    result['output_identity_verified'] = True
                return jsonify(success=True,data=result)
        except OutputError as exc:
            return jsonify(success=False,code=str(exc)),exc.http_status
        except (ValueError,KeyError,TypeError) as exc:
            code=str(exc)
            return jsonify(success=False,code=code if code.startswith('CHART_') else 'CHART_QUERY_INVALID'),400
        except RequestEntityTooLarge:
            return jsonify(success=False,code='PARQUET_REQUEST_TOO_LARGE'),413
        except Exception:
            app.logger.exception('Parquet aggregate failed')
            return jsonify(success=False,code='PARQUET_AGGREGATE_FAILED'),503
    return app


if __name__ == '__main__':
    secret_path=Path(os.getenv('STUDIO_PARQUET_READER_TOKEN_FILE','/run/secrets/parquet_reader_secret'))
    if secret_path.stat().st_size > 257:
        raise SystemExit('Reader secret is invalid.')
    token=secret_path.read_text().strip()
    if hasattr(os,'geteuid') and os.geteuid()==0:
        uid=int(os.getenv('STUDIO_READER_UID','185'))
        gid=int(os.getenv('STUDIO_READER_GID','185'))
        if not (1 <= uid <= 65534 and 1 <= gid <= 65534):
            raise SystemExit('Reader requires an unprivileged UID and GID.')
        os.setgroups([]);os.setgid(gid);os.setuid(uid)
    app=create_app(os.environ['STUDIO_BATCH_STORAGE_ROOT'],token,configured_storage())
    from gunicorn.app.base import BaseApplication
    class Server(BaseApplication):
        def load_config(self):
            for key,value in {'bind':'0.0.0.0:8090','workers':2,'threads':1,'timeout':60,'max_requests':200,'max_requests_jitter':20,'accesslog':None,'errorlog':'-'}.items():
                self.cfg.set(key,value)
        def load(self):return app
    Server().run()
