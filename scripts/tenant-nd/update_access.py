"""PT 1.4.0: roll the directory code and UI together. No membership writes."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import time

import update_login as dashboard

BASE = dashboard.BASE
STAGE = dashboard.STAGE
ACTIVE = BASE/'release-gtj5548o'
OLD_GATE = '4aa30a668e015b77d26478556ad64b4cc62336fae7eba72249125d1ac82ffbb5'
NEW_GATE = '6f1deef74e015d1d1a2e141e97c8a8b12b4fef7b0781f5d52357bc40d5bb2af1'
NEW_UI = '853ddb9d2d1c6c7d8724ea990b3eeeb0c73455a9bf213ed92e92cb96f75baf40'
STUDIO = '7e92ce340c005a5f8de73cbab12711be2bab5440f5ac79422fc6a03c29575f24'
# The candidate sees only the dedicated database, inside the existing private gateway.
CHECK = """
with directory() as db:
    db.execute('SET TRANSACTION READ ONLY')
    binding(db)
    assert set(MANAGEMENT)=={'Users','Groups & Access'}
    permitted=set(globals().get('ALL_ROUTES', ()))
    if 'WORK' in globals():
        assert ea.PRESENTATIONS and any(rule.rule=='/api/enterprise-architecture/presentations'
            for rule in engine.studio.url_map.iter_rules())
        if not db.execute("SELECT to_regclass('nd.feature_policy') installed").fetchone()['installed']:
            print('PASS PT binding, waiting for workspace migration')
            raise SystemExit(0)
        permitted=set(policy(db)['enabled']).union(MANAGEMENT)
    internal=profile(db,ACTOR)[0]
    assert internal['internalAdmin'] and set(internal['active']['menu']['Management'])==set(MANAGEMENT)
    for row in db.execute('SELECT id FROM nd.person WHERE enabled').fetchall():
        uid=str(row['id'])
        person=profile(db,uid)[0]
        assert not person.get('internalAdmin')
        if person.get('passwordChange'):
            assert person['active'] is None
            continue
        implicit=set(person['active']['menu'].get('Management',[]))
        explicit={r['path'] for r in db.execute('SELECT unnest(t.routes) path FROM nd.team t JOIN nd.assignment a ON a.team=t.id WHERE a.person=%s',(uid,)).fetchall()}
        assert implicit==explicit.intersection(MANAGEMENT)
        if 'EA' in globals():
            assert {p for items in person['active']['menu'].values() for p in items}==explicit.intersection(permitted)
    if 'WORK' in globals():
        assert {p for items in internal['active']['menu'].values() for p in items}==permitted
    elif 'EA' in globals():
        assert internal['active']['menu'][EA]==[EA] and USAGE in internal['active']['menu']['Dashboards']
        assert not ea.PRESENTATIONS and any(rule.rule=='/api/enterprise-architecture/workspace'
            for rule in engine.studio.url_map.iter_rules())
