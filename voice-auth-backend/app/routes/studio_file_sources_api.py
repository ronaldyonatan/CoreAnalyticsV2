"""Authenticated bounded file-source upload/preview; no arbitrary storage paths."""
import json
import os
from flask import Blueprint, request, jsonify
from werkzeug.exceptions import RequestEntityTooLarge
from app.routes.studio_connections_api import _principal, _mutating, _error
from app.services import studio_file_sources as store
from app.integration_runtime.files import FileSourceError, inspect

studio_file_sources_bp=Blueprint('studio_file_sources',__name__,url_prefix='/api/studio/file-sources')

@studio_file_sources_bp.before_request
def bound_upload():
    request.max_content_length=int(os.getenv('STUDIO_FILE_UPLOAD_MAX_BYTES',str(20*1024*1024)))+65536

@studio_file_sources_bp.post('')
@studio_file_sources_bp.post('/<uuid:source_id>/replace')
def upload(source_id=None):
    try:
        actor=_principal();_mutating()
        if set(request.files)!={'file'} or set(request.form)-{'options','reusable'}: raise FileSourceError('FILE_UPLOAD_INVALID')
        config=json.loads(request.form.get('options','{}'))
        reusable=request.form.get('reusable','false')
        if reusable not in ('true','false'): raise FileSourceError('FILE_OPTIONS_INVALID')
        data=store.upload(actor,request.files['file'],config,reusable=='true',str(source_id) if source_id else None)
        response=jsonify(success=True,data=data);response.headers['Cache-Control']='no-store';return response,201
    except PermissionError as exc: return _error(exc)
    except RequestEntityTooLarge: return jsonify(success=False,code='FILE_UPLOAD_TOO_LARGE'),413
    except (ValueError,FileSourceError) as exc:
        code=str(exc) if str(exc).startswith('FILE_') else 'FILE_OPTIONS_INVALID'
        return jsonify(success=False,code=code),413 if code=='FILE_UPLOAD_TOO_LARGE' else 400
    except Exception: return jsonify(success=False,code='FILE_SOURCE_UNAVAILABLE'),503

@studio_file_sources_bp.get('/<uuid:source_id>')
def detail(source_id):
    try:
        meta=store.get(_principal(),str(source_id));path=store.directory(meta['owner'],meta['source_id'])/meta['generation']
        data={**store.public(meta),'preview':inspect(path,meta['kind'],meta['options'])}
        response=jsonify(success=True,data=data);response.headers['Cache-Control']='no-store';return response
    except PermissionError as exc:return _error(exc)
    except FileSourceError as exc:return jsonify(success=False,code=str(exc)),404
    except Exception:return jsonify(success=False,code='FILE_SOURCE_UNAVAILABLE'),503
