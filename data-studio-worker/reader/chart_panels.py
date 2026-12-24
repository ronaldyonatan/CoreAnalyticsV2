"""Compile bounded chart panels over the reader's already authorized, filtered relation."""
import re


def profile_filter(column, operator, raw, params):
    """Match the profile panel's original buckets, including the fallback for NULL."""
    if operator in ('profile_set','profile_exclude'):
        import json
        items = json.loads(raw) if len(raw)<=4096 else None
        if not isinstance(items,list) or not 1<=len(items)<=8 or not all(x is None or isinstance(x,str) and len(x)<=256 for x in items):
            raise ValueError('CHART_FILTER_INVALID')
        params.extend(items)
        expr = '(' + ' OR '.join(f'CAST({column} AS VARCHAR) IS NOT DISTINCT FROM ?' for _ in items) + ')'
        expr = 'NOT ' + expr if operator=='profile_exclude' else expr
        return expr
    if not isinstance(raw, str) or len(raw) > 512 or '\0' in raw:
        raise ValueError('CHART_FILTER_INVALID')
    if operator == 'profile_band':
        if not re.fullmatch(r'[0-3]:-?[0-9]{1,9}(,\s*-?[0-9]{1,9}){2}', raw):
            raise ValueError('CHART_FILTER_INVALID')
        edges = list(map(int, raw[2:].split(',')))
        if sorted(set(edges)) != edges:
            raise ValueError('CHART_FILTER_INVALID')
        params.extend([*edges, int(raw[0])])
        return 'CASE ' + ' '.join(f'WHEN coalesce({column},0) < ? THEN {i}' for i in range(3)) + ' ELSE 3 END = ?'
    values = [v.strip().lower() for v in raw.split(',') if v.strip()]
    if operator not in ('profile_in', 'profile_rest') or not 1 <= len(values) <= 128:
        raise ValueError('CHART_FILTER_INVALID')
    params.extend(values)
    test = f'lower(trim(CAST({column} AS VARCHAR))) IN (' + ','.join('?' for _ in values) + ')'
    return f'({test}) IS NOT TRUE' if operator == 'profile_rest' else test


