"""Menu layer for native Studio. Object, sharing, row and write checks still apply."""
from flask import request

# The original Connections grant keeps its route for existing clients.
CONNECTIONS = 'data_studio'
DATASETS = 'studio_datasets'
PIPELINES = 'studio_pipelines'
FORENSICS = 'studio_forensics'
CHARTS = 'studio_charts'
DESIGNER = 'studio_designer'
SCHEDULER = 'studio_scheduler'
DASHBOARDS = 'dashboards'
OBJECT_MENU = {
    'CONNECTION': CONNECTIONS, 'DATASET': DATASETS, 'PIPELINE': PIPELINES,
    'CHART': CHARTS, 'DASHBOARD': DESIGNER, 'SCHEDULE': SCHEDULER,
}
DATA_READERS = (DATASETS, PIPELINES, CHARTS, DESIGNER, SCHEDULER)
CHART_READERS = (CHARTS, DESIGNER, DASHBOARDS)


def allowed_menus(blueprint, endpoint, method, kind):
    # Catalog pickers and published dashboards need selected reads across modules.
    # Keep all editing, sharing and execution scoped to the owning module.
    read = method in ('GET', 'HEAD')
    if blueprint in ('c1_studio_native_preview', 'c1_studio_native_access') or endpoint == 'source_sharing':
        menu = OBJECT_MENU.get(kind)
        if blueprint == 'c1_studio_native_preview' and kind == 'DATASET':
            return DATA_READERS
        return (menu,) if menu else ()
    if blueprint == 'c1_studio_native_connections':
        if endpoint in ('test', 'save', 'set_active', 'change_connection_archive'):
            return (CONNECTIONS,)
        if endpoint in ('index', 'connector_catalog', 'browse_sources', 'preview_source'):
            return (CONNECTIONS, DATASETS, PIPELINES)
        if endpoint in ('direct_catalog', 'dataset_snapshots', 'list_direct_datasets', 'list_stored_datasets'):
            return DATA_READERS
        if endpoint in ('preview_stored_dataset', 'preview_direct_dataset', 'filter_direct_dataset'):
            return (DATASETS, PIPELINES, CHARTS, DESIGNER)
        if endpoint in ('stored_jobs', 'dataset_settings'):
            return (DATASETS, SCHEDULER)
        if endpoint in ('save_direct_dataset', 'save_stored_dataset', 'save_sql_query_dataset',
                        'stored_sql_query', 'preview_sql_query', 'query_columns', 'query_column_search',
                        'update_dataset_settings', 'dataset_pdp_draft', 'dataset_pdp_state',
                        'dataset_pdp_directory', 'refresh_stored_dataset'):
            return (DATASETS,)
    if blueprint == 'dataset_refresh' and endpoint == 'lineage':
        return (DATASETS, PIPELINES, CONNECTIONS) if read else (DATASETS,)
    if blueprint == 'dataset_refresh' and endpoint in ('dataset_health','dataset_duplicates','dataset_analyze','saved_analysis'):
        return (DATASETS,)
    if blueprint == 'dataset_refresh':
        return (DATASETS, SCHEDULER)
    if blueprint == 'historical_validation':
        return (FORENSICS,)
    if blueprint == 'c1_pipeline_drafts':
        if read and endpoint == 'jobs':
            return (PIPELINES, SCHEDULER, DATASETS)
        return (PIPELINES, SCHEDULER) if read and endpoint in ('index', 'imported_pipeline') else (PIPELINES,)
    if blueprint == 'c1_native_outputs':
        if endpoint == 'index':
            return DATA_READERS
        return (PIPELINES, DATASETS) if endpoint in ('preview', 'change_archive') else ()
    if blueprint == 'c1_native_schedule':
        return (SCHEDULER,)
    if blueprint == 'c1_native_charts':
        if read and endpoint == 'get':
            return CHART_READERS
        return (CHARTS, DESIGNER) if read else (CHARTS,)
    if blueprint == 'c1_native_chart_query':
        return CHART_READERS
    if blueprint == 'c1_native_dashboards':
        return (DASHBOARDS, DESIGNER) if endpoint in ('folder', 'view') else (DESIGNER,)
    return ()


def studio_request_allowed(menus):
    routes = {str(m.get('route_key') or '').lower() for m in menus if isinstance(m, dict)}
    required = allowed_menus(request.blueprint, (request.endpoint or '').split('.')[-1],
                             request.method, (request.view_args or {}).get('kind'))
    return bool(routes.intersection(required))
