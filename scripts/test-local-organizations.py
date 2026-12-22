"""Exercise Docker Desktop on loopback only. Creates isolated example.org records."""
from concurrent.futures import ThreadPoolExecutor
import http.cookiejar
import json
import re
import secrets
import urllib.error
import urllib.request

ORIGIN = 'http://localhost:8080'
URL = ORIGIN + '/voice-api/api/local-org/'


class Browser:
    def __init__(self):
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.actor = None

    def call(self, action, status=200, origin=ORIGIN, **body):
        req = urllib.request.Request(URL + action, json.dumps(dict(body, actor=self.actor)).encode(), {
            'Origin':origin, 'X-Core-Organization':'local', 'Content-Type':'application/json'})
        try:
            response = self.http.open(req, timeout=12)
        except urllib.error.HTTPError as error:
            response = error
        result = json.load(response)
        assert response.status in (status if isinstance(status,tuple) else (status,)), (action, response.status, result.get('code'))
        if status==200 and action not in ('studio','dashboard'):
            self.actor = result['user']['id'] if result['user'] else None
        return result


def populate(browser, slug, amount):
    def call(status=200, **kw):
        return browser.call('studio', status, slug=slug, **kw)
    assert call(op='list')['assets'] == []
    conn = dict(op='create', kind='connection', name='Daily', connector='csv')
    cid = call(**conn)['id']
    call(409, **conn)
    data = dict(op='create', kind='dataset', name='Daily', parent=cid,
                csv=f'Branch,Amount\nA,{amount}\nA,10\nB,20\n')
    did = call(**data)['id']
    pid = call(op='create', kind='pipeline', name='Total', parent=did,
               method='sum', group='Branch', metric='Amount')['id']
    assert call(op='preview',kind='pipeline',id=pid)['rows'][0] == ['A', str(amount+10)]
    base = call(op='preview',kind='dataset',id=did)
    assert base['rows'][0]==['A',str(amount)]
    refresh = dict(op='run',kind='dataset',id=did,revision=1)
    call(400, **refresh, csv='Branch,Amount\nA,text\n')
    call(400, **refresh, csv='Wrong,Amount\nA,1\n')
    call(400, **refresh, csv='Branch,Amount\n')
    call(**refresh, csv='Branch,Amount\nB,12\nB,21\n')
    call(409, **refresh, csv=data['csv'])
    assert call(op='preview',kind='dataset',id=did,snapshot=base['snapshot']['id'])['rows']==base['rows']
    call(op='run',kind='pipeline',id=pid,revision=1)
    total = call(op='preview',kind='pipeline',id=pid)
    assert total['rows']==[['B','33']] and len(total['history'])==2
    assert len(call(op='list')['assets'])==3
    return cid,did,pid,base['snapshot']['id']


