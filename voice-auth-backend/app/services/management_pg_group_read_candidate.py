"""Isolated C1 Group READ adapter. Database from explicit local C1 test allowlist ONLY.

Never used without explicit test flag and server-verified PG identity.
No BEAM fallback; no production identity connection. All DB connections READ ONLY.
"""
from __future__ import annotations

import os
import re
from contextlib import contextmanager
from math import ceil
from uuid import UUID

from app.services.management_pg_group_candidate import _candidate_enabled, GroupCandidateDisabled

_ALLOWED_DBS = frozenset(('coreanalytics_c1_test', 'coreanalytics_c1_migration_test'))

def _target_database():
    target = os.getenv('CORE_C1_GROUP_PG_DATABASE')
    if target not in _ALLOWED_DBS:
        raise GroupCandidateDisabled('C1_GROUP_WRONG_DATABASE')
    return target
_NOW = "(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')"


def _uuid(value):
    try:
        return str(UUID(str(value)))
    except (ValueError, AttributeError, TypeError):
        return None


@contextmanager
def _read_conn():
    if not _candidate_enabled():
        raise GroupCandidateDisabled('C1_GROUP_CANDIDATE_DISABLED')
    target_db = _target_database()
    import psycopg
    from psycopg.rows import dict_row
    with psycopg.connect(
        host=os.environ['CORE_C1_GROUP_PG_HOST'],
        port=int(os.getenv('CORE_C1_GROUP_PG_PORT', '5432')),
        dbname=target_db, user=os.environ['CORE_C1_GROUP_PG_USER'],
        password=os.environ['CORE_C1_GROUP_PG_PASSWORD'],
        row_factory=dict_row, connect_timeout=5,
        options='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=3000',
    ) as c:
        row = c.execute('''SELECT current_database() AS db,
                               current_setting('transaction_read_only') AS ro,
                               (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser''').fetchone()
        if row['db'] != target_db or row['ro'] != 'on' or row['superuser'] is not False:
            raise GroupCandidateDisabled('C1_GROUP_READ_CONNECTION_INVALID')
        yield c


def _allowed(c, actor_id, session_id):
    actor, sid = _uuid(actor_id), _uuid(session_id)
    if not actor or not sid:
        return False
    return bool(c.execute(f'''SELECT EXISTS (
        SELECT 1 FROM ca_identity.user_account u
        JOIN ca_identity.user_session s ON s.user_id=u.user_id
        JOIN ca_identity.user_group_member gm ON gm.user_id=u.user_id
        JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
        JOIN ca_identity.group_menu_access ga ON ga.group_id=g.group_id AND ga.can_view
        JOIN ca_identity.menu m ON m.menu_id=ga.menu_id AND m.is_active
        WHERE u.user_id=%s::uuid AND s.session_id=%s::uuid
          AND u.is_active AND NOT u.is_locked AND s.auth_method='PASSWORD'
          AND s.revoked_at IS NULL AND s.expires_at > {_NOW}
          AND m.menu_code='GROUP_MANAGEMENT'
    ) AS permitted''', (actor, sid)).fetchone()['permitted'])


def can_read_group_management(actor_id, session_id):
    """Auth recheck immediately before the GET. Authorization is fail-closed."""
    with _read_conn() as c:
        return _allowed(c, actor_id, session_id)


def _rows(c, sql, params=()):
    return list(c.execute(sql, params).fetchall())


def _wrap(rows):
    return {'data': rows}


