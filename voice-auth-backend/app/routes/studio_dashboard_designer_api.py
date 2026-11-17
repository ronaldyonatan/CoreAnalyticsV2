"""Session-authenticated Dashboard Designer routes; owner-only DEV scope."""
from flask import Blueprint, jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge
from app.routes.studio_connections_api import _principal, _mutating, _error
from app.services.studio_object_access import AccessError
from app.services.studio_charts import ChartError
from app.services.session_security import current_session
from app.services.studio_chart_query import ChartQueryError
from app.services.studio_dashboard_designer import DashboardError, list_dashboards, get_dashboard, save_dashboard, delete_dashboard

studio_dashboard_designer_bp = Blueprint('studio_dashboard_designer', __name__, url_prefix='/api/studio/designer/dashboards')


def _viewer_principal():
    session = current_session()
    if not session or not session.get('user_id'):
        raise PermissionError('AUTH_REQUIRED')
    return str(session['user_id'])


def dispatch(fn):
    from functools import wraps
    @wraps(fn)
    def wrapped(*args, **kwargs):
        try:
            actor = _viewer_principal() if request.method in ('GET', 'HEAD') else _principal()
            if request.method not in ('GET', 'HEAD'):
                _mutating()
                request.max_content_length = 8_000_000
            response = jsonify(success=True, data=fn(actor, *args, **kwargs))
            response.headers['Cache-Control'] = 'no-store'
            return response
        except PermissionError as exc:
            return _error(exc)
        except AccessError as exc:
            return jsonify(success=False, code=str(exc)), exc.status
        except DashboardError as exc:
            return jsonify(success=False, code=str(exc)), exc.http_status
        except ChartError as exc:
            return jsonify(success=False, code=str(exc)), exc.http_status
        except RequestEntityTooLarge:
            return jsonify(success=False, code='DASHBOARD_DOCUMENT_TOO_LARGE'), 413
        except Exception:
            return jsonify(success=False, code='DASHBOARD_SERVICE_UNAVAILABLE'), 503
    return wrapped


@studio_dashboard_designer_bp.get('')
@dispatch
def index(actor):
    return list_dashboards(actor)


@studio_dashboard_designer_bp.get('/<uuid:dashboard_id>')
@dispatch
def get(actor, dashboard_id):
    return get_dashboard(actor, str(dashboard_id))


@studio_dashboard_designer_bp.post('')
@dispatch
def create(actor):
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) not in ({'name', 'document'}, {'name', 'document', 'dashboard_id'}):
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    return save_dashboard(actor, body['name'], body['document'], body.get('dashboard_id'))


@studio_dashboard_designer_bp.put('/<uuid:dashboard_id>')
@dispatch
def update(actor, dashboard_id):
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'name', 'document', 'expected_version'}:
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    return save_dashboard(actor, body['name'], body['document'], str(dashboard_id), body['expected_version'])


@studio_dashboard_designer_bp.delete('/<uuid:dashboard_id>')
@dispatch
def remove(actor, dashboard_id):
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or set(body) != {'expected_version'}:
        raise DashboardError('DASHBOARD_INPUT_INVALID')
    return delete_dashboard(actor, str(dashboard_id), body['expected_version'])


def _dashboard_chart(actor, dashboard_id, chart_id):
    dashboard = get_dashboard(actor, str(dashboard_id))
    if str(chart_id).lower() not in {str(card['chart_id']).lower() for card in dashboard['document']['cards']}:
        raise DashboardError('DASHBOARD_CHART_NOT_FOUND', 404)
    from app.services.studio_charts import get_chart
    return get_chart(actor, str(chart_id))


def viewer_chart(fn):
    from functools import wraps
    @wraps(fn)
    def wrapped(dashboard_id, chart_id):
        try:
            actor = _viewer_principal()
            if request.method == 'POST': _mutating()
            chart = _dashboard_chart(actor, dashboard_id, chart_id)
            return fn(actor, chart_id, chart)
        except PermissionError as exc: return _error(exc)
        except AccessError as exc: return jsonify(success=False, code=str(exc)), exc.status
        except (DashboardError, ChartError, ChartQueryError) as exc:
            return jsonify(success=False, code=str(exc)), getattr(exc, 'http_status', 400)
        except Exception: return jsonify(success=False, code='DASHBOARD_SERVICE_UNAVAILABLE'), 503
    return wrapped


@studio_dashboard_designer_bp.get('/<uuid:dashboard_id>/charts/<uuid:chart_id>')
@viewer_chart
def viewer_get_chart(actor, chart_id, chart):
    from app.routes.studio_charts_api import get_saved
    return get_saved.__wrapped__(actor, chart_id)


@studio_dashboard_designer_bp.get('/<uuid:dashboard_id>/charts/<uuid:chart_id>/columns')
@viewer_chart
def viewer_chart_columns(actor, chart_id, chart):
    from app.routes.studio_charts_api import columns
    if request.args.get('kind', 'DIRECT') != chart['config']['dataset_kind']:
        raise DashboardError('DASHBOARD_CHART_NOT_FOUND', 404)
    return columns.__wrapped__(actor, chart['config']['dataset_id'])


@studio_dashboard_designer_bp.post('/<uuid:dashboard_id>/charts/<uuid:chart_id>/query')
@viewer_chart
def viewer_chart_query(actor, chart_id, chart):
    from app.routes.studio_charts_api import query
    body = request.get_json(silent=True)
    config = chart['config']
    if not isinstance(body, dict) or str(body.get('dataset_id', '')).lower() != str(config['dataset_id']).lower() or body.get('dataset_kind') != config['dataset_kind']:
        raise DashboardError('DASHBOARD_CHART_NOT_FOUND', 404)
    return query.__wrapped__(actor)
