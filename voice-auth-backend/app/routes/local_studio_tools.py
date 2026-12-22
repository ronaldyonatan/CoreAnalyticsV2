"""Local, authenticated plan editor and live chart queries."""
from datetime import datetime, timedelta, timezone
import math
import re

from psycopg.errors import ForeignKeyViolation, InsufficientPrivilege, UniqueViolation
from psycopg.types.json import Jsonb

from app.routes.local_organizations import Problem, field
from app.routes.local_organization_studio import identifier, read_parquet, transform

WIB = timezone(timedelta(hours=7))


def tools(db, key, slug, op, **args):
    try:
        result = db.execute('SELECT ca_saas.local_tools(%s,%s,%s,%s)',
                            (key, slug, op, Jsonb(args))).fetchone()[0]
    except InsufficientPrivilege:
        raise Problem('FORBIDDEN', 403) from None
    except ForeignKeyViolation:
        raise Problem('CHART_IN_USE',409) from None
    except UniqueViolation:
        raise Problem('NAME', 409) from None
    if result is None:
        raise Problem('BUSY', 409)
    return result


def next_due(config):
    now = datetime.now(WIB)
    hhmm = field(config, 'time')
    if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', hhmm):
        raise Problem()
    candidate = now.replace(hour=int(hhmm[:2]), minute=int(hhmm[3:]), second=0, microsecond=0)
    if config['frequency'] == 'daily':
        return candidate if candidate > now else candidate + timedelta(days=1)
    if config['frequency'] != 'weekly' or config.get('day') not in tuple('0123456'):
        raise Problem()
    candidate += timedelta(days=(int(config['day'])-now.weekday()) % 7)
    return candidate if candidate > now else candidate + timedelta(days=7)


def series(table, config):
    grouped = transform(table, config)
    values = [(str(label)[:120] if label is not None else '∅', float(amount or 0))
              for label, amount in zip(*(c.to_pylist() for c in grouped.columns))]
    if any(not math.isfinite(v) for _, v in values):
        raise Problem('METRIC')
    if config['style']=='pie' and (min(v for _,v in values)<0 or not any(v for _,v in values)):
        raise Problem('PIE')
    if config['style']!='line':
        values.sort(key=lambda pair: -pair[1])
    else:
        # Date and numeric labels use their original type for chronological ordering.
        grouped = grouped.sort_by([(grouped.column_names[0],'ascending')])
        values = [(str(k)[:120], float(v or 0)) for k,v in zip(*(c.to_pylist() for c in grouped.columns))]
    return dict(points=[dict(label=k,value=v) for k,v in values[:40]], total=len(values))


def tool_request(db, key, slug, op, body, state, extra, folder):
    def call(**args):
        return tools(db, key, slug, op, **args)

    if op in ('review','toggle','remove','execute','chart'):
        uid = identifier(body,'id')
        if op=='review':
            return call(id=uid)
        plan = next((p for p in extra['plans'] if p['id']==uid), None)
        if not plan:
            raise Problem('FORBIDDEN',403)
        if op=='toggle' and plan['kind']=='schedule':
            return call(id=uid,due=next_due(plan['config']).isoformat())
        if op!='chart':
            return call(id=uid)
        if plan['kind']!='chart':
            raise Problem()
        source = next(a for a in state['assets'] if a['id']==plan['asset'])
        version = source['latest']
        return dict(revision=version['revision'],**series(read_parquet(folder,version['id']), plan['config']))

    uid = identifier(body,'asset')
    asset = next((a for a in state['assets'] if a['id']==uid), None)
    if not asset or asset['kind']=='connection':
        raise Problem('FORBIDDEN',403)
    if op=='spark' and asset['kind']=='pipeline':
        if asset['config'].get('engine')!='spark':
            raise Problem()
        return call(asset=uid)
    kind = 'spark' if op=='spark' else field(body,'kind')
    needed = {'spark':'ETL & Pipelines','schedule':'Scheduler','check':'Data Forensics','chart':'Chart Library'}
    if kind not in needed or needed[kind] not in extra['routes']:
        raise Problem('FORBIDDEN',403)
    latest=asset['latest']
    if not latest:
        raise Problem('BUSY',409)
    fields={f['name']:f['type'] for f in latest['fields']}
    config={}
    due=None
    if kind in ('spark','chart'):
        group,method=field(body,'group',100),field(body,'method')
        if group not in fields or method not in (('sum','count','avg','min','max') if kind=='spark' else ('sum','count')):
            raise Problem('COLUMNS')
        config.update(group=group,method=method)
        if method!='count':
            metric=field(body,'metric',100)
            if metric==group or not re.match(r'^(?:u?int|decimal|float|double)',fields.get(metric,'')):
                raise Problem('METRIC')
            config.update(metric=metric)
        if kind=='spark':
            config['engine']='spark'
            if body.get('filter'):
                column=field(body,'filter',100)
                if column not in fields:
                    raise Problem('COLUMNS')
                config.update(filter=column,value=field(body,'value',150))
        else:
            config['style']=field(body,'style')
            if config['style'] not in ('bar','line','pie','area'):
                raise Problem()
            series(read_parquet(folder,latest['id']),config)
    if kind=='schedule':
        config.update(frequency=field(body,'frequency'),time=field(body,'time'),day=body.get('day','0'),
                      task=field(body,'task'))
        if config['task'] not in ('run','check'):
            raise Problem()
        if config['task']=='run' and asset['kind']=='dataset' and not asset['config'].get('table'):
            raise Problem('CSV')
        due=next_due(config).isoformat()
    if kind=='check' or config.get('task')=='check':
        keys=body.get('keys')
        if not isinstance(keys,list) or not 1<=len(keys)<=10 or not all(isinstance(k,str) and k in fields for k in keys) or len(set(keys))!=len(keys):
            raise Problem('KEYS')
        config.update(task='check',keys=keys)
    return call(kind=kind,asset=uid,name=field(body,'name'),config=config,due=due)
