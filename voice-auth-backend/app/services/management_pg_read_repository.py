"""Local, opt-in, read-only PG implementation of the six management GET methods.
Produces the legacy Core API envelope consumed by management_api.py.
"""
from __future__ import annotations
import json
import os
from app.services.studio_pg_transport import postgres_transport
import re
from contextlib import contextmanager
from math import ceil

_UUID = re.compile(r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$')


def pg_management_reads_enabled():
    host = os.getenv('CORE_IDENTITY_PG_HOST', '')
    try:
        postgres_transport(os.environ, 'CORE_IDENTITY_PG', host)
    except RuntimeError:
        return False
    return (os.getenv('CORE_IDENTITY_PG_MANAGEMENT_READ_PROVIDER', '').lower() == 'postgres'
            and os.getenv('CORE_IDENTITY_PASSWORD_PROVIDER', '').lower() == 'postgres'
            and os.getenv('CORE_IDENTITY_PG_DATABASE', '') in ('coreanalytics', 'coreanalytics_c1_migration_test')
            and os.getenv('CORE_IDENTITY_PG_USER', '') == 'coreanalytics_app')


@contextmanager
def _conn():
    if not pg_management_reads_enabled():
        raise RuntimeError('PG management reads not enabled for local test')
    from app.services.core_pg_pool import connect as pg_connect
    from psycopg.rows import dict_row
    with pg_connect(
        host=os.environ['CORE_IDENTITY_PG_HOST'],
        **postgres_transport(os.environ, 'CORE_IDENTITY_PG', os.environ['CORE_IDENTITY_PG_HOST']),
        port=int(os.getenv('CORE_IDENTITY_PG_PORT', '5433')),
        dbname=os.environ['CORE_IDENTITY_PG_DATABASE'],
        user=os.environ['CORE_IDENTITY_PG_USER'],
        password=os.environ['CORE_IDENTITY_PG_PASSWORD'],
        options='-c default_transaction_read_only=on',
        row_factory=dict_row, connect_timeout=5,
    ) as conn:
        assert conn.execute('SHOW transaction_read_only').fetchone()['transaction_read_only'] == 'on'
        yield conn


def _one(c, q, args=()): return c.execute(q, args).fetchone()
def _all(c, q, args=()): return list(c.execute(q, args).fetchall())
def _ok(rows): return {'data': rows}
def _error(code): return _ok([{'success': False, 'code': code}])
def _id(s): return str(s) if _UUID.fullmatch(str(s or '')) else None


def _summary(c, table):
    return _one(c, f'''SELECT count(*)::int AS total,
      count(*) FILTER (WHERE is_active)::int AS active,
      count(*) FILTER (WHERE NOT is_active)::int AS inactive
      FROM ca_identity.{table}''')


def _pagination(c, table, alias, where, args, page, page_size):
    total = _one(c, f'SELECT count(*)::int AS n FROM ca_identity.{table} {alias} {where}', args)['n']
    return total, ceil(total / page_size) if total else 0


class ManagementPgReadAdapter:
    def list_users(self, *, page=1, page_size=20, search='', status='all'):
        with _conn() as c:
            sm = _summary(c, 'user_account')
            like = f'%{search}%'
            where = '''WHERE (%s = '' OR u.username ILIKE %s OR u.display_name ILIKE %s
              OR coalesce(u.email,'') ILIKE %s)
              AND (%s='all' OR (%s='active' AND u.is_active) OR (%s='inactive' AND NOT u.is_active))'''
            args = (search, like, like, like, status, status, status)
            total, pages = _pagination(c, 'user_account', 'u', where, args, page, page_size)
            rows = _all(c, '''SELECT u.user_id::text AS user_id, u.username, u.display_name, u.email,
              u.is_active, u.is_locked, u.failed_login_count, u.locked_at, u.lock_reason,
              u.last_failed_login_at, u.created_at, u.updated_at,
              v.voice_profile_id::text AS voice_profile_id,
              (v.voice_profile_id IS NOT NULL) AS voice_enrolled,
              (to_jsonb(v)->>'sample_count')::int AS voice_sample_count,
              (to_jsonb(v)->>'threshold')::float8 AS voice_threshold,
              to_jsonb(v)->>'model_name' AS voice_model_name,
              to_jsonb(v)->>'model_version' AS voice_model_version
              FROM ca_identity.user_account u
              LEFT JOIN LATERAL (
                SELECT * FROM ca_identity.voice_profile p
                WHERE p.user_id=u.user_id ORDER BY p.created_at DESC LIMIT 1
              ) v ON true ''' + where + '''
              ORDER BY lower(u.username), u.user_id LIMIT %s OFFSET %s''',
              (*args, page_size, (page-1)*page_size))
            vt = _one(c, 'SELECT count(DISTINCT user_id)::int AS n FROM ca_identity.voice_profile')['n']
            meta = dict(page=page, page_size=page_size, total_items=total, total_pages=pages,
                        summary_total_users=sm['total'], summary_active_users=sm['active'],
                        summary_inactive_users=sm['inactive'], summary_voice_enrolled=vt)
            return _ok([dict(meta, **row) for row in rows] or [meta])

    def get_user_groups(self, user_id):
        uid = _id(user_id)
        with _conn() as c:
            if not uid or not _one(c, 'SELECT 1 FROM ca_identity.user_account WHERE user_id=%s::uuid', (uid,)):
                return _error('USER_NOT_FOUND')
            return _ok(_all(c, '''SELECT g.group_id::text AS group_id, g.group_code,
              g.group_name, g.description, g.is_active,
              (gm.user_id IS NOT NULL) AS is_assigned
              FROM ca_identity.user_group g LEFT JOIN ca_identity.user_group_member gm
              ON gm.group_id=g.group_id AND gm.user_id=%s::uuid
              ORDER BY lower(g.group_name), g.group_id''', (uid,)))

    def get_user_access(self, user_id):
        uid = _id(user_id)
        with _conn() as c:
            if not uid or not _one(c, 'SELECT 1 FROM ca_identity.user_account WHERE user_id=%s::uuid', (uid,)):
                return _error('USER_NOT_FOUND')
            groups = _all(c, '''SELECT g.group_id::text AS group_id, g.group_code, g.group_name
              FROM ca_identity.user_group_member x JOIN ca_identity.user_group g
              ON g.group_id=x.group_id WHERE x.user_id=%s::uuid AND g.is_active
              ORDER BY g.group_code''', (uid,))
            menus = _all(c, '''SELECT DISTINCT m.menu_id::text AS menu_id, m.menu_code,
              m.menu_name, m.route_key, m.icon_key, m.sort_order,
              m.parent_menu_id::text AS parent_menu_id
              FROM ca_identity.user_group_member x
              JOIN ca_identity.user_group g ON g.group_id=x.group_id AND g.is_active
              JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id
              JOIN ca_identity.menu m ON m.menu_id=a.menu_id AND m.is_active
              WHERE x.user_id=%s::uuid
                AND coalesce((to_jsonb(a)->>'can_view')::boolean, true)
              ORDER BY sort_order, menu_code, menu_id''', (uid,))
            return _ok([{'user_id': uid, 'groups_json': json.dumps(groups),
                         'menus_json': json.dumps(menus)}])

    def list_groups(self, *, page=1, page_size=20, search='', status='all'):
        with _conn() as c:
            sm = _summary(c, 'user_group')
            like = f'%{search}%'
            where = '''WHERE (%s='' OR g.group_code ILIKE %s OR g.group_name ILIKE %s
              OR coalesce(g.description, '') ILIKE %s)
              AND (%s='all' OR (%s='active' AND g.is_active) OR (%s='inactive' AND NOT g.is_active))'''
            args = (search, like, like, like, status, status, status)
            total, pages = _pagination(c, 'user_group', 'g', where, args, page, page_size)
            rows = _all(c, '''SELECT g.group_id::text AS group_id, g.group_code, g.group_name,
              g.description, g.is_active, g.created_at, g.updated_at,
              (SELECT count(*)::int FROM ca_identity.user_group_member x WHERE x.group_id=g.group_id) AS user_count,
              (SELECT count(*)::int FROM ca_identity.group_menu_access x
                JOIN ca_identity.menu m USING(menu_id)
                WHERE x.group_id=g.group_id AND m.is_active AND nullif(btrim(m.route_key),'') IS NOT NULL
                AND coalesce((to_jsonb(x)->>'can_view')::boolean, true)) AS menu_count
              FROM ca_identity.user_group g ''' + where + '''
              ORDER BY lower(g.group_name), g.group_id LIMIT %s OFFSET %s''',
              (*args, page_size, (page-1)*page_size))
            meta = dict(page=page, page_size=page_size, total_items=total, total_pages=pages,
                        summary_total_groups=sm['total'], summary_active_groups=sm['active'],
                        summary_inactive_groups=sm['inactive'])
            return _ok([dict(meta, **row) for row in rows] or [meta])

    def get_group(self, group_id):
        gid = _id(group_id)
        with _conn() as c:
            row = _one(c, '''SELECT g.group_id::text AS group_id, g.group_code, g.group_name,
              g.description, g.is_active, g.created_at, g.updated_at,
              (SELECT count(*)::int FROM ca_identity.user_group_member x WHERE x.group_id=g.group_id) AS user_count,
              (SELECT count(*)::int FROM ca_identity.group_menu_access x
                JOIN ca_identity.menu m USING(menu_id)
                WHERE x.group_id=g.group_id AND m.is_active AND nullif(btrim(m.route_key),'') IS NOT NULL
                AND coalesce((to_jsonb(x)->>'can_view')::boolean, true)) AS menu_count
              FROM ca_identity.user_group g WHERE g.group_id=%s::uuid''', (gid,)) if gid else None
            return _ok([row]) if row else _error('GROUP_NOT_FOUND')

    def get_group_menus(self, group_id):
        gid = _id(group_id)
        with _conn() as c:
            group = _one(c, '''SELECT group_id::text, group_code, group_name
              FROM ca_identity.user_group WHERE group_id=%s::uuid''', (gid,)) if gid else None
            if not group:
                return _error('GROUP_NOT_FOUND')
            menus = _all(c, '''SELECT m.menu_id::text AS menu_id, m.menu_code, m.menu_name,
              m.parent_menu_id::text AS parent_menu_id, p.menu_code AS parent_menu_code,
              p.menu_name AS parent_menu_name, m.route_key, m.icon_key, m.sort_order,
              EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                WHERE a.group_id=%s::uuid AND a.menu_id=m.menu_id
                  AND coalesce((to_jsonb(a)->>'can_view')::boolean, true)) AS can_view
              FROM ca_identity.menu m LEFT JOIN ca_identity.menu p ON p.menu_id=m.parent_menu_id
              WHERE m.is_active
              ORDER BY m.sort_order, m.menu_code, m.menu_id''', (gid,))
            return _ok([dict(group, **row) for row in menus] or [group])


pg_management_reads = ManagementPgReadAdapter()
