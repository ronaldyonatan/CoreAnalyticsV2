"""Server-only full-source binding. Never persist source secrets inside pipeline definitions."""
import copy
import hashlib
import json
import re
import uuid
from app.connectors.sqlserver import validate_target
from app.connectors.registry import resolve
from app.connectors.postgresql_adapter import PostgreSQLTarget
from app.connectors.sqlserver_adapter import install as install_sqlserver_adapter

install_sqlserver_adapter()
from app.services.studio_graph_preview import validate_graph_request

NATIVE_BATCH_STEPS=frozenset(('filter','select','combine','replace','split','string','format','calculate','date','formula','query','constant','duplicate','alter','schema','json','limit','series','meta_select','order','mapper','deduplicate','expression_filter','group','window','pivot','unpivot','append','join','split_join','split_filter'))


def _reject_query_source(metadata, code):
    """Fail closed until query-source JDBC schema discovery is sandboxed.

    Spark opens a separate JDBC connection while resolving schema. A session
    initializer on a later data-reading connection is not enough to ensure
    query text cannot run as the original privileged connection login.
    """
    if (str(metadata.get('source_type') or '').upper() == 'QUERY'
            or str(metadata.get('source_kind') or '').upper() == 'QUERY'
            or str(metadata.get('source_schema') or '').casefold() == '__coreanalytics_query__'
            or any(metadata.get(key) is not None for key in ('source_query', 'query_sql', 'query_text'))):
        raise ValueError(code)


def validate_batch_graph(graph):
    validate_graph_request(graph)
    for node in graph['nodes']:
        for step in node['steps']:
            if not isinstance(step.get('type'),str) or step['type'] not in NATIVE_BATCH_STEPS:raise ValueError('BATCH_UNSUPPORTED_COMPONENT')


def bind_native_parquet_source(source, metadata):
    """Only the native lease binder may pass this server-authorized snapshot."""
    try:
        status = metadata.get('object_status')
        is_output = status == 'NATIVE_PIPELINE_OUTPUT'
        if (status not in ('NATIVE_STORED_DATASET', 'NATIVE_PIPELINE_OUTPUT')
                or metadata.get('access_mode') != ('PARQUET' if is_output else 'STORED')
                or metadata.get('source_kind') != 'PARQUET'
                or metadata.get('row_policy_enabled') is not False
                or metadata.get('restriction') != {'protected': False}
                or type(metadata.get('dataset_version')) is not int or metadata['dataset_version'] < 1):
            raise ValueError
        snapshot = metadata['snapshot']
        run = str(uuid.UUID(snapshot['run_id']))
        if run != snapshot['run_id'] or str(uuid.UUID(snapshot['output_version_id'])) != snapshot['output_version_id']:
            raise ValueError
        path = metadata['storage_path']
        if is_output:
            if (str(uuid.UUID(source['dataset_id'])) != snapshot['output_version_id']
                    or not isinstance(path, str) or not re.fullmatch(re.escape(run) + r'/output-[0-5]', path)
                    or not isinstance(snapshot['output_node_id'], str) or not 1 <= len(snapshot['output_node_id']) <= 80):
                raise ValueError
        elif path != run + '/output-0' or snapshot['output_node_id'] != 'output':
            raise ValueError
        count = snapshot['row_count']
        if type(count) is not int or not 0 <= count <= 10**18 - 1:
            raise ValueError
        schema = json.loads(snapshot['schema_json'])
        if not isinstance(schema, dict) or schema.get('type') != 'struct' or not isinstance(schema.get('fields'), list):
            raise ValueError
        return {'id': source['id'], 'kind': 'parquet', 'path': path,
                'expected_schema': schema, 'expected_row_count': count}
    except (KeyError, ValueError, TypeError, AttributeError):
        raise ValueError('BATCH_SOURCE_NOT_AVAILABLE') from None