class GroupPgReadCandidate:
    def __init__(self, actor_id, session_id):
        self.actor_id = actor_id
        self.session_id = session_id

    @contextmanager
    def _authorized_conn(self):
        with _read_conn() as c:
            if not _allowed(c, self.actor_id, self.session_id):
                raise PermissionError('GROUP_MANAGEMENT_READ_DENIED')
            yield c

    def list_groups(self, *, page=1, page_size=20, search='', status='all'):
        if not isinstance(page, int) or not isinstance(page_size, int) or page < 1 or page_size < 1 or page_size > 200:
            raise ValueError('INVALID_PAGINATION')
        if status not in ('all', 'active', 'inactive'):
            raise ValueError('INVALID_STATUS_FILTER')
        search = str(search or '')
        with self._authorized_conn() as c:
            summary = c.execute('''SELECT count(*)::int AS total,
                count(*) FILTER (WHERE is_active)::int AS active,
                count(*) FILTER (WHERE NOT is_active)::int AS inactive
                FROM ca_identity.user_group''').fetchone()
            like = '%' + search + '%'
            where = '''WHERE (%s='' OR g.group_code ILIKE %s OR g.group_name ILIKE %s
                OR coalesce(g.description,'') ILIKE %s)
                AND (%s='all' OR (%s='active' AND g.is_active)
                                   OR (%s='inactive' AND NOT g.is_active))'''
            params = (search, like, like, like, status, status, status)
            total = c.execute('SELECT count(*)::int AS n FROM ca_identity.user_group g ' + where, params).fetchone()['n']
            data = _rows(c, '''SELECT g.group_id::text AS group_id, g.group_code,
                g.group_name, g.description, g.is_active, g.created_at, g.updated_at,
                (SELECT count(*)::int FROM ca_identity.user_group_member x
                    WHERE x.group_id=g.group_id) AS user_count,
                (SELECT count(*)::int FROM ca_identity.group_menu_access x
                    WHERE x.group_id=g.group_id AND x.can_view) AS menu_count
                FROM ca_identity.user_group g ''' + where + '''
                ORDER BY lower(g.group_name), g.group_id LIMIT %s OFFSET %s''',
                (*params, page_size, (page-1)*page_size))
            metadata = dict(page=page, page_size=page_size, total_items=total,
                total_pages=ceil(total / page_size) if total else 0,
                summary_total_groups=summary['total'], summary_active_groups=summary['active'],
                summary_inactive_groups=summary['inactive'])
            return _wrap([dict(metadata, **row) for row in data] or [metadata])

    def get_group(self, group_id):
        gid = _uuid(group_id)
        with self._authorized_conn() as c:
            row = c.execute('''SELECT g.group_id::text AS group_id, g.group_code,
                g.group_name, g.description, g.is_active, g.created_at, g.updated_at,
                (SELECT count(*)::int FROM ca_identity.user_group_member x
                    WHERE x.group_id=g.group_id) AS user_count,
                (SELECT count(*)::int FROM ca_identity.group_menu_access x
                    WHERE x.group_id=g.group_id AND x.can_view) AS menu_count
                FROM ca_identity.user_group g WHERE g.group_id=%s::uuid''', (gid,)).fetchone() if gid else None
            return _wrap([row] if row else [{'success': False, 'code': 'GROUP_NOT_FOUND'}])

    def get_group_menus(self, group_id):
        gid = _uuid(group_id)
        with self._authorized_conn() as c:
            group = c.execute('''SELECT group_id::text AS group_id, group_code, group_name
                FROM ca_identity.user_group WHERE group_id=%s::uuid''', (gid,)).fetchone() if gid else None
            if not group:
                return _wrap([{'success': False, 'code': 'GROUP_NOT_FOUND'}])
            rows = _rows(c, '''SELECT m.menu_id::text AS menu_id, m.menu_code, m.menu_name,
                m.parent_menu_id::text AS parent_menu_id, p.menu_code AS parent_menu_code,
                p.menu_name AS parent_menu_name, m.route_key, m.icon_key, m.sort_order,
                EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                    WHERE a.group_id=%s::uuid AND a.menu_id=m.menu_id AND a.can_view) AS can_view
                FROM ca_identity.menu m LEFT JOIN ca_identity.menu p ON p.menu_id=m.parent_menu_id
                ORDER BY m.sort_order, m.menu_code, m.menu_id''', (gid,))
            return _wrap([dict(group, **row) for row in rows] or [group])
