"""Validation for server-resolved, feature-flagged dataset row access.

The trusted metadata gateway must resolve user and active-group membership. This
module does not accept browser-supplied policies and does not grant access to a
dataset by itself. Unsupported or malformed protected policies fail closed.
"""
from dataclasses import dataclass
import json
import re
import uuid


class RowAccessPolicyError(ValueError):
    pass


@dataclass(frozen=True)
class RowRestriction:
    protected: bool
    column: str | None = None
    allowed_values: tuple[str, ...] = ()

    @property
    def denies_all(self):
        return self.protected and not self.allowed_values


def validate_policy_spec(payload):
    """Validate a proposed rule set; persistence and authorization are separate."""
    if not isinstance(payload, dict) or set(payload) != {'column', 'grants'}:
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    column, grants = payload['column'], payload['grants']
    if not isinstance(column, str) or not column.strip() or len(column) > 128 or '\x00' in column:
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_INVALID')
    if not isinstance(grants, list) or len(grants) > 1000:
        raise RowAccessPolicyError('ROW_ACCESS_VALUES_INVALID')
    normalized, seen, count = [], set(), 0
    for grant in grants:
        if not isinstance(grant, dict) or set(grant) != {'principal_type', 'principal_id', 'values'}:
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
        principal_type = grant['principal_type']
        if principal_type not in ('USER', 'GROUP'):
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
        try:
            principal_id = str(uuid.UUID(str(grant['principal_id'])))
        except (ValueError, TypeError, AttributeError):
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID') from None
        key=(principal_type,principal_id)
        if key in seen:
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
        seen.add(key)
        values=grant['values']
        if not isinstance(values,list) or not values or any(not isinstance(v,str) or not v or len(v)>256 or '\x00' in v for v in values):
            raise RowAccessPolicyError('ROW_ACCESS_VALUES_INVALID')
        values=list(dict.fromkeys(values)); count += len(values)
        if count > 1000:
            raise RowAccessPolicyError('ROW_ACCESS_VALUES_INVALID')
        normalized.append({'principal_type':principal_type,'principal_id':principal_id,'values':values})
    return {'column':column,'grants':normalized}


def parse_resolved_policy(payload):
    """Validate the *resolved* policy returned by the trusted gateway.

    Values from all matching user and group grants are already unioned by the
    gateway. No matching configuration is returned as protected=false by the
    gateway; existing object access checks still apply. An explicit protected
    policy with no values continues to deny rows defensively.
    """
    if not isinstance(payload, dict) or type(payload.get('protected')) is not bool:
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    if not payload['protected']:
        if set(payload) != {'protected'}:
            raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
        return RowRestriction(False)
    if set(payload) != {'protected', 'column', 'values'}:
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    column, values = payload['column'], payload['values']
    if not isinstance(column, str) or not column.strip() or len(column) > 128 or '\x00' in column:
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_INVALID')
    if not isinstance(values, list) or len(values) > 1000:
        raise RowAccessPolicyError('ROW_ACCESS_VALUES_INVALID')
    if any(not isinstance(value, str) or not value or len(value) > 256 or '\x00' in value for value in values):
        raise RowAccessPolicyError('ROW_ACCESS_VALUES_INVALID')
    return RowRestriction(True, column, tuple(dict.fromkeys(values)))


def sql_predicate(restriction, allowed_columns, dialect):
    """Build a mandatory parameterized predicate for a server-owned query.

    The caller must combine it with all other predicates using AND, before
    aggregation or pagination. This helper must never authorize an object.
    """
    if not isinstance(restriction, RowRestriction) or dialect not in ('sqlserver', 'postgresql'):
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    if not restriction.protected:
        return None, ()
    if not isinstance(allowed_columns, (list, tuple, set)) or restriction.column not in allowed_columns:
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_UNAVAILABLE')
    if restriction.denies_all:
        return '1=0', ()
    column = restriction.column
    quoted = ('[' + column.replace(']', ']]') + ']') if dialect == 'sqlserver' else ('"' + column.replace('"', '""') + '"')
    if dialect == 'sqlserver':
        # SQL Server pads trailing spaces for equality, even with BIN2. Match
        # both binary value and byte length, and use a single JSON parameter.
        expression = 'CONVERT(nvarchar(max),' + quoted + ')'
        clause = ('EXISTS (SELECT 1 FROM OPENJSON(?) AS rls WHERE rls.[type]=1 AND '
                  + expression + ' COLLATE Latin1_General_100_BIN2=rls.[value] COLLATE Latin1_General_100_BIN2 AND '
                  + 'DATALENGTH(' + expression + ')=DATALENGTH(rls.[value]))')
        return clause, (json.dumps(restriction.allowed_values, ensure_ascii=True, separators=(',', ':')),)
    return 'CAST(' + quoted + ' AS text) COLLATE "C" IN (' + ','.join(['%s'] * len(restriction.allowed_values)) + ')', restriction.allowed_values


def reader_policy(restriction, allowed_columns):
    """Produce the trusted-reader policy, preserving deny-all as an empty list."""
    if not isinstance(restriction, RowRestriction):
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    if not restriction.protected:
        return None
    if not isinstance(allowed_columns, (list, tuple, set)) or restriction.column not in allowed_columns:
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_UNAVAILABLE')
    return {'column':restriction.column, 'values':list(restriction.allowed_values)}


def text_column_predicate(restriction, columns, dialect):
    """Use only character columns until cross-engine type semantics are reviewed."""
    if not isinstance(restriction, RowRestriction):
        raise RowAccessPolicyError('ROW_ACCESS_POLICY_INVALID')
    if not restriction.protected:
        return None, ()
    if not isinstance(columns, list):
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_UNAVAILABLE')
    column = next((item for item in columns if isinstance(item,dict) and item.get('name') == restriction.column), None)
    if not column or not isinstance(column.get('type'), str):
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_UNAVAILABLE')
    # Fixed-width CHAR pads or trims differently across engines; refuse it
    # until equivalent comparisons have been demonstrated end-to-end.
    pattern = r'^(?:n?varchar|n?text)(?:\b|\()' if dialect == 'sqlserver' else r'^(?:text|character varying|varchar)(?:\b|\()'
    if dialect not in ('sqlserver','postgresql') or not re.match(pattern, column['type'].strip().lower()):
        raise RowAccessPolicyError('ROW_ACCESS_COLUMN_TYPE_UNSUPPORTED')
    return sql_predicate(restriction, [column['name']], dialect)
