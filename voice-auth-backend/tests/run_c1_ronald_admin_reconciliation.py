"""Read-only, fail-closed audit of ronald/ADMIN in C1 Clean Staging.

Does not grant privileges, activate users, or touch production/BEAM.
"""
from __future__ import annotations

import argparse
import getpass
import json

DB = 'coreanalytics_c1_migration_test'
EXPECTED = {'user_account': 9, 'user_group': 4, 'menu': 11,
            'user_group_member': 4, 'group_menu_access': 19}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=5433)
    ap.add_argument('--user', default='postgres')
    args = ap.parse_args()
    if (args.host, args.port, args.user) != ('127.0.0.1', 5433, 'postgres'):
        ap.error('STOP: only exact 127.0.0.1:5433 and postgres staging admin allowed')

    import psycopg
    from psycopg.rows import dict_row
    password = getpass.getpass('PostgreSQL CLEAN STAGING admin password: ')
    with psycopg.connect(host=args.host, port=args.port, dbname=DB, user=args.user,
                         password=password, connect_timeout=5, row_factory=dict_row,
                         options='-c default_transaction_read_only=on -c statement_timeout=10000') as conn:
        with conn.cursor() as c:
            c.execute('BEGIN READ ONLY')
            identity = c.execute('SELECT current_database() AS db, current_user AS role').fetchone()
            if identity != {'db': DB, 'role': 'postgres'}:
                raise SystemExit('STOP_WRONG_DATABASE_OR_ROLE')
            counts = {}
            for table in EXPECTED:
                # table names are hardcoded above, not supplied by the caller
                counts[table] = c.execute('SELECT count(*) AS n FROM ca_identity.' + table).fetchone()['n']
            if counts != EXPECTED:
                raise SystemExit('STOP_BASELINE_MISMATCH ' + json.dumps(counts))
            users = c.execute('''SELECT user_id::text AS id, username, is_active,
                     is_locked, password_hash IS NOT NULL AS has_password_hash
                     FROM ca_identity.user_account WHERE lower(btrim(username))='ronald' ''').fetchall()
            groups = c.execute('''SELECT group_id::text AS id, group_code, is_active
                     FROM ca_identity.user_group WHERE upper(btrim(group_code))='ADMIN' ''').fetchall()
            admin_members = []
            ronald_groups = []
            permissions = []
            if len(groups) == 1:
                admin_members = c.execute('''SELECT u.username, u.is_active
                    FROM ca_identity.user_group_member gm
                    JOIN ca_identity.user_account u ON u.user_id=gm.user_id
                    WHERE gm.group_id=%s::uuid ORDER BY lower(u.username)''', (groups[0]['id'],)).fetchall()
            if len(users) == 1:
                ronald_groups = c.execute('''SELECT g.group_code, g.is_active
                    FROM ca_identity.user_group_member gm
                    JOIN ca_identity.user_group g ON g.group_id=gm.group_id
                    WHERE gm.user_id=%s::uuid ORDER BY g.group_code''', (users[0]['id'],)).fetchall()
                permissions = c.execute('''SELECT m.menu_code, m.is_active AS menu_active,
                    EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                      JOIN ca_identity.user_group g ON g.group_id=a.group_id AND g.is_active
                      JOIN ca_identity.user_group_member gm ON gm.group_id=g.group_id
                      WHERE gm.user_id=%s::uuid AND a.menu_id=m.menu_id AND a.can_view) AS group_can_view,
                    EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                      JOIN ca_identity.user_group g ON g.group_id=a.group_id AND g.is_active
                      JOIN ca_identity.user_group_member gm ON gm.group_id=g.group_id
                      WHERE gm.user_id=%s::uuid AND a.menu_id=m.menu_id AND a.can_create) AS group_can_create,
                    EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                      JOIN ca_identity.user_group g ON g.group_id=a.group_id AND g.is_active
                      JOIN ca_identity.user_group_member gm ON gm.group_id=g.group_id
                      WHERE gm.user_id=%s::uuid AND a.menu_id=m.menu_id AND a.can_edit) AS group_can_edit,
                    EXISTS (SELECT 1 FROM ca_identity.group_menu_access a
                      JOIN ca_identity.user_group g ON g.group_id=a.group_id AND g.is_active
                      JOIN ca_identity.user_group_member gm ON gm.group_id=g.group_id
                      WHERE gm.user_id=%s::uuid AND a.menu_id=m.menu_id AND a.can_delete) AS group_can_delete
                    FROM ca_identity.menu m ORDER BY m.menu_code''', (users[0]['id'],)*4).fetchall()
            all_menus = c.execute('SELECT count(*) AS n, count(*) FILTER (WHERE is_active) AS active FROM ca_identity.menu').fetchone()
            conn.rollback()
    result = {
        'status': 'PASS_C1_RONALD_ADMIN_RECONCILIATION_READ_ONLY',
        'database': DB,
        'baseline_counts': counts,
        'ronald_matches': len(users),
        'ronald': {k: v for k, v in users[0].items() if k != 'id'} if len(users) == 1 else None,
        'admin_group_matches': len(groups),
        'admin_group': {k: v for k, v in groups[0].items() if k != 'id'} if len(groups) == 1 else None,
        'admin_member_usernames': [m['username'] for m in admin_members],
        'ronald_group_memberships': ronald_groups,
        'menu_counts': all_menus,
        'ronald_existing_permissions': permissions,
        'safe_to_grant_admin_group_without_affecting_others': len(groups) == 1 and all(m['username'].casefold() == 'ronald' for m in admin_members),
        'full_admin_confirmed': False,
        'writes': False,
        'production_modified': False,
        'cutover_allowed': False,
        'next_gate': 'Review ADMIN membership and menu grants; then prepare a targeted staged change with rollback',
    }
    print(json.dumps(result, indent=2, default=str))


if __name__ == '__main__':
    main()