def main():
    suffix = secrets.token_hex(8)
    print('Organization QA',suffix,flush=True)
    owner, other, applicant = Browser(), Browser(), Browser()
    a, b, c = [dict(name='Local test '+i, email='ca-org-'+suffix+'-'+i+'@example.org',
                    password='L0!'+secrets.token_urlsafe(18)+'a') for i in 'abc']
    org = dict(name='Local organization test', slug='org-test-'+suffix, industry='Healthcare',
               size='1–10', country='Indonesia', zone='Asia/Jakarta', currency='IDR',
               language='English', modules=['Data Studio','Workspace'])
    other_org = dict(org,slug=org['slug']+'-b',name='Independent organization')
    owner.call('session',403,origin='http://localhost:9999')
    owner.call('create',401,**org)
    owner.call('register',400,**dict(a,password='short'))
    owner.call('register',**a)
    other.call('register',409,**a)
    other.call('register',**b)
    applicant.call('register',**c)
    owner.call('create',400,**org,team=[dict(email=b['email'],role='Owner')])
    assert not owner.call('session')['organizations']
    saved = owner.call('create',**org,team=[dict(email=b['email'],role='Analyst')],
                       schema='ca_identity',database='other',storage_mode='dedicated_database')
    assert saved['active']['role']=='Owner' and saved['active']['modules']==org['modules']
    storage = saved['active']['storage']
    assert storage['ready'] and storage['mode']=='shared_schema' and storage['database']=='coreanalytics'
    assert re.fullmatch(r'ca_tenant_[0-9a-f]{32}',storage['schema'])
    code = saved['issued'][0]['code']
    other.call('create',409,**org)
    second = other.call('create',**other_org)['active']['storage']
    assert second['ready'] and second['schema'] != storage['schema']
    cid,did,pid,sid=populate(owner,org['slug'],100)
    alt=other_org['slug']
    _,second_id,_,_=populate(other,alt,500)
    other.call('studio',403,slug=org['slug'],op='list')
    other.call('studio',404,slug=alt,op='preview',kind='dataset',id=did)
    other.call('studio',404,slug=alt,op='preview',kind='dataset',id=second_id,snapshot=sid)
    other.call('studio',404,slug=alt,op='create',kind='dataset',parent=cid,name='Wrong')
    other.call('studio',404,slug=alt,op='run',kind='pipeline',id=pid,revision=2)
    another = Browser()
    another.call('login',**a)
    def compete(client):
        return client.call('studio',(200,409),slug=org['slug'],op='run',kind='pipeline',id=pid,revision=2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(compete,[another,owner]))
    assert sum(r.get('id')==pid for r in results)==1 and sum(r.get('code')=='STALE' for r in results)==1
    assert len(owner.call('studio',slug=org['slug'],op='preview',kind='pipeline',id=pid)['history'])==3
    another.call('logout')
    print('PASS two sessions, one published revision')
    print('PASS isolated names, refresh, historical Parquet, pipeline, stale run, cross-tenant IDs')
    other.call('switch',403,slug=org['slug'])
    other.call('invite',403,slug=org['slug'],email=c['email'],role='Admin')
    applicant.call('join',403,code=code)
    assert applicant.call('request',slug=org['slug'])['pending']==[org['slug']]
    assert other.call('session')['active']['requests']==[]
    assert owner.call('session')['active']['requests'][0]['id']==applicant.actor
    joined = other.call('join',code=code)['active']
    assert joined['role']=='Analyst' and 'storage' not in joined
    other.call('join',403,code=code)
    other.call('approve',403,slug=org['slug'],id=applicant.actor)
    assert not other.call('session')['active']['requests']
    owner.call('approve',slug=org['slug'],id=applicant.actor)
    limited = applicant.call('switch',slug=org['slug'])['active']
    assert limited['role']=='Member' and limited['modules']==[] and 'members' not in limited
    slug = org['slug']
    group = dict(name='Finance',slug=slug,members=[other.actor,applicant.actor],routes=['Datasets'])
    applicant.call('save-group',403,**group)
    owner.call('save-group',400,**dict(group,routes=['Executive Briefing']))
    saved_group = owner.call('save-group',**group)['active']['groups'][0]
    assert other.call('session')['active']['menu']=={'Data Studio':['Datasets']}
    visible=other.call('studio',slug=slug,op='list')
    assert visible['allowed']==['dataset'] and [a['id'] for a in visible['assets']]==[did]
    assert other.call('studio',slug=slug,op='preview',kind='dataset',id=did)['rows'][0]==['B','12']
    other.call('studio',403,slug=slug,op='create',kind='connection',name='Forbidden',connector='csv')
    other.call('studio',403,slug=slug,op='run',kind='dataset',id=did,revision=2)
    other.call('studio',403,slug=alt,op='list')
    assert 'groups' not in other.call('session')['active']
    owner.call('save-group',409,**dict(group,name='finance'))
    edit = dict(saved_group,slug=slug,routes=['Tasks'],members=[applicant.actor])
    updated = owner.call('save-group',**edit)['active']['groups'][0]
    owner.call('save-group',409,**edit)
    assert other.call('session')['active']['menu']=={}
    assert applicant.call('session')['active']['menu']=={'Workspace':['Tasks']}
    other.call('studio',403,slug=slug,op='list')
    member = dict(slug=slug,id=applicant.actor,role='Admin',enabled=True)
    owner.call('member',403,**dict(member,id=owner.actor))
    owner.call('member',**member)
    assert applicant.call('session')['active']['groups']==[updated]
    applicant.call('member',403,**dict(member,id=other.actor))
    applicant.call('member',403,**dict(member,id=owner.actor,role='Member'))
    applicant.call('invite',403,slug=slug,email='test@example.org',role='Admin')
    owner.call('member',**dict(member,role='Member'))
    applicant.call('delete-group',403,slug=slug,id=updated['id'],revision=updated['revision'])
    owner.call('delete-group',slug=slug,id=updated['id'],revision=updated['revision'])
    assert applicant.call('session')['active']['menu']=={}
    owner.call('member',**dict(member,id=other.actor,role='Analyst',enabled=False))
    other.call('switch',403,slug=slug)
    assert other.call('session')['active'] is None
    owner.call('member',**dict(member,id=other.actor,role='Analyst'))
    print('PASS group permissions, role changes, revocation, stale updates')
    assert owner.call('session')['active']['count']==3
    switched = other.call('switch',slug=other_org['slug'])['active']
    assert switched['count']==1 and switched['storage']==second
    assert switched['groups']==[] and len(switched['members'])==1
    other.call('save-group',403,**group)
    other.call('save-group',403,**dict(group,slug=other_org['slug']))
    other.call('save-group',**dict(group,slug=other_org['slug'],members=[]))
    assert owner.call('session')['active']['groups']==[]
    other.call('switch',slug=slug)
    other.call('logout')
    assert other.call('login',**b)['active']['slug']==slug
    owner.call('logout')
    assert owner.call('session')['user'] is None
    owner.call('login',401,**dict(a,password='Invalid1!'))
    active = owner.call('login',**a)['active']
    assert active['slug']==org['slug'] and active['storage']==storage
    for browser in (owner,other,applicant):
        browser.call('logout')
    print('PASS signup, login, logout, rollback, tenant isolation, invitation, approval, switching',suffix)


if __name__ == '__main__':
    main()
