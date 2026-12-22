"""Personal Analyze views. Each read requires both source and view access."""
from datetime import date
import json
import uuid

from app.services.dataset_analyze import execute
from app.services.identity_pg_connection import identity_connect
from app.services.studio_chart_query import CHART_TYPES
from app.services.studio_pipelines import PipelineError

PIVOT_CHARTS = CHART_TYPES - {'calendar_combo', 'profile_mix', 'filter_dropdown', 'filter_date'}


def require(condition):
    if not condition:
        raise PipelineError('ANALYZE_INVALID')


def identifier(value):
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise PipelineError('ANALYZE_INVALID') from None


def validate(view, fields):
    """Allow only control state, never arbitrary chart SQL or materialized results."""
    names = {f['name']: f['type'].lower() for f in fields}
    dates = {n for n, t in names.items() if t in ('date', 'timestamp', 'timestamp_ntz')}

    def text(v):
        return isinstance(v, str) and len(v) <= 256 and '\x00' not in v

    def calendar(v):
        return text(v) and date.fromisoformat(v).isoformat() == v

    require(isinstance(view, dict) and set(view) - {'chart'} == {
        'mode', 'config', 'ranking', 'measure', 'share', 'pinned', 'totals', 'subtotals'})
    require(view['mode'] in ('pivot', 'sheet') and view['ranking'] in ('none', 'rank', 'top', 'bottom')
            and view['share'] in ('none', 'row', 'column', 'grand', 'parent')
            and type(view['measure']) is int and 0 <= view['measure'] < 3
            and all(type(view[k]) is bool for k in ('pinned', 'totals', 'subtotals')))
    c = view['config']
    require(isinstance(c, dict) and set(c) - {'scope','compare'} == {
        'fields', 'page', 'sort', 'rows', 'columns', 'values', 'filters'})
    for key, cap in [('fields',30), ('rows',3), ('columns',2), ('values',3), ('filters',8), ('scope',12)]:
        items = c.get(key, [])
        require(isinstance(items, list) and len(items) <= cap)
    require(type(c['page']) is int and c['page'] == 1 and all(n in names for n in c['fields']))
    require(c['fields'] if view['mode']=='sheet' else c['values'])
    sort = c['sort']
    if sort is not None:
        require(set(sort)=={'name','dir'} and sort['name'] in c['fields'] and sort['dir'] in ('asc','desc'))
    for d in c['rows'] + c['columns']:
        require(set(d)=={'name','unit'} and d['name'] in names and (d['unit']=='raw'
                or (d['name'] in dates and d['unit'] in ('year','quarter','month','day'))))
    for m in c['values']:
        require(set(m)=={'name','agg'} and m['agg'] in ('sum','count','avg','min','max','distinct')
                and (m['name'] in names or (m['name'] is None and m['agg']=='count')))
    for f in c['filters']:
        require(set(f)=={'name','op','value'} and f['name'] in names and text(f['value'])
                and f['op'] in ('eq','year','ne','contains','gte','lte','gt','lt','null','filled'))
    for s in c.get('scope', []):
        require(set(s)-{'end'}=={'name','value'} and s['name'] in names
                and (s['value'] is None or text(s['value'])))
        if 'end' in s:
            require(s['name'] in dates and calendar(s['value']) and calendar(s['end']) and s['value']<=s['end'])
    if 'compare' in c:
        p = c['compare']
        require(set(p)=={'name','unit','period'} and p['name'] in dates
                and p['unit'] in ('year','quarter','month') and (p['period']=='' or calendar(p['period'])))
    # Older views have no chart layout. Only store presentation controls, never chart queries.
    if 'chart' in view:
        chart = view['chart']
        flags = ('visible', 'fieldsOpen', 'settingsOpen')
        require(view['mode'] == 'pivot' and isinstance(chart, dict)
                and set(chart) - {'target', 'column'} == {'kind', 'tableRatio', *flags}
                and chart['kind'] in PIVOT_CHARTS
                and all(type(chart[k]) is bool for k in flags)
                and type(chart['tableRatio']) is float and 0 < chart['tableRatio'] < 1)
        if 'target' in chart:
            require(chart['kind'] in ('progress', 'bullet') and type(chart['target']) is int
                    and 1 <= chart['target'] <= 1_000_000_000)
        if 'column' in chart:
            column = chart['column']
            count = 1 if 'compare' in c else len(c['columns'])
            require(isinstance(column, list) and len(column) <= count
                    and all(v is None or text(v) for v in column))


def check_settings(view, meta):
    try:
        validate(view, meta['fields'])
    except (KeyError, TypeError, ValueError, OverflowError):
        raise PipelineError('ANALYZE_INVALID') from None


def check_recipient(user, kind, dataset):
    from app.routes.c1_studio_native_connections_api import get_user_access_profile, identity_pg
    menus = get_user_access_profile(user, backend=identity_pg)['menus']
    try:
        if not any(str(m.get('route_key')).lower()=='studio_datasets' for m in menus):
            raise PermissionError()
        execute(user, kind, dataset, None)
    except (PermissionError, PipelineError):
        raise PipelineError('ANALYZE_RECIPIENT_DENIED', 403) from None


