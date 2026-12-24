"""Opt-in API for historical validation review.

Preparation runs baseline validation before activating the policy.
"""
from flask import Blueprint, request
from app.routes.c1_studio_native_connections_api import _principal
from app.routes.c1_studio_native_preview_api import _respond
from app.routes.studio_connections_api import _mutating
from app.services import studio_historical_validation as validation

historical_validation_bp=Blueprint('historical_validation',__name__,url_prefix='/api/studio/historical-validation')


@historical_validation_bp.before_request
def enabled():
    if not validation.enabled():
        return _respond({'success':False,'code':'VALIDATION_NOT_ENABLED'},503)


@historical_validation_bp.errorhandler(PermissionError)
def denied(exc):
    return _respond({'success':False,'code':'VALIDATION_ACCESS_DENIED'},403)


@historical_validation_bp.errorhandler(ValueError)
def invalid(exc):
    return _respond({'success':False,'code':'VALIDATION_INPUT_INVALID'},400)


@historical_validation_bp.errorhandler(Exception)
def unavailable(exc):
    return _respond({'success':False,'code':'VALIDATION_SERVICE_UNAVAILABLE'},503)


def checked(result):
    if result.get('success') is True: return _respond(result)
    code=result.get('code')
    if code == 'VALIDATION_INPUT_INVALID':
        return _respond({'success':False,'code':code},400)
    if code in ('VALIDATION_DECISION_CONFLICT','VALIDATION_SETUP_IN_PROGRESS','VALIDATION_ALREADY_ENABLED','VALIDATION_WORKER_UNAVAILABLE','VALIDATION_REVIEWER_NO_ACCESS','VALIDATION_COLUMN_INVALID','VALIDATION_ROW_POLICY_UNSUPPORTED','VALIDATION_BASELINE_UNAVAILABLE'):
        return _respond({'success':False,'code':code},409)
    return _respond({'success':False,'code':'VALIDATION_ACCESS_DENIED'},403)


@historical_validation_bp.get('/<uuid:dataset_id>')
def view(dataset_id):
    if request.args: raise ValueError('VALIDATION_INPUT_INVALID')
    return checked(validation.control(_principal(),str(dataset_id),'VIEW'))


@historical_validation_bp.route('/<uuid:dataset_id>/windows', methods=['GET', 'POST'])
def windows(dataset_id):
    if not validation.windows_enabled():
        return _respond({'success': False, 'code': 'VALIDATION_NOT_ENABLED'}, 404)
    actor = _principal()
    if request.args:
        raise ValueError('VALIDATION_INPUT_INVALID')
    action = 'view'
    if request.method == 'POST':
        _mutating()
        request.max_content_length = 256
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) != {'action'} or body['action'] not in ('enable','pause','weekly'):
            raise ValueError('VALIDATION_INPUT_INVALID')
        action = body['action']
    result = validation.window_control(actor, str(dataset_id), action)
    if result.get('code') in ('WINDOW_BUSY','WINDOW_UNSUPPORTED'):
        return _respond(result, 409)
    return checked(result)


@historical_validation_bp.get('/<uuid:dataset_id>/audit/<uuid:audit_id>')
def audit(dataset_id,audit_id):
    if set(request.args)-{'offset','limit','kind'} or any(len(request.args.getlist(k))!=1 for k in request.args):
        raise ValueError('VALIDATION_INPUT_INVALID')
    def number(name,default):
        value=request.args.get(name,str(default))
        if not value.isascii() or not value.isdecimal() or len(value)>8: raise ValueError('VALIDATION_INPUT_INVALID')
        return int(value)
    data=validation.audit_page(_principal(),str(dataset_id),str(audit_id),offset=number('offset',0),limit=number('limit',50),kind=request.args.get('kind'))
    return _respond({'success':True,'data':data})


@historical_validation_bp.get('/<uuid:dataset_id>/history')
def history(dataset_id):
    if set(request.args)-{'before','size','start','end'} or any(len(request.args.getlist(k))!=1 for k in request.args):
        raise ValueError('VALIDATION_INPUT_INVALID')
    value=request.args.get('before','0')
    if not value.isascii() or not value.isdecimal() or len(value)>19:
        raise ValueError('VALIDATION_INPUT_INVALID')
    size=request.args.get('size')
    if size is not None and size not in ('10','25','50'):
        raise ValueError('VALIDATION_INPUT_INVALID')
    return checked(validation.history_page(_principal(),str(dataset_id),before=int(value),
        size=int(size) if size else None, start=request.args.get('start',''), end=request.args.get('end','')))


@historical_validation_bp.post('/<uuid:dataset_id>/decision')
def decide(dataset_id):
    actor=_principal();_mutating()
    request.max_content_length=2048
    body=request.get_json(silent=True)
    if not isinstance(body,dict) or set(body)!={'candidate_output_id','generation','approve'} or type(body['generation']) is not int or type(body['approve']) is not bool:
        raise ValueError('VALIDATION_INPUT_INVALID')
    return checked(validation.control(actor,str(dataset_id),'DECIDE',fields=body))


@historical_validation_bp.post('/<uuid:dataset_id>/prepare')
def prepare(dataset_id):
    actor=_principal();_mutating()
    request.max_content_length=4096
    body=request.get_json(silent=True)
    if (not isinstance(body,dict) or set(body)!={'keys','date_column','grace_days','reviewer_user_id'}
        or not isinstance(body['keys'],list) or not all(isinstance(k,str) for k in body['keys'])
        or not isinstance(body['date_column'],str) or type(body['grace_days']) is not int or not isinstance(body['reviewer_user_id'],str)):
        raise ValueError('VALIDATION_INPUT_INVALID')
    if body['reviewer_user_id']=='SELF':
        body['reviewer_user_id']=actor
    return checked(validation.control(actor,str(dataset_id),'PREPARE',fields=body))


@historical_validation_bp.get('/overview')
def overview():
    if request.args:
        raise ValueError('VALIDATION_INPUT_INVALID')
    return checked(validation.overview(_principal()))


@historical_validation_bp.route('/<uuid:dataset_id>/audit/<uuid:audit_id>/review', methods=['GET', 'POST'])
def review_rows(dataset_id, audit_id):
    actor = _principal()
    if request.method == 'GET':
        if set(request.args) != {'offset'} or len(request.args.getlist('offset')) != 1:
            raise ValueError('VALIDATION_INPUT_INVALID')
        value = request.args['offset']
        if not value.isascii() or not value.isdecimal() or len(value) > 8:
            raise ValueError('VALIDATION_INPUT_INVALID')
        return checked(validation.row_review(actor, str(dataset_id), str(audit_id), 'LIST', int(value)))
    _mutating()
    request.max_content_length = 1024
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'row_index', 'reviewed'} or type(body['row_index']) is not int or type(body['reviewed']) is not bool:
        raise ValueError('VALIDATION_INPUT_INVALID')
    page = validation.audit_page(actor, str(dataset_id), str(audit_id), offset=body['row_index'], limit=1)
    if not page['items']:
        raise ValueError('VALIDATION_INPUT_INVALID')
    return checked(validation.row_review(actor, str(dataset_id), str(audit_id),
                                         'MARK' if body['reviewed'] else 'UNMARK', body['row_index']))
