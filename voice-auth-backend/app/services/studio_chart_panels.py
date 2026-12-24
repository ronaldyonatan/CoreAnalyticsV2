"""Validation for configurable multi-measure and distinct-profile chart definitions."""
import re


def validate_panel(spec):
    kind = spec['chart_type']
    panel = spec.get('panel')
    if kind not in ('calendar_combo', 'profile_mix', 'pie', 'donut') or (
            kind in ('pie', 'donut') and 'panel' not in spec):
        return 'panel' not in spec
    if (spec['dataset_kind'] not in ('PARQUET', 'STORED') or not isinstance(panel, dict)
            or panel.get('type') != kind or spec.get('series') or spec.get('measure')
            or spec['aggregation'] != 'count' or spec.get('limit') != 250):
        return False

    def fields(obj, names, optional=()):
        return isinstance(obj, dict) and set(obj) == set(names) and all(
            isinstance(v, str) and len(v) <= (512 if k in ('values', 'other') else 128)
            and (v.strip() or k in optional) and '\0' not in v
            and (not k.startswith('color') or re.fullmatch('#[a-fA-F0-9]{6}', v))
            for k, v in obj.items())

    if kind in ('pie', 'donut'):
        if set(panel) != {'type', 'metrics', 'colors'}:
            return False
        metrics, colors = panel['metrics'], panel['colors']
        if (not isinstance(metrics, list) or not 1 <= len(metrics) <= 8
                or not isinstance(colors, list) or len(colors) > 32
                or not all(fields(c, ('label', 'color')) for c in colors)
                or len({c['label'] for c in colors}) != len(colors)):
            return False
        for m in metrics:
            if not fields(m, ('label', 'aggregate', 'field', 'scope', 'match', 'values'),
                          ('field', 'scope', 'match', 'values')):
                return False
            if (m['aggregate'] not in ('sum', 'distinct', 'count')
                    or (m['aggregate'] != 'count' and not m['field'].strip())
                    or (m['scope'] and m['aggregate'] != 'distinct')
                    or bool(m['match']) != bool(m['values'].strip())
                    or (m['match'] and not 1 <= sum(bool(v.strip()) for v in m['values'].split(',')) <= 128)):
                return False
        return True
    if kind == 'calendar_combo':
        return (set(panel) == {'type', 'bars', 'line', 'divisor', 'period', 'unit', 'summary'}
                and fields(panel['line'], ('field', 'label', 'color'))
                and type(panel['divisor']) is int and 1 <= panel['divisor'] <= 1_000_000_000
                and fields({k: panel[k] for k in ('period', 'unit', 'summary')},
                           ('period', 'unit', 'summary'), ('period', 'unit', 'summary'))
                and (not panel['period'] or re.fullmatch('[1-9][0-9]{3}-(0[1-9]|1[0-2])', panel['period']))
                and isinstance(panel['bars'], list) and len(panel['bars']) == 2
                and all(fields(bar, ('field', 'label', 'color', 'match', 'values'), ('match', 'values'))
                        and bool(bar['match']) == bool(bar['values'].strip())
                        and (not bar['match'] or any(v.strip() for v in bar['values'].split(',')))
                        for bar in panel['bars']))
    if set(panel) != {'type', 'key', 'scope', 'breaks', 'subtitle', 'unit', 'distribution', 'groups'}:
        return False
    strings = ('key', 'scope', 'breaks', 'subtitle', 'unit', 'distribution')
    if not fields({k: panel[k] for k in strings}, strings, ('scope', 'subtitle', 'unit')):
        return False
    if not re.fullmatch(r'-?[0-9]{1,9}(,\s*-?[0-9]{1,9}){2}', panel['breaks']):
        return False
    limits = list(map(int, panel['breaks'].split(',')))
    groups = panel['groups']
    if limits != sorted(set(limits)) or not isinstance(groups, list) or not 1 <= len(groups) <= 6:
        return False
    for g in groups:
        if not isinstance(g, dict):
            return False
        if 'top' in g:
            if (set(g) != {'field','label','top'} or type(g['top']) is not int or not 1 <= g['top'] <= 8
                    or not fields({k:g[k] for k in ('field','label')}, ('field','label'))):
                return False
        elif 'categories' in g:
            if (set(g) != {'field','label','categories'} or not isinstance(g['categories'], list)
                    or not 1 <= len(g['categories']) <= 8
                    or not fields({k:g[k] for k in ('field','label')}, ('field','label'))):
                return False
            seen, names = set(), set()
            for item in g['categories']:
                if not fields(item, ('label','color','values')):
                    return False
                values = {v.strip().lower() for v in item['values'].split(',') if v.strip()}
                if not 1 <= len(values) <= 128 or seen & values or item['label'] in names:
                    return False
                seen.update(values)
                names.add(item['label'])
        elif not (fields(g, ('field','label','values','other','first','second','shortA','shortB','colorA','colorB'), ('other',))
                  and any(v.strip() for v in g['values'].split(','))
                  and not ({v.strip().lower() for v in g['values'].split(',') if v.strip()} &
                           {v.strip().lower() for v in g['other'].split(',') if v.strip()})):
            return False
    return True