def panel_query(spec, cols, quote, prefix, table, where, params, numeric):
    panel = spec['panel']
    if not isinstance(panel, dict) or panel.get('type') != spec['chart_type']:
        raise ValueError('CHART_PANEL_INVALID')
    sql = prefix.rstrip() + (', ' if prefix else 'WITH ')
    sql += 'filtered AS (SELECT * FROM ' + table
    if where:
        sql += ' WHERE ' + ' AND '.join(where)
    sql += '), '

    def number(field):
        column = quote(field)
        if not cols[field].startswith(tuple(numeric)):
            raise ValueError('CHART_MEASURE_NOT_NUMERIC')
        return column

    def matches(column, raw, normalize=False):
        values = [v.strip() for v in raw.split(',') if v.strip()]
        if not 1 <= len(values) <= 128:
            raise ValueError('CHART_PANEL_INVALID')
        params.extend(v.lower() if normalize else v for v in values)
        return column + ' IN (' + ','.join('?' for _ in values) + ')'

    if panel['type'] in ('pie', 'donut'):
        metrics = panel.get('metrics')
        if not isinstance(metrics, list) or not 1 <= len(metrics) <= 8:
            raise ValueError('CHART_PANEL_INVALID')
        exprs, pairs = [], []
        for i, metric in enumerate(metrics):
            conditions = []
            if metric['aggregate'] == 'sum':
                expr = f"SUM({number(metric['field'])})"
            elif metric['aggregate'] == 'count':
                expr = 'COUNT(*)'
            elif metric['aggregate'] == 'distinct':
                key = quote(metric['field'])
                if metric['scope']:
                    conditions.append(f'{key} IS NOT NULL')
                    key = f"({quote(metric['scope'])}, {key})"
                expr = f'COUNT(DISTINCT {key})'
            else:
                raise ValueError('CHART_PANEL_INVALID')
            if metric['match']:
                conditions.append(matches('trim(CAST(' + quote(metric['match']) + ' AS VARCHAR))', metric['values']))
            if conditions:
                expr += ' FILTER (WHERE ' + ' AND '.join(conditions) + ')'
            exprs.append(f'coalesce({expr}, 0) AS m{i}')
            pairs.append(f"('m{i}', CAST(m{i} AS DOUBLE))")
        # Only the shared category and totals leave the reader. Metric labels are UI text.
        return sql + f"""totals AS (
            SELECT CAST({quote(spec['dimension'])} AS VARCHAR) AS category, {', '.join(exprs)}
            FROM filtered GROUP BY 1)
            SELECT category, name, amount FROM totals
            CROSS JOIN LATERAL (VALUES {', '.join(pairs)}) t(name,amount)
            ORDER BY 1, 2"""

    if panel['type'] == 'calendar_combo':
        date = quote(spec['dimension'])
        if not cols[spec['dimension']].startswith(('DATE', 'TIMESTAMP')) or len(panel['bars']) != 2:
            raise ValueError('CHART_PANEL_INVALID')
        if panel['period']:
            if not re.fullmatch(r'[1-9][0-9]{3}-(0[1-9]|1[0-2])', panel['period']):
                raise ValueError('CHART_PANEL_INVALID')
            params.append(panel['period'] + '-01')
            period = 'SELECT CAST(? AS DATE) AS first_day'
        else:
            period = f"SELECT date_trunc('month', max({date})) AS first_day FROM filtered"
        exprs = []
        for index, bar in enumerate(panel['bars']):
            val = number(bar['field'])
            if bar['match']:
                condition = matches('trim(CAST(' + quote(bar['match']) + ' AS VARCHAR))', bar['values'])
                val = f'CASE WHEN {condition} THEN {val} ELSE 0 END'
            exprs.append(f'SUM(coalesce({val},0)) AS bar{index}')
        line = number(panel['line']['field'])
        if spec.get('properties', {}).get('calendarGrain') == 'month':
            # Derive the year from the selected period, retaining policy and chart filters.
            return sql + f"""period AS ({period}),
                monthly AS (SELECT strftime({date}, '%Y-%m') AS month_key, {', '.join(exprs)},
                        SUM(coalesce({line},0)) AS line_value
                    FROM filtered CROSS JOIN period
                    WHERE {date} >= date_trunc('year',period.first_day)
                      AND {date} < date_trunc('year',period.first_day) + INTERVAL 1 YEAR GROUP BY 1)
                SELECT month_key, s, metric FROM monthly
                    CROSS JOIN LATERAL (VALUES ('bar0',bar0),('bar1',bar1),('line',line_value)) t(s,metric)
                UNION ALL
                SELECT strftime(first_day, '%Y-%m'), 'year', NULL FROM period WHERE first_day IS NOT NULL"""
        # Explicit date filters and row policy stay in filtered, including for the YTD average.
        sql += f"""period AS ({period}),
            daily AS (SELECT CAST({date} AS DATE) AS day_key, {', '.join(exprs)},
                    SUM(coalesce({line},0)) AS line_value
                FROM filtered CROSS JOIN period
                WHERE {date} >= date_trunc('year',period.first_day)
                  AND {date} < period.first_day + INTERVAL 1 MONTH GROUP BY 1)
            SELECT CAST(day_key AS VARCHAR), s, metric FROM daily CROSS JOIN period
                CROSS JOIN LATERAL (VALUES ('bar0',bar0),('bar1',bar1),('line',line_value)) t(s,metric)
                WHERE day_key >= first_day
            UNION ALL
            SELECT strftime(first_day, '%Y-%m'), 'ytd', (SELECT avg(line_value) FROM daily)
                FROM period WHERE first_day IS NOT NULL"""
        return sql
    if panel['type'] != 'profile_mix' or not 1 <= len(panel['groups']) <= 6:
        raise ValueError('CHART_PANEL_INVALID')
    identity = [quote(panel['key'])]
    if panel['scope']:
        identity.append(quote(panel['scope']))
    identity.append(number(spec['dimension']))
    tabs = panel['groups']
    if len(tabs) != 2 or any('top' in g or 'categories' in g for g in tabs):
        edges = list(map(int, panel['breaks'].split(',')))
        if len(edges) != 3 or sorted(set(edges)) != edges:
            raise ValueError('CHART_PANEL_INVALID')
        params.extend(edges)
        bucket = 'CASE ' + ' '.join(f'WHEN coalesce(k{len(identity)-1},0) < ? THEN {i}' for i in range(3)) + ' ELSE 3 END'
        dims = ', '.join(f'{expr} AS k{i}' for i,expr in enumerate(identity))
        fields = ', '.join(f"{quote(g['field'])} AS f{i}" for i,g in enumerate(tabs))
        keys = ', '.join(f'k{i}' for i in range(len(identity)))
        sql += f'base AS (SELECT {dims}, {fields} FROM filtered), bands AS (SELECT *, {bucket} AS band FROM base) '
        queries = []
        for i,g in enumerate(tabs):
            # Keep the original joint distinct key when adding automatic/custom tabs.
            extra = ''.join(f', f{j}' for j,other in enumerate(tabs)
                            if j != i and 'values' in g and 'values' in other)
            src = f'(SELECT DISTINCT {keys}, band, f{i} AS category{extra} FROM bands)'
            if 'top' in g:
                n = g['top']
                if type(n) is not int or not 1 <= n <= 8:
                    raise ValueError('CHART_PANEL_INVALID')
                queries.append(f"""SELECT band, CASE WHEN pos > {n} THEN '{i}*'
                    WHEN category IS NULL THEN '{i}~' ELSE '{i}:' || CAST(category AS VARCHAR) END AS tag, SUM(cnt)
                    FROM (SELECT *, dense_rank() OVER (ORDER BY total DESC,category ASC NULLS LAST) pos
                    FROM (SELECT band, category, count(*) cnt, sum(count(*)) OVER (PARTITION BY category) total
                          FROM {src} GROUP BY band, category)) GROUP BY 1,2""")
            else:
                value = 'lower(trim(CAST(category AS VARCHAR)))'
                if 'categories' in g:
                    if not 1 <= len(g['categories']) <= 8:
                        raise ValueError('CHART_PANEL_INVALID')
                    cases = ' '.join(f"WHEN {matches(value,c['values'],True)} THEN '{i}#{j}'" for j,c in enumerate(g['categories']))
                else:
                    first = matches(value,g['values'],True)
                    other = matches(value,g['other'],True) if g['other'].strip() else 'TRUE'
                    cases = f"WHEN {first} THEN '{i}a' WHEN {other} THEN '{i}b'"
                queries.append(f"SELECT band, CASE {cases} ELSE '{i}x' END AS tag, COUNT(*) FROM {src} GROUP BY 1,2")
        return sql + ' UNION ALL '.join(queries)
    identity.extend(quote(group['field']) for group in panel['groups'])
    # Deduplicate the original tuple before bucketization. No identifiers leave the reader.
    sql += 'distinct_rows AS (SELECT DISTINCT ' + ', '.join(
        f'{expr} AS k{i}' for i, expr in enumerate(identity)) + ' FROM filtered), '
    edges = list(map(int, panel['breaks'].split(',')))
    if len(edges) != 3 or sorted(set(edges)) != edges:
        raise ValueError('CHART_PANEL_INVALID')
    params.extend(edges)
    bucket = 'CASE ' + ' '.join(f'WHEN coalesce(k{len(identity)-3},0) < ? THEN {i}' for i in range(3)) + ' ELSE 3 END'
    groups = []
    for i, group in enumerate(panel['groups']):
        value = f'lower(trim(CAST(k{len(identity)-2+i} AS VARCHAR)))'
        first = matches(value, group['values'], True)
        other = matches(value, group['other'], True) if group['other'].strip() else 'TRUE'
        groups.append(f"CASE WHEN {first} THEN '{i}a' WHEN {other} THEN '{i}b' ELSE '{i}x' END AS g{i}")
    return sql + f"""segmented AS (SELECT {bucket} AS band, {', '.join(groups)} FROM distinct_rows)
            SELECT band, category, COUNT(*) FROM segmented
            CROSS JOIN LATERAL (VALUES (g0), (g1)) t(category) GROUP BY 1,2"""
