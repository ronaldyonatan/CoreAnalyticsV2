"""Local impact metadata. No query text, source rows, slides or filter values leave this API."""
import os
from app.services.identity_pg_connection import identity_connect
from app.services import dataset_analyze, studio_native_stored
from app.services.studio_pipeline_pg_outputs import NativePipelineOutputs
from app.services.studio_pipelines import PipelineError
from app.services.presentation_designer import designer


def enabled():
    return os.getenv('STUDIO_LINEAGE') in ('YES_LOCAL_ONLY','oss') and dataset_analyze.enabled()


def routes(cur, actor):
    cur.execute("""SELECT DISTINCT mn.route_key FROM ca_identity.user_group_member m
        JOIN ca_identity.user_group g ON g.group_id=m.group_id AND g.is_active
        JOIN ca_identity.group_menu_access ma ON ma.group_id=g.group_id AND ma.can_view
        JOIN ca_identity.menu mn ON mn.menu_id=ma.menu_id AND mn.is_active
        WHERE m.user_id=%s""", (actor,))
    return {r[0] for r in cur.fetchall()}


def workspace(cur, actor, keys):
    if not keys.intersection({'ea_kpi','ea_annual','ea_project_management'}):
        return {}, False
    from app.routes.enterprise_architecture_api import _membership
    member = _membership(cur, actor)
    if not member:
        return {}, False
    cur.execute("SELECT state FROM ca_ea.workspace WHERE id='enterprise'")
    result = cur.fetchone()
    return (result[0] if result else {}), bool(member[0])


def kpis(state, keys):
    names = {k['id']:dict(id=k['id'],name=k['name'],year=k.get('year'),activities=[])
             for k in state.get('kpis',[]) if k.get('name') and k.get('id')} if 'ea_kpi' in keys or 'ea_annual' in keys else {}
    if 'ea_annual' in keys:
        for a in state.get('activities',[]):
            if a.get('kpi') in names and a.get('id') and a.get('name'):
                names[a['kpi']]['activities'].append(dict(id=a['id'],name=a['name'],year=a.get('year')))
    return names


def references(actor):
    """Own latest decks plus exact revisions attached to permitted project meetings."""
    with identity_connect(application_name='lineage_references') as conn, conn.cursor() as cur:
        keys = routes(cur,actor)
        state, _ = workspace(cur,actor,keys)
        decks = {}
        own = designer(cur,actor)
        if own:
            cur.execute("""SELECT DISTINCT ON(deck_id) deck_id,revision,name FROM ca_studio.presentation_revision
                WHERE owner_id=%s ORDER BY deck_id,revision DESC""",(actor,))
            for did, version, name in cur.fetchall():
                decks[str(did),version] = dict(id=str(did),version=version,name=name,meetings=[],latest=True)
        if 'ea_project_management' in keys:
            for project,work in state.get('projectWorkspaces',{}).items():
                for record in work.get('records',[]):
                    ref = record.get('presentationDeck')
                    if record.get('kind')!='meeting' or not ref or not record.get('id'):
                        continue
                    key = (ref['id'],ref['version'])
                    entry = decks.setdefault(key,dict(**ref,meetings=[],latest=False))
                    if entry['name']==ref['name']:
                        entry['meetings'].append(dict(id=project+'/'+record['id'],name=record.get('title') or 'Meeting'))
        items = []
        if decks:
            cur.execute("""SELECT d.deck_id,d.revision,d.name,d.filter_settings,
               (SELECT jsonb_agg(jsonb_build_object('chart',it->>'chartId','slide',pos))
                FROM jsonb_array_elements(d.slides) WITH ORDINALITY s(slide,pos)
                CROSS JOIN LATERAL jsonb_array_elements(slide->'items') it WHERE it->>'kind'='chart')
               FROM ca_studio.presentation_revision d
               JOIN unnest(%s::uuid[],%s::int[]) ref(id,v) ON d.deck_id=ref.id AND d.revision=ref.v""",
               ([k[0] for k in decks],[k[1] for k in decks]))
            for did,v,name,filters,charts in cur.fetchall():
                entry = decks.get((str(did),v))
                if entry and entry['name']==name:
                    items.append(dict(**entry,charts=charts or [],filters={k:(filters or {}).get(k)
                        for k in ('dataset_id','dateField','branchField')}))
        return dict(decks=items,partial=len(items)!=len(decks),designer=own,meetings='ea_project_management' in keys and bool(state),
                    briefing='executive_briefing' in keys)