print('PASS PT binding and explicit management grants')
"""


def probe(source):
    return ("exec(compile("+repr(source+CHECK)+", 'candidate.py', 'exec'), "
            "{'__name__':'nd_probe','__file__':'/code/gateway.py'})").encode()


def deploy(mode, upgrade=None):
    if (STAGE.parent != BASE or os.geteuid() != 0 or (BASE/'active').read_text().strip() != str(ACTIVE)
            or mode not in ('--apply','--check','--rollback','--verify')):
        raise RuntimeError('Wrong target')
    sys.path.insert(0,str(ACTIVE))
    import server as s
    os.chdir(s.ROOT)
    s.require((s.ROOT/'.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=2'
              and str(s.OVERLAY) in s.HELPER.read_text(),'Native overlay not active')
    service=s.SERVICE
    source=ACTIVE/'code/gateway.py'
    candidate=STAGE/'gateway.py'
    backup=STAGE/'previous.py'
    old_gate,old_ui,new_gate,new_ui,assets=(OLD_GATE,dashboard.NEW,NEW_GATE,NEW_UI,25) if not upgrade else (
        getattr(upgrade,'PREVIOUS_GATE',NEW_GATE),getattr(upgrade,'PREVIOUS_UI',NEW_UI),upgrade.NEW_GATE,upgrade.NEW_UI,upgrade.ASSETS)
    s.require(dashboard.digest(candidate)==new_gate and dashboard.digest(STAGE/'web/index.html')==new_ui
              and dashboard.digest(ACTIVE/'code/tenant_service.py')==STUDIO,'Patch content mismatch')
    new=mode in ('--rollback','--verify')
    expected=new_ui if new else old_ui
    s.require(dashboard.digest(source)==(new_gate if new else old_gate) and
              all(dashboard.digest(root/'index.html')==expected for root in (ACTIVE/'web',BASE/'live')),
              'Another release is active')
    service.verify()
    cid=service.compose('ps','-q','nd-gateway')
    mounts=json.loads(s.docker('inspect','--format','{{json .Mounts}}',cid))
    s.require(any(m['Destination']=='/code' and not m['RW'] and m['Source']==str(ACTIVE/'code') for m in mounts),
              'Unexpected gateway source')
    s.check_active()

    def check_source():
        out=service.compose('exec','-T','--user','185:185','nd-gateway','python','-B','-',
                            data=probe(candidate.read_text()))
        s.require('PASS PT binding' in out,'Candidate failed verification')
        print('PASS PT membership policy, read only')

    def catalog():
        # No names, emails, credentials or grant lists are printed.
        rows=service.sql("""BEGIN READ ONLY;
SELECT id,role,enabled FROM nd.person ORDER BY id;
SELECT id,revision,routes FROM nd.team ORDER BY id;
SELECT team,person FROM nd.assignment ORDER BY team,person;
COMMIT;""")
        return hashlib.sha256(rows.encode()).digest()

    check_source()
    before=catalog()
    if upgrade:
        upgrade.schema(s,mode)
        if mode in ('--apply','--verify') and hasattr(upgrade,'mail'):
            check_source()
    if mode in ('--check','--verify'):
        s.require(before==catalog(),'Concurrent group change, repeat verification')
        print('PASS',mode,expected)
        return
    if not new and not backup.exists():
        shutil.copyfile(source,backup)
    s.require(dashboard.digest(backup)==old_gate,'Previous gateway backup unavailable')

    def switch(new_version):
        version=candidate if new_version else backup
        tmp=source.with_name('gateway.py.nd-next')
        shutil.copyfile(version,tmp)
        tmp.chmod(0o644)
        if upgrade and hasattr(upgrade,'mail'):
            upgrade.mail(s,new_version)
        tmp.replace(source)
        print('Restarting PT gateway only')
        s.docker('restart','--time','12',cid)
        for _ in range(50):
            result=s.run('curl','--max-time','3','-s','-o','/dev/null','-w','%{http_code}',
                         '-H','Host: '+s.HOST,'-H','X-Core-Organization: nitrasanata-dharma',
                         s.PORT+'/voice-api/api/nd/registry',check=False)
            if result=='401':
                break
            time.sleep(1)
        else:
            raise RuntimeError('PT gateway failed readiness')
        s.require(service.compose('ps','-q','nd-gateway')==cid and
                  s.docker('exec',cid,'sha256sum','/code/gateway.py').split()[0]==dashboard.digest(version),
                  'Unexpected gateway')
        service.verify()
        if new_version:
            check_source()

    dashboard.update(mode,old_ui,new_ui,switch,assets)
    if catalog()!=before:
        print('ATTENTION Concurrent directory change. Review the PT audit log.')
    else:
        print('PASS PT roles, groups, grants and assignments unchanged')


if __name__=='__main__':
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        deploy(sys.argv[1])
