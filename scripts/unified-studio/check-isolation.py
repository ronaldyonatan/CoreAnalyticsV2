"""Read-only catalog checks for two independent local example.org test sessions."""
import argparse
import json
from pathlib import Path
import runpy
import urllib.request
import urllib.error
import uuid

api = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'test-local-organizations.py'))


def login(path):
    creds = json.loads(path.read_text())
    assert creds['email'].endswith('@example.org')
    browser = api['Browser']()
    state = browser.call('login', email=creds['email'], password=creds['password'])
    org = state['active']
    assert org['nativeStudio'] and org['slug'] == creds['slug'] and org['role'] == 'Owner'
    return browser, org['slug']


def check(scope, path, status=200, *, slug=None, actor=None):
    browser, org = scope
    url = api['URL'] + f'native/{slug or org}/{actor or browser.actor}/studio/' + path
    req = urllib.request.Request(url, headers={'Origin':api['ORIGIN'], 'X-Core-Organization':'local'})
    try:
        resp = browser.http.open(req, timeout=20)
    except urllib.error.HTTPError as error:
        resp = error
    with resp:
        assert resp.status == status, (path, resp.status, status)
        data = json.load(resp)
        if status == 200:
            assert data['success']
            return data['data']


def verify(a, b):
    assert a[1] != b[1] and a[0].actor != b[0].actor
    for scope, other in [(a,b),(b,a)]:
        for route in ['native-connections','native-connections/dataset-catalog',
                      'native-pipeline-drafts','historical-validation/overview','native-charts',
                      'native-designer/dashboards','native-designer/dashboards/folder','native-scheduler']:
            check(scope, route)
        check(scope,'native-connections',403,slug=other[1])
        check(scope,'native-connections',403,actor=other[0].actor)
    # Use IDs returned by the first test account only.
    for route, field, detail in [
        ('native-connections/stored-datasets','dataset_id','historical-validation/'),
        ('native-pipeline-drafts','pipeline_id','native-pipeline-drafts/'),
        ('native-charts','chart_id','native-charts/'),
        ('native-designer/dashboards','dashboard_id','native-designer/dashboards/'),
    ]:
        mine = check(a, route)
        theirs = check(b, route)
        assert mine and not set(row[field] for row in mine).intersection(row[field] for row in theirs)
        path = detail + str(uuid.UUID(mine[0][field]))
        check(a, path)
        check(b, path, 403)
    print('PASS tenant sessions, all catalogs and object permissions')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('first',type=Path)
    parser.add_argument('second',type=Path)
    args = parser.parse_args()
    verify(login(args.first),login(args.second))
