"""Local read-only analysis over a pinned published Parquet output."""
from calendar import monthrange
from datetime import date, timedelta
import hmac
import logging
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore, Timer
from uuid import UUID

import duckdb
from flask import jsonify, request

from historical_artifact_lock import artifact_lock
from historical_diff import _identifier
from parquet_reader import build_output_index, display_value, validate_request

PAGE = 50
MAX_ROWS, MAX_COLS = 400, 40
DATES = {'date', 'timestamp', 'timestamp_ntz'}
AGG = {'sum', 'avg', 'min', 'max', 'count', 'distinct'}
OPS = {'eq': '=', 'ne': '<>', 'gt': '>', 'lt': '<', 'gte': '>=', 'lte': '<='}


class TooWide(Exception):
    pass


def check(condition):
    if not condition:
        raise ValueError('Invalid analysis')


def numeric(dtype):
    return dtype in ('byte','short','integer','int','long','bigint','float','double') or dtype.startswith('decimal')


def condition(filters, types):
    terms, args = [], []
    for f in filters:
        name, op, value = f['name'], f['op'], f['value']
        check(name in types and isinstance(value, str) and len(value) <= (4096 if op in ('profile_set','profile_exclude') else 512 if op in ('profile_in','profile_rest') else 256) and '\x00' not in value)
        col = _identifier(name)
        if op in ('profile_set','profile_exclude'):
            import json
            items = json.loads(value) if len(value)<=4096 else None
            if not isinstance(items,list) or not 1<=len(items)<=8 or not all(x is None or isinstance(x,str) and len(x)<=256 for x in items):
                raise ValueError('CHART_FILTER_INVALID')
            args.extend(items)
            expr = '(' + ' OR '.join(f'CAST({col} AS VARCHAR) IS NOT DISTINCT FROM ?' for _ in items) + ')'
            expr = 'NOT ' + expr if op=='profile_exclude' else expr
            terms.append(expr)
            continue
        if op in ('null','filled'):
            terms.append(col + (' IS NULL' if op == 'null' else ' IS NOT NULL'))
            continue
        if op in ('profile_in', 'profile_rest'):
            values = [v.strip().lower() for v in value.split(',') if v.strip()]
            check(1 <= len(values) <= 128)
            args.extend(values)
            test = f'lower(trim(CAST({col} AS VARCHAR))) IN (' + ','.join('?' for _ in values) + ')'
            terms.append(f'({test}) IS NOT TRUE' if op == 'profile_rest' else test)
            continue
        if op == 'profile_band':
            band, edges = value.split(':')
            bounds = [int(v) for v in edges.split(',')]
            check(band in ('0','1','2','3') and len(bounds)==3 and bounds==sorted(set(bounds)))
            args.extend([*bounds, int(band)])
            terms.append('CASE ' + ' '.join(f'WHEN coalesce({col},0) < ? THEN {i}' for i in range(3)) + ' ELSE 3 END = ?')
            continue
        if op == 'chart_contains':
            terms.append(f'contains(CAST({col} AS VARCHAR), ?)')
            args.append(value)
            continue
        if op == 'exact':
            terms.append(f'{col} = ?')
            args.append(value)
            continue
        check(value)
        if op == 'year':
            check(types[name] in DATES and len(value)==4 and value.isascii() and value.isdigit() and 1<=int(value)<=9998)
            terms.append(f"({col} >= CAST(? AS DATE) AND {col} < CAST(? AS DATE))")
            args.extend([value+'-01-01',f'{int(value)+1:04d}-01-01'])
            continue
        if op == 'contains':
            terms.append(f'contains(lower(cast({col} as varchar)), lower(?))')
        else:
            check(op in OPS)
            # Compare calendar days including time-bearing source columns.
            if types[name] in DATES:
                col = f'CAST({col} AS DATE)'
            terms.append(f'{col} {OPS[op]} ?')
        args.append(value)
    return (' WHERE ' + ' AND '.join(terms) if terms else ''), args


