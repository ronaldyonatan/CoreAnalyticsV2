"""Local preview of a verified imported chart with live BEAM access checks."""
import hashlib
import hmac
import json
import time
import uuid

from app.routes.c1_studio_native_preview_api import _key
from app.services.identity_pg_connection import identity_connect
from app.services.studio_chart_parquet import execute_parquet_chart
from app.services.studio_chart_query import ChartQueryError, parse_chart_spec
from app.services.studio_charts import ChartError, get_chart
from app.services.studio_object_access import AccessError, require_access
from app.services.studio_pipelines import PipelineError, pipeline_store


def _digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()


def read_checkpoint(actor, chart_id=None):
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f"studio-imported-chart-parquet-v1|{actor}|{chart_id or '*'}|{epoch}|{nonce}"
    signature = hmac.new(_key(),message.encode(),hashlib.sha256).hexdigest()
    with identity_connect(application_name='c1_imported_chart_parquet') as conn:
        result = conn.execute(
            'SELECT ca_studio.c1_imported_chart_parquet(%s::uuid,%s::uuid,%s::bigint,%s::uuid,%s)',
            (actor,chart_id,epoch,nonce,signature),
        ).fetchone()[0]
    if result.get('success') is not True:
        raise ChartQueryError('CHART_IMPORTED_ACCESS_DENIED',403)
    return result['data']


class ImportedChartStore:
    def __init__(self, chart):
        self.chart = chart

    def output(self, actor, output_id):
        chart_id = self.chart['chart_id']
        artifact = self.chart['artifact']
        if output_id != artifact['output_version_id'] or read_checkpoint(actor,chart_id) != [self.chart]:
            raise ChartQueryError('CHART_IMPORTED_CHECKPOINT_CHANGED',409)
        try:
            # BEAM owns the live grants and PDP until cutover. Metadata
            # authorization is repeated after reading the local artifact.
            live = get_chart(actor,chart_id)
            if (live['version']!=self.chart['version'] or live['name']!=self.chart['name']
                    or _digest(live['config'])!=self.chart['document_digest']):
                raise ChartQueryError('CHART_IMPORTED_CHECKPOINT_CHANGED',409)
            source = pipeline_store.output(actor,output_id,require_row_policy=True)
            for dataset_id in artifact['source_datasets']:
                require_access(actor,'DATASET',dataset_id,'read')
        except (AccessError, ChartError, PipelineError) as exc:
            status = exc.status if isinstance(exc,AccessError) else exc.http_status
            if status in (403,404):
                raise ChartQueryError('CHART_IMPORTED_ACCESS_DENIED',403) from None
            raise ChartQueryError('CHART_IMPORTED_AUTHORIZATION_UNAVAILABLE',503) from None
        try:
            matches = (
                source['output_version_id']==output_id and source['run_id']==artifact['run_id']
                and source['pipeline_id']==artifact['pipeline_id'] and source['version']==artifact['version']
                and source['output_node_id']==artifact['node_id'] and source['row_count']==artifact['row_count']
                and _digest(json.loads(source['schema_json']))==artifact['schema_digest']
            )
        except (KeyError,ValueError,TypeError):
            matches = False
        if not matches:
            raise ChartQueryError('CHART_IMPORTED_OUTPUT_CHANGED',409)
        return {'run_id':artifact['run_id'],'output_node_id':artifact['node_id'],
                'schema_json':json.dumps(artifact['schema'])}


def preview(actor, chart_id):
    chart, = read_checkpoint(actor,chart_id)
    artifact = chart['artifact']
    if (_digest(chart['config'])!=chart['document_digest']
            or _digest(artifact['schema'])!=artifact['schema_digest']):
        raise ChartQueryError('CHART_IMPORTED_CHECKPOINT_CHANGED',409)
    spec = parse_chart_spec(chart['config'])
    spec['dataset_id'] = str(uuid.UUID(spec['dataset_id']))
    expected = {'schema_digest':artifact['schema_digest'],'row_count':artifact['row_count']}
    data = execute_parquet_chart(actor,None,spec,store=ImportedChartStore(chart),recheck=True,expected_output=expected)
    return {**data,'chart_id':chart_id,'version':chart['version']}
