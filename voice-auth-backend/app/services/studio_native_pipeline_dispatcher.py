"""Native dispatcher wiring for validated Fixed Input and Direct dataset jobs."""
import ipaddress
import copy
import os
import uuid

from app.services.studio_batch_bindings import bind_run, bind_stored_ingest, bind_native_parquet_source, validate_batch_graph
from app.services.studio_dispatcher import Dispatcher
from app.services.studio_pipeline_pg_worker import PipelinePgWorker
from app.services.studio_row_access_policy import parse_resolved_policy, text_column_predicate


def bind_fixed_inputs(owner, run_id, graph):
    validate_batch_graph(graph)
    if any(source["kind"] != "fixed" for source in graph["sources"]):
        raise ValueError("BATCH_SOURCE_NOT_AVAILABLE")
    if any("destination" in output for output in graph["outputs"]):
        raise ValueError("BATCH_UNSUPPORTED_COMPONENT")
    return {"run_id": run_id, "sources": copy.deepcopy(graph["sources"]),
            "nodes": copy.deepcopy(graph["nodes"]), "outputs": copy.deepcopy(graph["outputs"])}


def bind_native_direct_inputs(owner, run_id, graph, resolve_authorized_dataset, resolve_target, *, leased_parquet=False, destination_binder=None):
    """Prepare Direct inputs from metadata pinned to the job's active lease."""
    validate_batch_graph(graph)
    if any(source['kind'] == 'file' for source in graph['sources']):
        if not os.getenv('STUDIO_FILE_SOURCE_ROOT') or os.getenv('CA_SHARED_SLOT'):
            raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
    if any(source['kind'] not in ('fixed', 'dataset', 'file') for source in graph['sources']):
        raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
    if any('destination' in output for output in graph['outputs']) and destination_binder is None:
        raise ValueError('BATCH_UNSUPPORTED_COMPONENT')
    definitions = {}
    restrictions = {}
    for source in graph['sources']:
        if source['kind'] != 'dataset':
            continue
        dataset_id = str(uuid.UUID(source['dataset_id']))
        if dataset_id in definitions:
            continue
        metadata = resolve_authorized_dataset(owner, dataset_id)
        if isinstance(metadata, dict) and leased_parquet and metadata.get('source_kind') == 'PARQUET':
            bind_native_parquet_source(source, metadata)  # validate before any credential lookup
            definitions[dataset_id] = copy.deepcopy(metadata)
            continue
        if not isinstance(metadata, dict) or metadata.get('object_status') != 'NATIVE_DIRECT_DATASET':
            raise PermissionError('DATASET_NOT_FOUND')
        if (metadata.get('access_mode') != 'DIRECT' or metadata.get('source_kind') != 'RELATION'
                or metadata.get('connector_type') not in ('sqlserver', 'postgresql')
                or metadata.get('connection_active') is not True
                or type(metadata.get('row_policy_enabled')) is not bool):
            raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
        try:
            uuid.UUID(str(metadata['connection_id']))
            for key in ('source_schema', 'source_name'):
                value = metadata[key]
                if not isinstance(value, str) or not value.strip() or '\x00' in value:
                    raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ValueError('BATCH_SOURCE_NOT_AVAILABLE') from None
        definitions[dataset_id] = copy.deepcopy(metadata)
        if metadata['row_policy_enabled']:
            restriction = parse_resolved_policy(metadata.get('restriction'))
            if not restriction.protected:
                raise ValueError('BATCH_ROW_ACCESS_INVALID')
            restrictions[dataset_id] = restriction
    if restrictions and any('destination' in output for output in graph['outputs']):
        raise ValueError('BATCH_ROW_ACCESS_INVALID')
    options = {'leased_parquet': True} if leased_parquet else {}
    if destination_binder is not None: options['destination_binder']=destination_binder
    if not restrictions:
        return bind_run(owner, run_id, graph, definitions, resolve_target, **options)

    from app.routes.c1_studio_native_connections_api import sql_dataset_columns
    targets = {}

    def target_for_job(actor, connection_id):
        if connection_id not in targets:
            targets[connection_id] = resolve_target(actor, connection_id)
        return targets[connection_id]

    request = bind_run(owner, run_id, graph, definitions, target_for_job, **options)
    for spec, binding in zip(graph['sources'], request['sources'], strict=True):
        if spec['kind'] != 'dataset':
            continue
        dataset_id = str(uuid.UUID(spec['dataset_id']))
        if dataset_id not in restrictions:
            continue
        metadata = definitions[dataset_id]
        restriction = restrictions[dataset_id]
        kind = metadata['connector_type']
        target = targets[metadata['connection_id']]
        source = {'schema':metadata['source_schema'],'name':metadata['source_name'],'type':metadata['source_type']}
        _, columns, _ = sql_dataset_columns(kind, target, source)
        text_column_predicate(restriction, columns, kind)
        binding['row_access'] = {'column':restriction.column,'values':list(restriction.allowed_values)}
    return request


