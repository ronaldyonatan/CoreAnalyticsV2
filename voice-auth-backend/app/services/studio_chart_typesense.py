"""Bounded, full-collection chart aggregation for an authorized Typesense source."""
from decimal import Decimal, InvalidOperation, localcontext
import math
from app.connectors.typesense_source import _snapshot
from app.integration_runtime.typesense import TypesenseError
from app.services.studio_chart_query import ChartQueryError

NUMERIC = frozenset({'int32', 'int64', 'float'})


def execute_typesense_chart(target, source, spec):
    # _snapshot refuses incomplete, oversized, duplicate or invalid exports.
    try:
        columns, supported, rows = _snapshot(target, source, {}, None)
    except TypesenseError as exc:
        if str(exc) in ('TYPESENSE_DATASET_DOCUMENT_LIMIT','TYPESENSE_RESPONSE_LIMIT'):
            raise ChartQueryError('CHART_SOURCE_LIMIT_EXCEEDED',422) from None
        raise ChartQueryError('CHART_SOURCE_UNAVAILABLE',503) from None
    fields = {field['name']: field['type'] for field in supported}
    dim, metric, series = spec['dimension'], spec['measure'], spec['series']
    if any(name and name not in fields for name in (dim, metric, series)):
        raise ChartQueryError('CHART_COLUMN_NOT_FOUND')
    if spec['chart_type'] == 'filter_date':
        raise ChartQueryError('CHART_FILTER_DATE_COLUMN_INVALID')
    if spec['aggregation'] != 'count' and fields.get(metric) not in NUMERIC:
        raise ChartQueryError('CHART_MEASURE_NOT_NUMERIC')
    tests = []
    for item in spec['filters']:
        name, op, value = item['column'], item['operator'], item['value']
        if name not in fields: raise ChartQueryError('CHART_FILTER_COLUMN_INVALID')
        typ = fields[name]
        if (op == 'contains' and typ != 'string') or (op in ('gt','gte','lt','lte') and typ not in NUMERIC):
            raise ChartQueryError('CHART_FILTER_OPERATOR_INVALID')
        if typ in NUMERIC:
            try:
                value = Decimal(value)
                if not value.is_finite(): raise InvalidOperation
            except InvalidOperation:
                raise ChartQueryError('CHART_FILTER_VALUE_INVALID') from None
        elif typ == 'bool' and value not in ('true','false'):
            raise ChartQueryError('CHART_FILTER_VALUE_INVALID')
        tests.append((name,op,value,typ))
    def matches(row):
        for name,op,value,typ in tests:
            raw = row[name]
            if raw is None: return False
            actual = Decimal(raw) if typ in NUMERIC else raw[:256]
            if not {'eq':lambda:actual==value,'neq':lambda:actual!=value,
                    'contains':lambda:value in actual,'gt':lambda:actual>value,
                    'gte':lambda:actual>=value,'lt':lambda:actual<value,'lte':lambda:actual<=value}[op]():
                return False
        return True
    groups = {(None, None): []} if not dim and not series else {}
    with localcontext() as context:
        context.prec = 50
        for row in rows:
            if not matches(row): continue
            key = (row[dim][:256] if dim and row[dim] is not None else None,
                   row[series][:256] if series and row[series] is not None else None)
            values = groups.setdefault(key, [])
            if spec['aggregation'] == 'count': values.append(1)
            elif row[metric] is not None: values.append(Decimal(row[metric]))
        result=[]
        for (dimension,group),values in groups.items():
            aggregation=spec['aggregation']
            amount = (len(values) if aggregation == 'count' else None if not values else
                      sum(values) if aggregation == 'sum' else sum(values)/len(values) if aggregation == 'avg' else
                      min(values) if aggregation == 'min' else max(values))
            try: number=float(amount) if amount is not None else None
            except (OverflowError,ValueError): number=None
            if number is not None and not math.isfinite(number): number=None
            result.append({'dimension':dimension if dimension is not None else ('Total' if not dim else '(NULL)'),
                           'series':group,'value':number})
    # Stable secondary keys make pagination-independent ordering deterministic.
    result.sort(key=lambda r:(r['dimension'],r['series'] or ''))
    if spec['sort'].startswith('value_'):
        result.sort(key=lambda r:(r['value'] is not None,r['value'] or 0),reverse=spec['sort']=='value_desc')
    else:
        result.sort(key=lambda r:r['dimension'],reverse=spec['sort']=='dimension_desc')
    return {'columns':columns,'rows':result[:spec['limit']],'truncated':len(result)>spec['limit'],
            'source_kind':'DIRECT','is_sample':False}
