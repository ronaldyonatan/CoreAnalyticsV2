"""Static contract, plus opt-in local DB read test with --live.
No Flask, BEAM, or API mutation; no user records printed.
"""
import argparse
import ast
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROUTES = ROOT / 'app/routes/management_api.py'
REPO = ROOT / 'app/services/management_pg_read_repository.py'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--live', action='store_true')
    args = parser.parse_args()
    routes = ROUTES.read_text()
    repo = REPO.read_text()
    ast.parse(routes)
    ast.parse(repo)
    read_methods = ['list_users', 'get_user_groups', 'get_user_access',
                    'list_groups', 'get_group', 'get_group_menus']
    for method in read_methods:
        assert routes.count(f'_management_read_client().{method}(') == 1, method
        assert f'def {method}(' in repo, method
        print(f'PASS: GET {method} routed via provider')
    for method in ['register_user', 'save_user_groups', 'save_group_menus',
                   'create_group', 'update_group', 'set_group_status', 'set_user_status']:
        assert f'_management_read_client().{method}(' not in routes, method
    print('PASS: management mutations not routed through PG adapter')
    assert "default_transaction_read_only=on" in repo
    assert "coreanalytics_app" in repo
    print('PASS: PG connection forces read-only; local role restriction present')
    if not args.live:
        print('RESULT: PASS (static contract only; local DB not tested)')
        return
    from app.services.management_pg_read_repository import pg_management_reads, pg_management_reads_enabled
    if not pg_management_reads_enabled():
        raise SystemExit('STOP: set local PG provider flag and local PG connection vars first')
    u = pg_management_reads.list_users(page=1, page_size=5)
    g = pg_management_reads.list_groups(page=1, page_size=5)
    assert 'data' in u and 'data' in g
    for kind, data in (('users', u), ('groups', g)):
        row = data['data'][0]
        assert 'total_items' in row and 'total_pages' in row
        print(f'PASS: {kind} pagination/summary response envelope')
    # Only use UUIDs from local DB inside process; do not log them.
    users = [r for r in u['data'] if r.get('user_id')]
    groups = [r for r in g['data'] if r.get('group_id')]
    if users:
        uid = users[0]['user_id']
        ug = pg_management_reads.get_user_groups(uid)
        ua = pg_management_reads.get_user_access(uid)
        assert ug['data'] is not None and ua['data'][0].get('groups_json') is not None
        print('PASS: user groups + effective access')
    else:
        print('SKIP: user groups + effective access (no users)')
    if groups:
        gid = groups[0]['group_id']
        gd = pg_management_reads.get_group(gid)
        gm = pg_management_reads.get_group_menus(gid)
        assert gd['data'][0].get('group_id') and gm['data']
        print('PASS: group detail + menus')
    else:
        print('SKIP: group detail + menus (no groups)')
    print('RESULT: PASS (local read-only repository smoke; HTTP contract not tested)')


if __name__ == '__main__':
    main()