def source(actor,kind,uid):
    if kind=='stored':
        result = studio_native_stored.call(actor,'LIST')
        rows = result.get('data',[]) if result.get('success') else []
    elif kind=='etl':
        rows = NativePipelineOutputs().outputs(actor)
    elif kind=='direct':
        from app.routes.c1_studio_native_connections_api import dataset_management
        result = dataset_management(actor,'LIST')
        rows = result.get('data',[]) if result.get('success') else []
    else:
        raise PermissionError()
    item = next((r for r in rows if str(r.get('output_version_id' if kind=='etl' else 'dataset_id'))==uid),None)
    if not item or item.get('archived'):
        raise PermissionError()
    return item


def metadata(actor,kind,uid,body=None):
    item = source(actor,kind,uid)
    fields = []
    if kind!='direct':
        try:
            fields = [f['name'] for f in dataset_analyze.execute(actor,kind,uid,None)['fields']]
        except (PermissionError, PipelineError):
            pass
    with identity_connect(application_name='lineage_dataset') as conn, conn.cursor() as cur:
        if body is not None:
            cur.execute('SET TRANSACTION READ WRITE')
        keys = routes(cur,actor)
        state, editable = workspace(cur,actor,keys)
        choices = kpis(state,keys)
        manage = (editable and bool({'ea_kpi','ea_annual'} & keys) and 'studio_datasets' in keys
                  and item.get('effective_role') in ('OWNER','ADMIN'))
        if body is not None:
            if not manage:
                raise PermissionError()
            if not isinstance(body,dict) or set(body)!={'action','field','kpi'} or not all(isinstance(v,str) for v in body.values()):
                raise ValueError()
            field,kpi = body['field'],body['kpi']
            if kpi not in choices or len(field)>256 or len(kpi)>160:
                raise ValueError()
            if body['action']=='link' and (not field or field in fields):
                cur.execute("""INSERT INTO ca_studio.lineage_kpi(kind,dataset_id,field,kpi_id,linked_by)
                  VALUES(%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",(kind,uid,field,kpi,actor))
            elif body['action']=='unlink':
                cur.execute("""DELETE FROM ca_studio.lineage_kpi WHERE kind=%s AND dataset_id=%s AND field=%s AND kpi_id=%s""",
                            (kind,uid,field,kpi))
            else:
                raise ValueError()
        links = []
        if choices:
            cur.execute('SELECT field,kpi_id FROM ca_studio.lineage_kpi WHERE kind=%s AND dataset_id=%s',(kind,uid))
            links = [dict(field=f,**choices[k]) for f,k in cur.fetchall() if k in choices]
        analyses = []
        if fields and 'studio_datasets' in keys:
            cur.execute("""SELECT a.analysis_id,a.title,a.settings FROM ca_studio.saved_analysis a
                WHERE a.kind=%s AND a.dataset_id=%s AND (a.owner_id=%s OR EXISTS (
                    SELECT FROM ca_studio.analysis_viewer v WHERE v.analysis_id=a.analysis_id AND v.user_id=%s))""",
                (kind,uid,actor,actor))
            for aid,title,settings in cur.fetchall():
                conf = settings['config']
                names = set(conf.get('fields',[])) if settings['mode']=='sheet' else set()
                for key in ('filters','rows','columns','values','scope'):
                    names.update(f.get('name') for f in conf.get(key,[]) if isinstance(f,dict))
                for key in ('sort','compare'):
                    names.add((conf.get(key) or {}).get('name'))
                analyses.append(dict(id=str(aid),name=title,fields=sorted(n for n in names if n)))
        return dict(fields=fields,analyses=analyses,links=links,manage=manage,
                    choices=list(choices.values()) if manage else [],kpiAccess=bool(state and {'ea_kpi','ea_annual'} & keys))
