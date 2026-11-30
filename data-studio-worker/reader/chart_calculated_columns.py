"""Compile a bounded SQL scalar expression using only known columns and safe tokens."""
import re

TOKEN = re.compile(
    r"(?P<space>\s+)|(?P<literal>'(?:[^']|'')*')|"
    r'(?P<identifier>"(?:[^"]|"")*"|`(?:[^`]|``)*`)|'
    r'(?P<number>(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?)|'
    r'(?P<word>[A-Za-z_][A-Za-z_0-9]*)|(?P<operator><=|>=|<>|!=|\|\||[()%,+*/=<>-])'
)
WORDS = frozenset('CASE WHEN THEN ELSE END AND OR NOT IS NULL TRUE FALSE IN LIKE BETWEEN AS VARCHAR DOUBLE BIGINT BOOLEAN DATE TIMESTAMP DECIMAL INTEGER'.split())
FUNCTIONS = frozenset('ABS CEIL FLOOR ROUND NULLIF COALESCE LOWER UPPER TRIM LENGTH CONCAT REPLACE SUBSTRING CAST TRY_CAST YEAR MONTH DAY'.split())


def identifier(name):
    return '"' + name.replace('"', '""') + '"'


def compile_expression(expression, columns):
    if not isinstance(expression, str) or not 1 <= len(expression) <= 1500:
        raise ValueError('CHART_CUSTOM_SQL_INVALID')
    names = {name.casefold(): name for name in columns}
    parts, offset = [], 0
    while offset < len(expression):
        match = TOKEN.match(expression, offset)
        if not match:
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        offset = match.end()
        if match.lastgroup != 'space':
            parts.append((match.lastgroup, match.group()))
    if not parts or len(parts) > 256:
        raise ValueError('CHART_CUSTOM_SQL_INVALID')

    result, depth = [], 0
    for index, (kind, token) in enumerate(parts):
        if kind == 'word':
            word = token.upper()
            call = index + 1 < len(parts) and parts[index + 1] == ('operator', '(')
            if (call and word in FUNCTIONS) or word in WORDS:
                result.append(word)
                continue
            if not call and token.casefold() in names:
                result.append(identifier(names[token.casefold()]))
                continue
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        if kind == 'identifier':
            quote = token[0]
            name = token[1:-1].replace(quote * 2, quote)
            if name not in columns:
                raise ValueError('CHART_CUSTOM_SQL_INVALID')
            result.append(identifier(name))
            continue
        if token == '(':
            depth += 1
        elif token == ')':
            depth -= 1
        elif token == ',' and depth == 0:
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        if not 0 <= depth <= 24:
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        result.append(token)
    if depth:
        raise ValueError('CHART_CUSTOM_SQL_INVALID')
    return ' '.join(result)


def calculated_projection(definitions, columns):
    if not isinstance(definitions, list) or len(definitions) > 8:
        raise ValueError('CHART_CUSTOM_SQL_INVALID')
    seen = {name.casefold() for name in columns}
    projections, types = [], {}
    for definition in definitions:
        if not isinstance(definition, dict) or set(definition) != {'name', 'sql', 'type'}:
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        name = definition['name']
        if (not isinstance(name, str) or not 1 <= len(name) <= 64 or not name.strip()
                or any(ord(character) < 32 for character in name) or name.casefold() in seen
                or definition['type'] not in ('text', 'number')):
            raise ValueError('CHART_CUSTOM_SQL_INVALID')
        seen.add(name.casefold())
        expression = compile_expression(definition['sql'], columns)
        target = 'DOUBLE' if definition['type'] == 'number' else 'VARCHAR'
        projections.append(f'CAST(({expression}) AS {target}) AS {identifier(name)}')
        types[name] = target
    return projections, types
