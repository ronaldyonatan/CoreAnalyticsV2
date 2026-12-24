"""Organization adapter for the shared v2 Dashboard Designer and viewer."""
from uuid import UUID

import pyarrow as pa
from psycopg.errors import InsufficientPrivilege, UniqueViolation
from psycopg.types.json import Jsonb

from app.routes.local_organizations import Problem, field
from app.routes.local_organization_studio import ROOT, identifier, read_parquet
from app.routes.local_studio_tools import series
from app.services.studio_dashboard_designer import DashboardError, validate_document


def check_document(doc):
    if not isinstance(doc, dict) or doc.get('version') != 2 or doc.get('company_panels'):
        raise Problem('DASHBOARD_DOCUMENT_INVALID')
    try:
        validate_document(doc)
        for card in doc['cards']:
            if str(UUID(card['chart_id'])) != card['chart_id']:
                raise Problem('DASHBOARD_CARD_INVALID')
    except DashboardError as exc:
        raise Problem(str(exc)) from None
    except (ValueError, TypeError, AttributeError, KeyError):
        raise Problem('DASHBOARD_DOCUMENT_INVALID') from None
    return doc


def visible_fields(chart, doc, published=()):
    names = {f['name'] for f in chart['fields']}
    if doc is None:
        return names, names
    # Never allow the client to nominate a source column. Infer filter-only
    # fields from dimensions already published on this same dashboard.
    cfg = chart['config']
    dimensions = {cfg['group']}
    targets = set()
    for card in doc['cards']:
        if card['chart_id'] == chart['id']:
            dimensions.update(card['drill_path'])
            targets.add(card['id'])
    filters = {m['target_column'] for c in doc['cards'] for m in c['mappings']
               if m['target_card_id'] in targets}
    mode = doc.get('cross_filter', 'auto')
    if targets and mode in ('auto', 'dataset'):
        sources = {c['id']: c for c in published}
        schema = {f['name']: f['type'] for f in chart['fields']}
        for card in doc['cards']:
            source = sources.get(card['chart_id'])
            if not source or card['mappings'] or (card['id'] in targets and len(targets) == 1):
                continue
            if mode == 'dataset' and source['asset'] != chart['asset']:
                continue
            types = {f['name']: f['type'] for f in source['fields']}
            for name in [source['config']['group'], *card['drill_path']]:
                matches = [n for n in schema if n.strip().lower() == name.strip().lower()]
                target = name if name in schema else matches[0] if len(matches) == 1 else None
                if target and name in types and types[name] == schema[target]:
                    filters.add(target)
    return dimensions & names, (filters | dimensions) & names


def aggregate(org, chart, doc, body, published=()):
    folder = ROOT / org.hex
    if folder.is_symlink():
        raise Problem('STORAGE', 503)
    dimensions, allowed = visible_fields(chart, doc, published)
    group = field(body, 'dimension', 100)
    if group not in dimensions:
        raise Problem('FORBIDDEN', 403)
    cfg = dict(chart['config'], group=group)
    if cfg.get('metric') == group:
        raise Problem('METRIC')
    filters = body.get('filters', [])
    if not isinstance(filters, list) or len(filters) > 8:
        raise Problem()
    table = read_parquet(folder, chart['snapshot'])
    for f in filters:
        if not isinstance(f, dict) or f.get('operator') != 'eq' or field(f, 'column', 100) not in allowed:
            raise Problem('FORBIDDEN', 403)
        value = f.get('value')
        if not isinstance(value, str) or len(value) > 256:
            raise Problem()
        values = table[field(f,'column',100)].to_pylist()
        table = table.filter(pa.array([v is not None and str(v)==value for v in values], type=pa.bool_()))
    points = series(table, cfg) if table.num_rows else dict(total=0, points=[])
    return dict(rows=[dict(dimension=p['label'], series=None, value=p['value']) for p in points['points']],
                columns=[], source_kind='PARQUET', truncated=points['total']>len(points['points']), is_sample=False)


def dashboard(db, key, org, body):
    if not org:
        raise Problem('FORBIDDEN', 403)
    slug, op = field(body, 'slug', 40), field(body, 'op')
    if op not in ('list','library','open','new','view','save','publish','unpublish','archive','edit-data','view-data'):
        raise Problem()
    args = {}
    if op not in ('list','library','new','edit-data') and not (op=='save' and 'id' not in body):
        args['id'] = identifier(body, 'id')
    if op in ('publish','unpublish','archive','view-data') or (op=='save' and 'id' in args):
        for k in ('revision','published'):
            v = body.get(k)
            if k=='published' and v is None:
                continue
            if type(v) is not int or not 1 <= v < 2**31:
                raise Problem()
            args[k] = v
    if op == 'save':
        args.update(name=field(body, 'name', 80), document=check_document(body.get('document')))
    if op in ('edit-data','view-data'):
        args['chart'] = identifier(body, 'chart')
    try:
        result = db.execute('SELECT ca_saas.local_dashboard(%s,%s,%s,%s)',
                            (key,slug,op,Jsonb(args))).fetchone()[0]
    except InsufficientPrivilege:
        raise Problem('FORBIDDEN',403) from None
    except UniqueViolation:
        raise Problem('NAME',409) from None
    if result is None:
        raise Problem('DASHBOARD_VERSION_CONFLICT',409)
    if op in ('edit-data','view-data'):
        chart, doc = result['charts'][0], result['document']
        published = ()
        if op == 'view-data' and doc and doc.get('cross_filter') != 'manual' and body.get('filters'):
            # view-data pins the published revision and authorizes the target.
            # Fetch the linked charts via the same scoped Library permission.
            view = db.execute('SELECT ca_saas.local_dashboard(%s,%s,%s,%s)',
                              (key,slug,'view',Jsonb({'id':args['id']}))).fetchone()[0]
            if not view or view['revision'] != args['revision']:
                raise Problem('DASHBOARD_VERSION_CONFLICT',409)
            published = view['charts']
        return aggregate(org, chart, doc, body, published)
    published_fields = {c['id']:visible_fields(c,result['document'],result['charts'])
                        for c in result.get('charts', []) if op == 'view'}
    for chart in result.get('charts', []):
        del chart['snapshot']
        if op=='view':
            dimensions, filters = published_fields[chart['id']]
            chart['fields'] = [c for c in chart['fields'] if c['name'] in dimensions | filters]
    return result