def bind_leased_direct_inputs(store, worker_id, owner, run_id, graph):
    """Resolve lease-bound Direct inputs and pass credentials only to the worker."""
    from app.connectors.registry import resolve
    from app.routes.c1_studio_native_connections_api import _runtime_body

    authorized = {}

    def dataset_lookup(actor, dataset_id):
        metadata = store.direct_source(worker_id, run_id, dataset_id)
        if metadata.get('source_kind') == 'PARQUET':
            return metadata  # the lease returned no connection target
        connection = str(uuid.UUID(str(metadata['connection_id'])))
        prior = authorized.get(connection)
        # Every dataset must have its own lease-bound authorization, even when
        # several datasets use the same connection.
        authorized.setdefault(connection, []).append((dataset_id, metadata))
        if prior and any(record['connection_version'] != metadata['connection_version'] for _, record in prior):
            raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
        return metadata

    def target_lookup(actor, connection_id):
        connection = str(uuid.UUID(str(connection_id)))
        records = authorized.get(connection)
        if not records:
            raise PermissionError('DATASET_NOT_FOUND')
        dataset_id, metadata = records[0]
        envelope = store.direct_source_target(worker_id, run_id, dataset_id,
            metadata['dataset_version'], metadata['connection_version'])
        if envelope.get('target', {}).get('connector_type') != metadata['connector_type']:
            raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
        target = _runtime_body(envelope, connection)
        return resolve(metadata['connector_type']).make_target(target)

    if (len(graph['sources']) == 1 and not graph['nodes'] and len(graph['outputs']) == 1
            and graph['sources'][0]['kind'] == 'dataset' and 'destination' not in graph['outputs'][0]):
        dataset_id = str(uuid.UUID(graph['sources'][0]['dataset_id']))
        metadata = dataset_lookup(owner, dataset_id)
        # PostgreSQL selects the context from job.object_type, not graph shape:
        # dataset refresh returns RELATION/QUERY; pipeline transform returns PARQUET.
        if metadata.get('object_status') == 'NATIVE_STORED_DATASET' and metadata.get('source_kind') != 'PARQUET':
            if metadata.get('row_policy_enabled') is not False:
                raise ValueError('INGEST_BIND_FAILED')
            return bind_stored_ingest(owner, run_id, graph, {dataset_id: metadata}, target_lookup, leased=True)
        return bind_native_direct_inputs(owner, run_id, graph, lambda *_: metadata, target_lookup, leased_parquet=True)
    from app.services.studio_destination_registry import bind_native_destinations
    return bind_native_direct_inputs(owner, run_id, graph, dataset_lookup, target_lookup, leased_parquet=True,
        destination_binder=lambda outputs: bind_native_destinations(outputs, lambda cid: store.destination_target(worker_id,run_id,cid)))


def pin_private_driver_sources(environment, request, allowed_ips):
    """Bring the native binder's explicit private address policy into Spark."""
    from app.services.studio_native_query_policy import pin_leased_query
    pin_leased_query(environment, request['sources'])
    if 'STUDIO_SQL_ALLOW_PRIVATE' in environment:
        return  # An explicit driver policy takes precedence.
    addresses = {
        ipaddress.ip_address(source['address'])
        for source in request['sources']
        if source['kind'] in ('sqlserver', 'sqlserver_query', 'postgresql')
    }
    private = {str(address) for address in addresses if address.is_private}
    if private and private.issubset(allowed_ips):
        environment['STUDIO_SQL_ALLOW_PRIVATE'] = 'true'
        if not environment.get('STUDIO_SQL_ALLOWED_NETWORKS', '').strip():
            environment['STUDIO_SQL_ALLOWED_NETWORKS'] = ','.join(sorted(
                f'{address}/{address.max_prefixlen}' for address in addresses
            ))


def native_dispatcher(connect, root, *, direct_sources=False, allowed_ips=(), trusted_cert_ips=(), **kwargs):
    store = PipelinePgWorker(connect, stored_ingest=direct_sources)
    dispatcher = Dispatcher(store=store, root=root, authorize_owner=lambda actor: None,
                            authorize_pipeline=store.authorize_pipeline, binder=bind_fixed_inputs, **kwargs)
    if direct_sources:
        def bind_direct(actor, run_id, graph):
            from app.connectors.sqlserver import trial_sql_private_ips
            with trial_sql_private_ips(allowed_ips, trust_certificate_ips=trusted_cert_ips):
                return bind_leased_direct_inputs(store, dispatcher.worker_id, actor, run_id, graph)
        dispatcher.bind = bind_direct
        dispatcher.prepare_driver_environment = lambda environment, request: pin_private_driver_sources(
            environment, request, allowed_ips
        )
        storage = os.getenv('STUDIO_PARQUET_STORAGE')
        features = (os.getenv('STUDIO_DATASET_REFRESH'), os.getenv('STUDIO_FORENSIC_WINDOWS'))
        if storage == 'oss' and 'oss' in features and features != ('oss', 'oss'):
            raise ValueError('WINDOW_CONFIGURATION_INVALID')
        if (storage == 'local' and 'YES_LOCAL_ONLY' in features) or (storage == 'oss' and 'oss' in features):
            from app.services.studio_forensic_window_worker import WindowIngest
            dispatcher.window_ingest = WindowIngest(dispatcher)
    return dispatcher