def bind_run(owner,run_id,graph,definitions,target_resolver, *, row_access_resolver=None, leased_parquet=False, destination_binder=None):
    """Called at dispatch after current-session/current-user authorization; result is private stdin only."""
    validate_batch_graph(graph)
    if not isinstance(run_id,str) or str(uuid.UUID(run_id))!=run_id:raise ValueError('BATCH_INVALID_RUN_ID')
    # Authorize every dataset before resolving ANY source credentials/network destination.
    approved={};approved_files={};approved_parquet={}
    for source in graph['sources']:
        if source['kind']=='file':
            from app.services.studio_file_sources import bind as bind_file
            approved_files[source['id']]=bind_file(owner,source);continue
        if source['kind']!='dataset':continue
        identifier=str(uuid.UUID(source['dataset_id']))
        metadata=definitions.get(identifier)
        if not metadata:raise PermissionError('DATASET_NOT_FOUND')
        if leased_parquet and metadata.get('source_kind') == 'PARQUET':
            approved_parquet[source['id']] = bind_native_parquet_source(source, metadata)
            continue
        if metadata.get('access_mode')!='DIRECT':raise ValueError('BATCH_SOURCE_NOT_AVAILABLE')
        _reject_query_source(metadata, 'BATCH_QUERY_SOURCE_NOT_READY')
        # Until policies can be propagated to every derived output, never
        # materialize an unrestricted copy of a protected dataset.
        if row_access_resolver is not None:
            restriction=row_access_resolver(owner,identifier)
            if restriction.protected: raise ValueError('BATCH_ROW_ACCESS_LINEAGE_UNSUPPORTED')
        approved[identifier]=metadata
    sources=[]
    from app.services.studio_object_access import require_access
    for output in graph['outputs']:
        if 'destination' in output and destination_binder is None:require_access(owner,'CONNECTION',output['destination']['connection_id'],'execute')
    for source in graph['sources']:
        if source['kind']=='fixed':sources.append(copy.deepcopy(source));continue
        if source['kind']=='file':
            sources.append(approved_files[source['id']]);continue
        if source['id'] in approved_parquet:
            sources.append(approved_parquet[source['id']]);continue
        metadata=approved[str(uuid.UUID(source['dataset_id']))]
        target=target_resolver(owner,metadata['connection_id'])
        # Existing metadata has no connector type; treat it as SQL Server.
        # Future connector types must be explicitly stored and allowlisted.
        kind=str(metadata.get('connector_type') or metadata.get('connection_type') or ('postgresql' if isinstance(target, PostgreSQLTarget) else 'sqlserver')).strip().lower()
        spec=resolve(kind)
        if spec.validate_target is None:raise ValueError('CONNECTOR_UNSUPPORTED')
        sources.append(spec.bind_source(source,metadata,target,spec.validate_target))
    from app.services.studio_integrations import bind_destinations
    return {'run_id':run_id,'sources':sources,'nodes':copy.deepcopy(graph['nodes']),'outputs':destination_binder(graph['outputs']) if destination_binder else bind_destinations(owner,run_id,graph['outputs'])}


def bind_stored_ingest(owner, run_id, graph, definitions, target_resolver, *, leased=False):
    """Isolated STORED ingestion binding. Pipeline bind_run remains DIRECT-only."""
    validate_batch_graph(graph)
    if len(graph['sources']) != 1 or graph['sources'][0].get('kind') != 'dataset' or graph['nodes'] or len(graph['outputs']) != 1:
        raise ValueError('INGEST_BIND_FAILED')
    identifier = str(uuid.UUID(graph['sources'][0]['dataset_id']))
    metadata = definitions.get(identifier)
    if not metadata or metadata.get('access_mode') != 'STORED':
        raise ValueError('INGEST_BIND_FAILED')
    bounded = metadata.get('bounded_query') if leased and metadata.get('source_kind')=='QUERY' else None
    query_text = metadata.get('query_text') if leased and metadata.get('source_kind') == 'QUERY' else None
    if bounded is not None and query_text is not None:
        raise ValueError('INGEST_BIND_FAILED')
    if bounded is None and query_text is None:
        _reject_query_source(metadata, 'INGEST_QUERY_SOURCE_NOT_READY')
    elif metadata.get('row_policy_enabled') is not False or 'destination' in graph['outputs'][0]:
        raise ValueError('INGEST_BIND_FAILED')
    target = target_resolver(owner, metadata['connection_id'])
    kind = 'postgresql' if isinstance(target, PostgreSQLTarget) else 'sqlserver'
    spec = resolve(kind)
    if spec.validate_target is None:
        raise ValueError('INGEST_BIND_FAILED')
    if query_text is not None:
        # This path is reachable only from an authorized worker lease once a
        # future native metadata gateway supplies a version-pinned definition.
        # The JDBC worker has an independent, currently closed security gate.
        from app.connectors.sqlserver import SqlServerTarget
        from app.services.studio_source_query_sqlserver import validate_guarded_query
        from app.services.studio_source_query_validation import sqlserver_derived_table_query
        from app.services.studio_local_sqlserver_query import verify_local_base_tables
        if (not isinstance(target, SqlServerTarget) or not isinstance(query_text, str)
                or metadata.get('query_digest') != hashlib.sha256(query_text.encode('utf8')).hexdigest()):
            raise ValueError('INGEST_BIND_FAILED')
        validate_guarded_query(query_text, target.username)
        verify_local_base_tables(target, query_text)
        query = sqlserver_derived_table_query(query_text)
        bound = spec.bind_source(graph['sources'][0], {'source_schema': 'unused', 'source_name': 'unused'}, target, spec.validate_target)
        bound.pop('schema'); bound.pop('table')
        bound.update(kind='sqlserver_query', connection_id=metadata['connection_id'],
                     execution_login=target.username, identity_mode='connection', query=query)
        return {'run_id': run_id, 'sources': [bound], 'nodes': [], 'outputs': copy.deepcopy(graph['outputs'])}
    if bounded is not None:
        from app.services.studio_bounded_source_query import resolve_bounded_relation
        metadata = resolve_bounded_relation(target,bounded,kind)
    source = spec.bind_source(graph['sources'][0], metadata, target, spec.validate_target)
    if bounded is not None:
        source['row_limit'] = bounded['row_limit']
    return {'run_id': run_id, 'sources': [source], 'nodes': [], 'outputs': copy.deepcopy(graph['outputs'])}
