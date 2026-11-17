"""Typesense schema operations through an existing permission-checked connection."""
from flask import Blueprint, jsonify, request
from app.routes.studio_connections_api import _principal,_mutating,_error
from app.routes.studio_datasets_api import _target
from app.connectors.typesense_adapter import TypesenseTarget,client
from app.services.studio_object_access import require_access,AccessError

studio_destinations_bp=Blueprint('studio_destinations',__name__,url_prefix='/api/studio/destinations')

@studio_destinations_bp.route('/<uuid:connection_id>/collections',methods=['GET','POST'])
@studio_destinations_bp.get('/<uuid:connection_id>/collections/<collection>')
def collections(connection_id,collection=None):
    try:
        actor=_principal();require_access(actor,'CONNECTION',str(connection_id),'edit' if request.method=='POST' else 'read')
        if request.method=='POST':_mutating()
        target=_target(actor,str(connection_id))
        if not isinstance(target,TypesenseTarget):raise ValueError('TYPESENSE_CONNECTION_REQUIRED')
        adapter=client(target)
        data=adapter.create_collection(request.get_json()) if request.method=='POST' else adapter.schema(collection) if collection else adapter.collections()
        # Return schema only, never arbitrary remote response fields or secrets.
        def safe(item):return {k:item[k] for k in ('name','fields','default_sorting_field','num_documents') if k in item}
        result=[safe(item) for item in data] if isinstance(data,list) else safe(data)
        response=jsonify(success=True,data=result);response.headers['Cache-Control']='no-store';return response
    except PermissionError as exc:return _error(exc)
    except AccessError as exc:return jsonify(success=False,code=str(exc)),exc.status
    except ValueError as exc:return jsonify(success=False,code=str(exc) if str(exc).startswith('TYPESENSE_') else 'TYPESENSE_REQUEST_FAILED'),400
    except Exception:return jsonify(success=False,code='TYPESENSE_UNAVAILABLE'),503
