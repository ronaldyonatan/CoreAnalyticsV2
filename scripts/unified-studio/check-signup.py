"""Exercise two concurrent local signups. Use only for disposable Docker QA."""
import concurrent.futures
import json
import os
from pathlib import Path
import runpy
import secrets
import subprocess
import sys
import time

from local import HERE, check_local, sql

helpers = runpy.run_path(str(HERE / 'check-isolation.py'))
Browser = helpers['api']['Browser']
check = helpers['check']


def signup(path):
    slug = 'signup-qa-' + secrets.token_hex(6)
    user = dict(email=slug+'@example.org',password='Qa1!'+secrets.token_hex(16))
    with path.open('x') as out:
        json.dump(dict(user,slug=slug),out)
    browser = Browser()
    browser.call('register',name='Studio QA',**user)
    body = dict(slug=slug,name='Provisioning QA',industry='Healthcare',size='1–10',
        country='Indonesia',zone='Asia/Jakarta',currency='IDR',language='English',modules=['Data Studio','Dashboards'])
    browser.call('create',400,**body,team=[dict(email=user['email'],role='Owner')])
    assert not sql(f"SELECT id FROM ca_saas.organization WHERE slug='{slug}'")
    result = browser.call('create',**body)['active']
    assert result['studioState']=='queued' and not result['nativeStudio']
    scope = (browser,slug)
    check(scope,'native-connections',403)
    assert browser.call('studio',409,slug=slug,op='list')['code']=='NATIVE_STUDIO_REQUIRED'
    print('Queued',slug,flush=True)
    return scope


def run(folder):
    check_local()
    folder.mkdir(exist_ok=True,mode=0o700)
    # Hold spare rows without modifying them so both requests require new slots.
    with subprocess.Popen(['docker','--context','desktop-linux','exec','-i','postgres-db','sh','-ec',
            'PGPASSWORD="$POSTGRES_PASSWORD" psql -XqAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d coreanalytics'],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as db:
        try:
            db.stdin.write("BEGIN; SELECT count(*) FROM (SELECT slot FROM ca_saas.studio_instance WHERE tenant IS NULL FOR UPDATE) s;\n")
            db.stdin.flush()
            print('Excluded spare slots',int(db.stdout.readline()),flush=True)
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                a,b = pool.map(signup,[folder/'alpha.json',folder/'beta.json'])
        finally:
            db.stdin.close()  # release locks by rolling back
    slots = sql(f"""SELECT i.slot FROM ca_saas.studio_instance i JOIN ca_saas.organization o
        ON i.tenant=o.id WHERE o.slug IN ('{a[1]}','{b[1]}')""").splitlines()
    assert len(set(slots))==2
    for scope in (a,b):
        browser,slug = scope
        previous = None
        for _ in range(120):
            active = browser.call('session')['active']
            assert active['slug']==slug
            if active['studioState']!=previous:
                previous = active['studioState']
                print(slug,previous,flush=True)
            if active['nativeStudio']:
                break
            time.sleep(3)
        assert active['nativeStudio'] and previous=='ready'
        assert check(scope,'native-connections')==[]
        assert check(scope,'native-pipeline-drafts')==[]
        assert check(scope,'native-charts')==[]
        browser.call('dashboard',409,slug=slug,op='list')
    check(a,'native-connections',403,slug=b[1])
    check(b,'native-connections',403,actor=a[0].actor)
    print('PASS concurrent signup, ready, isolated catalogs and session guards')


if __name__=='__main__':
    run(Path(sys.argv[1]))
