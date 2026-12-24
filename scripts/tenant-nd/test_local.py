import json
import secrets
import uuid
from trial_http import req, slug

for code in ('b','c'):
    req('registry',cookie='core_session=pg.'+code*64,status=403)
req('registry',cookie='',status=401)
req('registry',organization='unrelated',status=403)
req('session',{},origin='https://unrelated.invalid',status=403)
req('session',dict(slug='unrelated'),status=400)
assert req('registry')['organizations'][0]['slug']==slug
info = req('session',{})
assert info['internalAdmin'] and info['active']['role']=='Internal Admin'
admin = info['user']['id']
prefix = f'native/{slug}/{admin}/studio/'
req(prefix+'native-connections',cookie='',status=401)
req(prefix.replace(slug,'unrelated')+'native-connections',status=403)
req(prefix.replace(admin,str(uuid.uuid4()))+'native-connections',status=403)
req(prefix+'saas-admin',status=403)
print("PASS invalid session, wrong admin, actor, scope, origin and tenant rejected")
for endpoint in ['native-connections','native-connections/dataset-catalog','native-charts','native-designer/dashboards']:
    doc=req(prefix+endpoint)
    assert doc['success'] and not doc['data'],endpoint
    print("PASS empty catalog",endpoint)

unique=secrets.token_hex(6)
email='trial-'+unique+'@jec.co.id'
role=dict(actor=admin,email=email,role='Member',name='Trial')
req('create-user',{**role,'email':'trial@example.invalid'},status=400)
req('create-user',{**role,'role':'Owner'},status=400)
credential=req('create-user',role)['temporaryCredential']
first=req('login',credential,cookie='',member=True)
assert first['passwordChange']
person=first['user']['id']
base=prefix.replace(admin,person)
req(base+'native-connections',cookie=first['cookie'],member=True,status=403)
original=secrets.token_urlsafe(30)
req('change-password',dict(actor=person,current=credential['password'],password=original),cookie=first['cookie'],member=True,status=401)
account=req('set-password',dict(actor=person,password=original),cookie=first['cookie'],member=True)
s=dict(cookie=account['cookie'],member=True)
assert not account['internalAdmin'] and account['active']['modules']==[]
req('save-group',dict(actor=person),**s,status=403)
req(base+'native-connections',**s,status=403)
req('session',{},cookie=account['cookie'],status=401)
req('session',{},member=True,status=403)
team=dict(actor=admin,name='Trial '+unique,routes=['Connections'],members=[person])
saved=req('save-group',team)
group=next(g for g in saved['active']['groups'] if g['name']==team['name'])
assert req('session',{},**s)['active']['menu']=={'Data Studio':['Connections']}
assert req(base+'native-connections',**s)['success']
req(base+'native-designer/dashboards',**s,status=403)
req('delete-group',dict(actor=admin,id=group['id'],revision=group['revision']))
req(base+'native-connections',**s,status=403)

# Delegation is explicit. A group name and the work role do not grant management.
def save(actor, label, routes, members, session, old=None):
    data=dict(actor=actor,name=label+' '+unique,routes=routes,members=members)
    if old:
        data.update(id=old['id'],revision=old['revision'])
    result=req('save-group',data,**session)
    return next(g for g in result['active']['groups'] if g['name']==data['name'])

users, groups='Users','Groups & Access'
assert info['active']['menu']['Management']==[users,groups]
ea,usage='Enterprise Architecture','Usage Dashboard'
assert ea in info['active']['menu'][ea] and usage in info['active']['menu']['Dashboards']
req('save-group',dict(actor=admin,name='Invalid',members=[],routes=['SaaS Admin']),status=400)
ea_path=f'native/{slug}/{person}/enterprise-architecture/'
directory=f'native/{slug}/{person}/management/users'
usage_path=f'usage/{slug}/{person}'
req(usage_path,status=403,**s)
req(ea_path+'workspace',status=403,**s)
req(directory,status=403,**s)
board=save(admin,'Usage',[usage],[person],{})
counts=req(usage_path,**s)
assert len(counts['history'])==30 and counts['databaseBytes']>0 and counts['parquetBytes'] is not None
assert not any(key in json.dumps(counts) for key in ('email','user_id','state','@jec.co.id',person))
req(usage_path.replace(slug,'another-pt'),status=403,**s)
req(usage_path.replace(person,admin),status=403,**s)
req(base+'native-designer/dashboards',status=403,**s)
req(ea_path+'workspace',status=403,**s)
board=save(admin,'EA',[ea],[person],{},board)
req(usage_path,status=403,**s)
req(base+'native-connections',status=403,**s)
req(ea_path+'workspace',organization='other',status=403,**s)
req(ea_path.replace(slug,'another-pt')+'workspace',status=403,**s)
req(ea_path.replace(person,admin)+'workspace',status=403,**s)
req(ea_path+'presentations',status=403,**s)
req(ea_path+'meeting-invitations',status=403,**s)
req(directory,{},status=403,**s)
people=req(directory+'?search='+unique,**s)['items']
assert len(people)==1 and people[0]['user_id']==person and people[0]['email']==email
assert req(ea_path+'access',**s)['canEdit']
doc=req(ea_path+'workspace',**s)
empty=dict(plans=[],kpis=[],activities=[],cascade=[],published=[],templates={},regular={},manual={},unitRows={})
assert doc['state'] in (None,empty),'Use a dedicated empty trial workspace'
payload=dict(revision=doc['revision'],state={**empty,'plans':[dict(id=unique,year=2027,name='Synthetic plan')]})
req(ea_path+'workspace',payload,method='PUT',origin='https://invalid.example',status=403,**s)
result=req(ea_path+'workspace',payload,method='PUT',**s)
assert result['revision']==doc['revision']+1
req(ea_path+'workspace',payload,method='PUT',status=409,**s)
assert req(ea_path.replace(person,admin)+'workspace')['state']==payload['state']
req(ea_path+'workspace',dict(revision=result['revision'],state=empty),method='PUT',**s)
req('delete-group',dict(actor=admin,id=board['id'],revision=board['revision']))
req(ea_path+'workspace',status=403,**s)
req(ea_path+'workspace',payload,method='PUT',status=403,**s)
req(directory,status=403,**s)
print('PASS EA read/write, revision conflict, PT-only directory, revocation and separate aggregate usage access')
delegation=save(admin,'ADMIN',[],[person],{})
assert 'members' not in req('session',{},**s)['active']
other=dict(actor=person,email='member-'+unique+'@jec.co.id',role='Analyst',name='Local analyst')
req('create-user',other,status=403,**s)
delegation=save(admin,'ADMIN',[users],[person],{},delegation)
assert req('session',{},**s)['active']['menu']=={'Management':[users]}
req(base+'native-connections',status=403,**s)
req('create-user',{**other,'group':delegation['id']},status=403,**s)
req('create-user',{**other,'role':'Admin'},status=400,**s)
req('create-user',{**other,'email':'outside@example.invalid'},status=400,**s)
req('save-group',dict(actor=person,name='Forbidden',members=[],routes=[]),status=403,**s)
created=req('create-user',other,**s)
other_id=next(m['id'] for m in created['active']['members'] if m['email']==other['email'])
req('member',dict(actor=person,id=person,role='Member',enabled=False),status=403,**s)
req('member',dict(actor=person,id=admin,role='Member',enabled=False),status=403,**s)
req('member',dict(actor=person,id=other_id,role='Member',enabled=True),**s)
delegation=save(admin,'ADMIN',[groups,'Connections'],[person],{},delegation)
limited=req('session',{},**s)
assert not limited['internalAdmin'] and limited['active']['menu']['Management']==[groups]
req('create-user',other,status=403,**s)
req('member',dict(actor=person,id=other_id,role='Member',enabled=False),status=403,**s)
req('registry',status=401,**s)
for paths,targets in [([groups],[other_id]),([users],[other_id]),(['Datasets'],[other_id]),([ea],[other_id]),([usage],[other_id]),
                      (['Connections'],[person]),(['Connections'],[admin])]:
    req('save-group',dict(actor=person,name='Denied',routes=paths,members=targets),status=403,**s)