def command(actor, kind, dataset, body):
    require(isinstance(body, dict))
    op = body.get('action')
    require(op in ('list','open','save','delete','people','grant','revoke'))
    meta = execute(actor, kind, dataset, None)
    creating = op=='save' and 'id' not in body
    if op=='save':
        if body.get('version') != meta['version']:
            raise PipelineError('ANALYZE_STALE', 409)
        title = body.get('title')
        require(isinstance(title,str) and 1<=len(title.strip())<=120 and all(ch.isprintable() for ch in title))
        check_settings(body.get('view'), meta)
        settings = json.dumps(body['view'], allow_nan=False)
    if op in ('grant','revoke'):
        user = identifier(body.get('user'))
        require(user != actor)
    if op=='list':
        with identity_connect(application_name='analysis_list') as db:
            rows = db.execute("""
                SELECT a.analysis_id,a.title,a.revision,a.owner_id=%s,coalesce(nullif(u.display_name,''),u.username),
                       a.settings->>'mode',a.updated_at
                FROM ca_studio.saved_analysis a JOIN ca_identity.user_account u ON u.user_id=a.owner_id
                WHERE a.kind=%s AND a.dataset_id=%s AND (a.owner_id=%s OR EXISTS (
                    SELECT FROM ca_studio.analysis_viewer v WHERE v.analysis_id=a.analysis_id AND v.user_id=%s))
                ORDER BY a.updated_at DESC""", (actor,kind,dataset,actor,actor)).fetchall()
            return [dict(id=str(i),title=t,revision=r,mine=m,owner=o,mode=mode,updated=dt.isoformat())
                    for i,t,r,m,o,mode,dt in rows]

    key = str(uuid.uuid4()) if creating else identifier(body.get('id'))
    if op=='grant':
        # Do not hold a DB connection while resolving another user's menu and dataset rights.
        with identity_connect(application_name='analysis_grant') as db:
            if not db.execute("""SELECT 1 FROM ca_studio.saved_analysis a
                    JOIN ca_identity.user_account u ON u.user_id=%s AND u.is_active AND NOT u.is_locked
                    WHERE a.analysis_id=%s AND a.owner_id=%s AND a.kind=%s AND a.dataset_id=%s""",
                    (user,key,actor,kind,dataset)).fetchone():
                raise PermissionError()
        check_recipient(user, kind, dataset)
    with identity_connect(application_name='analysis_view') as db:
        write = op in ('save','delete','grant','revoke')
        if write:
            db.execute('SET TRANSACTION READ WRITE')
        if creating:
            db.execute("""INSERT INTO ca_studio.saved_analysis(analysis_id,dataset_id,kind,owner_id,title,settings)
                          VALUES (%s,%s,%s,%s,%s,%s::jsonb)""", (key,dataset,kind,actor,title.strip(),settings))
            return dict(id=key, revision=1)
        row = db.execute("""SELECT a.owner_id=%s,a.revision,a.settings FROM ca_studio.saved_analysis a
                WHERE a.analysis_id=%s AND a.kind=%s AND a.dataset_id=%s AND
                (a.owner_id=%s OR (%s AND EXISTS (SELECT FROM ca_studio.analysis_viewer v
                 WHERE v.analysis_id=a.analysis_id AND v.user_id=%s)))""" + (' FOR UPDATE' if write else ''),
                (actor,key,kind,dataset,actor,op=='open',actor)).fetchone()
        if not row:
            raise PermissionError()
        mine,revision,view = row
        if body.get('revision')!=revision or type(body.get('revision')) is not int:
            raise PipelineError('ANALYZE_CONFLICT', 409)
        if op=='open':
            check_settings(view, meta)
            return view
        if not mine:
            raise PermissionError()
        if op=='save':
            db.execute("""UPDATE ca_studio.saved_analysis SET title=%s,settings=%s::jsonb,
                          revision=revision+1,updated_at=now() WHERE analysis_id=%s""", (title.strip(),settings,key))
            return dict(id=key, revision=revision+1)
        if op=='delete':
            db.execute('DELETE FROM ca_studio.saved_analysis WHERE analysis_id=%s',(key,))
            return {}
        if op=='grant':
            db.execute('INSERT INTO ca_studio.analysis_viewer VALUES (%s,%s) ON CONFLICT DO NOTHING',(key,user))
        if op=='revoke':
            db.execute('DELETE FROM ca_studio.analysis_viewer WHERE analysis_id=%s AND user_id=%s',(key,user))
        term = body.get('search','')
        require(isinstance(term,str) and len(term)<=100)
        rows = db.execute("""SELECT u.user_id,concat_ws(' · ',nullif(u.display_name,u.username),u.username),
                            v.user_id IS NOT NULL AS shared
                FROM ca_identity.user_account u LEFT JOIN ca_studio.analysis_viewer v
                  ON v.analysis_id=%s AND v.user_id=u.user_id
                WHERE u.user_id<>%s AND (v.user_id IS NOT NULL OR (u.is_active AND NOT u.is_locked
                  AND length(%s::text)>=2 AND strpos(lower(concat_ws(' ',u.display_name,u.username)),lower(%s))>0))
                ORDER BY shared DESC,2 LIMIT 100""",(key,actor,term.strip(),term.strip())).fetchall()
        return [dict(id=str(i),name=n,shared=s) for i,n,s in rows]