def sheet(db, spec, types, where, args, count):
    names, page, sort = spec['fields'], spec['page'], spec['sort']
    check(isinstance(names,list) and 1 <= len(names) <= 30 and len(set(names)) == len(names)
          and all(n in types for n in names))
    check(type(page) is int and 1 <= page <= max(1, (count+PAGE-1)//PAGE))
    projection = ','.join(_identifier(n) for n in names)
    order = ''
    if sort is not None:
        check(sort['name'] in names and sort['dir'] in ('asc','desc'))
        order = f" ORDER BY {_identifier(sort['name'])} {sort['dir']} NULLS LAST, row_number() OVER ()"
    query = f'SELECT {projection} FROM source_data{where}{order} LIMIT {PAGE} OFFSET ?'
    data = db.execute(query, [*args, (page-1)*PAGE]).fetchall()
    cells = [[display_value(v) for v in row] for row in data]
    return dict(fields=names, page=page, pages=max(1,(count+PAGE-1)//PAGE),
                rows=[[v for v,_ in row] for row in cells],
                truncated=any(cut for row in cells for _,cut in row))


def pivot(db, spec, types, where, args):
    rows, cols, measures = spec['rows'], spec['columns'], spec['values']
    check(isinstance(rows,list) and len(rows)<=3 and isinstance(cols,list) and len(cols)<=2
          and isinstance(measures,list) and 1<=len(measures)<=3)
    dims = rows + cols
    check(len({(d['name'],d['unit']) for d in dims}) == len(dims))
    select, aggregates, keys = [], [], []
    for i,d in enumerate(dims):
        name, unit = d['name'], d['unit']
        check(name in types)
        col = _identifier(name)
        if unit != 'raw':
            check(types[name] in DATES and unit in ('year','quarter','month','day'))
            col = f"date_trunc('{unit}', {col})::date"
        keys.append(f'd{i}')
        select.append(f'{col} AS d{i}')
    for i,m in enumerate(measures):
        name, op = m['name'], m['agg']
        check(op in AGG and (name in types or (name is None and op=='count')))
        check(op in ('count','distinct') or numeric(types[name]))
        if name is None:
            aggregates.append('count(*)')
        else:
            select.append(f'{_identifier(name)} AS v{i}')
            aggregates.append(f'count(distinct v{i})' if op=='distinct' else f'{op}(v{i})')
    # Each subtotal is evaluated on the source rows, including AVG and COUNT DISTINCT.
    nr, nc = len(rows), len(cols)
    sets = [f"({','.join(keys[:r]+keys[nr:nr+c])})" for r in range(nr+1) for c in range(nc+1)]
    projected = ','.join(select) or '1'
    fields = keys + [f'grouping({k})' for k in keys] + aggregates
    query = f"""SELECT {','.join(fields)}
        FROM (SELECT {projected} FROM source_data{where}) AS base
        GROUP BY GROUPING SETS ({','.join(sets)}) LIMIT {MAX_ROWS*MAX_COLS+1}"""
    data = db.execute(query,args).fetchall()
    if len(data)>MAX_ROWS*MAX_COLS:
        raise TooWide()
    grid, row_keys, col_keys = {}, set(), set()
    n = len(keys)
    for record in data:
        # A shortened tuple is a subtotal. A physical NULL stays a regular group.
        r = record[:nr-sum(record[n:n+nr])]
        c = record[nr:n-sum(record[n+nr:2*n])]
        row_keys.add(r)
        col_keys.add(c)
        if len(row_keys)>MAX_ROWS or len(col_keys)>MAX_COLS:
            raise TooWide()
        grid[r,c] = [None if v is None else str(v) for v in record[2*n:]]

    def ordered(groups):
        # Place a parent's subtotal after its last child, and the grand total last.
        return sorted(groups,key=lambda g: tuple((v is None,v) for v in g)+((2,None),))

    def labels(groups):
        result = []
        for group in groups:
            cells = [display_value(v) for v in group]
            if any(cut for _,cut in cells):
                raise TooWide()
            result.append([v for v,_ in cells])
        return result

    rr, cc = ordered(row_keys), ordered(col_keys)
    return dict(rowKeys=labels(rr), columnKeys=labels(cc), cells=[[grid.get((r,c)) for c in cc] for r in rr])


def scope_filters(scope, types):
    """Pivot keys are exact, including NULLs, empty text and raw timestamps."""
    check(isinstance(scope,list) and len(scope)<=12)
    filters = []
    for key in scope:
        name, value = key['name'], key['value']
        check(name in types)
        if value is None:
            filters.append(dict(name=name,op='null',value=''))
        elif key.get('end') is not None:
            check(types[name] in DATES and isinstance(key['end'],str) and isinstance(value,str))
            check(date.fromisoformat(value)<=date.fromisoformat(key['end']))
            filters.extend([dict(name=name,op='gte',value=value),dict(name=name,op='lte',value=key['end'])])
        else:
            filters.append(dict(name=name,op='exact',value=value))
    return filters


def shift(d, months):
    index = d.year*12+d.month-1+months
    y, m = divmod(index,12)
    return date(y,m+1,min(d.day,monthrange(y,m+1)[1]))


def comparison(db, spec, types, filters, where, args):
    """The selected date limits the focal period only. Keep all other predicates on both sides."""
    option = spec['compare']
    name, unit, chosen = option['name'], option['unit'], option['period']
    check(types[name] in DATES and unit in ('year','quarter','month') and isinstance(chosen,str))
    check(spec['columns']==[dict(name=name,unit=unit)] and all(row['name']!=name for row in spec['rows']))
    col = _identifier(name)
    months = {'year':12,'quarter':3,'month':1}[unit]
    lower, upper = date.min, date.max
    others = []
    for f in filters:
        if f['name']!=name:
            others.append(f)
            continue
        op, v = f['op'], f['value']
        if op=='filled':
            continue
        if op=='year':
            lower=max(lower,date(int(v),1,1))
            upper=min(upper,date(int(v),12,31))
            continue
        check(op in ('eq','gt','gte','lt','lte'))
        d = date.fromisoformat(v)
        if op in ('eq','gt','gte'):
            lower=max(lower,d+timedelta(days=int(op=='gt')))
        if op in ('eq','lt','lte'):
            upper=min(upper,d-timedelta(days=int(op=='lt')))

    # Dataset cutoff is shared by all branches. A branch's last sale is not the cutoff.
    cutoff=db.execute(f'SELECT max({col})::date FROM source_data').fetchone()[0]
    periods=db.execute(f"""SELECT DISTINCT date_trunc('{unit}',{col})::date AS period
        FROM source_data{where} ORDER BY period DESC NULLS LAST LIMIT 1201""",args).fetchall()
    periods=[d for (d,) in periods if d is not None]
    if len(periods)>1200:
        raise TooWide()
    if not periods:
        return dict(matched=0,rowKeys=[],columnKeys=[],cells=[])
    target=date.fromisoformat(chosen) if chosen else periods[0]
    check(target in periods)
    end=shift(target,months)-timedelta(days=1)
    start, stop=max(lower,target),min(upper,end,cutoff)
    previous=shift(target,-months)
    prior_start=shift(start,-months)
    prior_stop=target-timedelta(days=1) if stop==end else shift(stop,-months)
    check(previous<=prior_start<=prior_stop<target<=start<=stop)
    windows=[dict(start=a.isoformat(),end=b.isoformat()) for a,b in ((prior_start,prior_stop),(start,stop))]
    base, params=condition(others,types)
    both=base+(' AND ' if base else ' WHERE ')+f'({col}::date BETWEEN ? AND ? OR {col}::date BETWEEN ? AND ?)'
    params.extend([prior_start,prior_stop,start,stop])
    result=pivot(db,spec,types,both,params)
    # Include groups which only existed in the prior period, but never sum across periods.
    keys=[[previous.isoformat()],[target.isoformat()]]
    indices=[result['columnKeys'].index(k) if k in result['columnKeys'] else None for k in keys]
    result['cells']=[[row[i] if i is not None else None for i in indices] for row in result['cells']]
    focused=where+(' AND ' if where else ' WHERE ')+f'{col}::date BETWEEN ? AND ?'
    matched=db.execute('SELECT count(*) FROM source_data'+focused,[*args,start,stop]).fetchone()[0]
    result.update(matched=matched,columnKeys=keys,comparison=dict(periods=[p.isoformat() for p in periods],windows=windows,
                  partial=stop!=end or start!=target))
    return result


def analyze(schema, groups, count, spec):
    types = {f['name']:str(f['type']).lower() for f in schema['fields'] if isinstance(f['type'],str)}
    check(len({f['name'].casefold() for f in schema['fields']}) == len(schema['fields']))
    check(isinstance(spec,dict) and spec['mode'] in ('sheet','pivot'))
    check(isinstance(spec['filters'],list) and len(spec['filters'])<=8)
    filters = spec['filters'] + scope_filters(spec.get('scope',[]),types)
    where, args = condition(filters,types)
    files = sorted({str(g[0]) for g in groups})
    check(files and count>0)
    with TemporaryDirectory(prefix='ca-analyze-') as temp, duckdb.connect(':memory:') as db:
        db.execute('SET temp_directory=?',[temp])
        db.execute("""SET threads=1; SET preserve_insertion_order=true; SET memory_limit='384MB';
                      SET max_temp_directory_size='2GB'; SET enable_progress_bar=false;
                      SET TimeZone='Asia/Jakarta'""")
        db.from_parquet(files, hive_partitioning=False).create_view('source_data')
        timer = Timer(24,db.interrupt)
        timer.start()
        try:
            if spec['mode']=='pivot' and spec.get('compare') is not None:
                return dict(comparison(db,spec,types,filters,where,args),mode='pivot')
            matched = db.execute('SELECT count(*) FROM source_data'+where,args).fetchone()[0] if where else count
            result = (sheet(db,spec,types,where,args,matched) if spec['mode']=='sheet'
                      else pivot(db,spec,types,where,args))
            return dict(result, matched=matched, mode=spec['mode'])
        finally:
            timer.cancel()


def register(app, root, audits, token, storage=None):
    slot = BoundedSemaphore(1)

    @app.post('/internal/analyze')
    def query():
        if not hmac.compare_digest(request.headers.get('X-Studio-Reader-Token','').encode(),token.encode()):
            return jsonify(success=False),403
        if not slot.acquire(blocking=False):
            return jsonify(success=False),429
        try:
            data = request.get_json(silent=True)
            run,node,_ = validate_request(dict(run_id=data['run_id'],node_id=data['node_id'],page=1))
            from server import artifact_root
            with artifact_lock(audits,str(UUID(data['version']))), artifact_root(root,storage,run,node) as work:
                schema, groups, count = build_output_index(str(work),run,node)
                if count != data['row_count']:
                    return jsonify(success=False),409
                result = analyze(schema,groups,count,data['spec'])
                return jsonify(success=True,schema=schema,data=result)
        except (TooWide,duckdb.OutOfMemoryException,duckdb.InterruptException):
            return jsonify(success=False),422
        except (ValueError,KeyError,TypeError,OverflowError,duckdb.ConversionException):
            return jsonify(success=False),400
        except Exception as exc:
            logging.error('Analyze failed (%s)',type(exc).__name__)
            return jsonify(success=False),503
        finally:
            slot.release()


def local_app():
    from health_duplicates import local_app as health_app
    app = health_app()
    if os.getenv('STUDIO_ANALYZE')=='YES_LOCAL_ONLY':
        register(app, '/var/lib/coreanalytics/parquet','/var/lib/coreanalytics/audit',
                 Path('/run/secrets/parquet_reader_secret').read_text().strip())
    return app
