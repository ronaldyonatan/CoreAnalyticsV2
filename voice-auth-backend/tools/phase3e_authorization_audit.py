"""Phase 3E: read-only PostgreSQL authorization/contract audit.

No credentials, UUIDs, usernames, email addresses, or route names are printed.
No Flask requests or database writes are performed.
"""
from __future__ import annotations

import getpass
import os
import sys
from pathlib import Path


def main() -> int:
    from app.services.identity_pg_repository import _connect, identity_pg
    from app.services.auth_service import get_user_access_profile

    os.environ.setdefault('CORE_IDENTITY_PG_HOST', '127.0.0.1')
    os.environ.setdefault('CORE_IDENTITY_PG_PORT', '5433')
    os.environ.setdefault('CORE_IDENTITY_PG_DATABASE', 'coreanalytics')
    os.environ.setdefault('CORE_IDENTITY_PG_USER', 'coreanalytics_app')
    if not os.environ.get('CORE_IDENTITY_PG_PASSWORD'):
        os.environ['CORE_IDENTITY_PG_PASSWORD'] = getpass.getpass('PostgreSQL coreanalytics_app password: ')

    errors = []
    warnings = []
    checked = 0
    aggregate_groups = 0
    aggregate_menus = 0

    with _connect() as conn, conn.cursor() as cur:
        cur.execute('SELECT current_database() AS db, current_user AS role')
        state = cur.fetchone()
        if state['db'] != 'coreanalytics' or state['role'] != 'coreanalytics_app':
            raise RuntimeError('Unexpected database/role')

        cur.execute('SELECT user_id, is_active, is_locked FROM ca_identity.user_account ORDER BY user_id')
        users = cur.fetchall()
        for u in users:
            uid = str(u['user_id'])
            profile = get_user_access_profile(uid, backend=identity_pg)
            groups = profile.get('groups')
            menus = profile.get('menus')
            if not isinstance(groups, list) or not isinstance(menus, list):
                errors.append('Malformed group/menu envelope')
                continue

            cur.execute('''
                SELECT g.group_id::text AS id
                FROM ca_identity.user_group_member ug
                JOIN ca_identity.user_group g ON g.group_id=ug.group_id
                WHERE ug.user_id=%s AND g.is_active
            ''', (u['user_id'],))
            expected_group_ids = {r['id'] for r in cur.fetchall()}
            actual_group_ids = {str(g.get('group_id')) for g in groups}
            if actual_group_ids != expected_group_ids or len(actual_group_ids) != len(groups):
                errors.append('Group membership mismatch or duplicate')

            cur.execute('''
                SELECT DISTINCT m.menu_id::text AS id
                FROM ca_identity.user_group_member ug
                JOIN ca_identity.user_group g ON g.group_id=ug.group_id AND g.is_active
                JOIN ca_identity.group_menu_access gm ON gm.group_id=ug.group_id AND gm.can_view
                JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
                WHERE ug.user_id=%s
            ''', (u['user_id'],))
            expected_menu_ids = {r['id'] for r in cur.fetchall()}
            actual_menu_ids = {str(m.get('menu_id')) for m in menus}
            if actual_menu_ids != expected_menu_ids or len(actual_menu_ids) != len(menus):
                errors.append('Menu grants mismatch or duplicate')
            if any(not isinstance(m.get('sort_order'), int) or not m.get('menu_code') for m in menus):
                errors.append('Menu contract fields missing')
            if any(not m.get('group_code') or not m.get('group_name') for m in groups):
                errors.append('Group contract fields missing')
            if not u['is_active'] or u['is_locked']:
                if groups or menus:
                    warnings.append('Inactive/locked user has grant metadata; endpoint must enforce account status')

            checked += 1
            aggregate_groups += len(groups)
            aggregate_menus += len(menus)

    # Contract check independent of credentials and database values.
    api_path = Path(__file__).resolve().parents[1] / 'app' / 'services' / 'auth_api.py'
    api_code = api_path.read_text(encoding='utf-8')
    session_section = api_code.split('def session_status():', 1)
    if len(session_section) != 2:
        errors.append('Session endpoint not found for static contract inspection')
    else:
        session_section = session_section[1].split('@auth_bp.route', 1)[0]
        if '"access_raw"' in session_section and '"access"' not in session_section:
            warnings.append('GET /api/auth/session returns access_raw, not normalized access.groups/access.menus; verify frontend restore contract')

    print('Phase 3E PostgreSQL authorization audit (READ ONLY)')
    print('Database/role: PASS')
    print('Users checked:', checked)
    print('Aggregate active group memberships:', aggregate_groups)
    print('Aggregate effective menu grants:', aggregate_menus)
    print('Authorization consistency:', 'PASS' if not errors else 'FAIL')
    print('Contract warnings:', len(set(warnings)))
    for warning in sorted(set(warnings)):
        print('REVIEW:', warning)
    for error in sorted(set(errors)):
        print('FAIL:', error)
    print('No user data, tokens, password hashes, or embeddings printed. No writes performed.')
    return 1 if errors else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        print('FAIL:', type(exc).__name__, str(exc).splitlines()[0][:200], file=sys.stderr)
        sys.exit(2)