req('delete-group',dict(actor=person,id=delegation['id'],revision=delegation['revision']),status=403,**s)
req('save-group',dict(actor=person,id=delegation['id'],revision=delegation['revision'],
                      name='Denied',routes=[],members=[]),status=403,**s)
assigned=save(person,'Team',['Connections'],[other_id],s)
first_other=req('login',created['temporaryCredential'],cookie='',member=True)
other_login=req('set-password',dict(actor=other_id,password=secrets.token_urlsafe(28)),
                cookie=first_other['cookie'],member=True)
assert other_login['active']['menu']=={'Data Studio':['Connections']}
assert 'members' not in other_login['active']
delegation=save(admin,'ADMIN',[users,groups,'Connections'],[person],{},delegation)
special=save(admin,'Protected',[users],[other_id],{})
req('member',dict(actor=person,id=other_id,role='Member',enabled=False),status=403,**s)
req('delete-group',dict(actor=person,id=assigned['id'],revision=assigned['revision']),status=403,**s)
req('delete-group',dict(actor=admin,id=special['id'],revision=special['revision']))
req('delete-group',dict(actor=person,id=assigned['id'],revision=assigned['revision']),**s)
assert not req('session',{},cookie=other_login['cookie'],member=True)['active']['modules']
req('member',dict(actor=person,id=other_id,role='Member',enabled=False),**s)
req('delete-group',dict(actor=admin,id=delegation['id'],revision=delegation['revision']))
req('create-user',other,status=403,**s)
assert 'groups' not in req('session',{},**s)['active']
print('PASS PT-only Users, Groups, delegated assignment, protected accounts and immediate revocation')
avatar=f'native/{slug}/{person}/user-appearance/'
req(avatar+admin,dict(color='#277abc',image=None),method='PATCH',status=403,**s)
req(avatar+person,dict(color='#277abc',image=None),method='PATCH',**s)
assert req(avatar+person,**s)['data']['color']=='#277abc'
replacement=secrets.token_urlsafe(30)
change=dict(actor=person,current=original,password=replacement)
req('change-password',{**change,'actor':admin},status=403)
req('change-password',{**change,'actor':other_id},status=403,**s)
req('change-password',{**change,'current':replacement},status=400,**s)
req('change-password',{**change,'password':original},status=400,**s)
req('change-password',change,**s)
req('session',{},status=401,**s)
req('login',dict(email=email,password=original),status=401,cookie='',member=True)
s['cookie']=req('login',dict(email=email,password=replacement),cookie='',member=True)['cookie']
assert req('session',{},**s)['user']['id']==person
print('PASS own PT avatar, password verification, old session invalidated and member sign-in')
req('member',dict(actor=admin,id=person,role='Member',enabled=False))
req('session',{},**s,status=401)
print('PASS domain, no Owner, mandatory password change, grants, revocation, disabled user')


dashboard=prefix+'native-designer/dashboards'
uid=str(uuid.uuid4())
document=dict(version=1,cards=[],style=dict(background='#112233',cardBackground='#223344',textColor='#FFFFFF'))
req(dashboard,dict(name='Local trial',document=document,dashboard_id=uid),status=201)
assert req(dashboard+'/'+uid)['success']
req(dashboard+'/'+uid,dict(expected_version=1),method='DELETE')
assert not req(dashboard)['data']
print('PASS local dashboard create, read and archive')
