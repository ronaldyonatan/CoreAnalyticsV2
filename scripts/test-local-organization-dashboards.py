"""Docker loopback regression for draft, published layouts and aggregate-only access."""
import runpy
import secrets
from uuid import uuid4
from pathlib import Path

Browser = runpy.run_path(str(Path(__file__).with_name('test-local-organizations.py')))['Browser']
suffix=secrets.token_hex(8)
print('Dashboard QA',suffix,flush=True)
slug='org-test-'+suffix
owner,other,viewer=Browser(),Browser(),Browser()
org=dict(name='Local organization test',slug=slug,industry='Healthcare',size='1–10',country='Indonesia',
         zone='Asia/Jakarta',currency='IDR',language='English',modules=['Data Studio','Dashboards'])
for browser,letter in zip([owner,other,viewer],'abc'):
    browser.call('register',name='Dashboard Test',email='ca-org-'+suffix+'-'+letter+'@example.org',
                 password='L0!'+secrets.token_urlsafe(18)+'a')
owner.call('create',**org)
other.call('create',**dict(org,slug=slug+'-b'))
viewer.call('request',slug=slug)
owner.call('approve',slug=slug,id=viewer.actor)
viewer.call('switch',slug=slug)
def call(op,status=200,user=owner,**kw):
    return user.call('dashboard',status,slug=slug+'-b' if user is other else slug,op=op,**kw)
def studio(op,status=200,**kw):
    return owner.call('studio',status,slug=slug,op=op,**kw)
cid=studio('create',kind='connection',name='CSV',connector='csv')['id']
did=studio('create',kind='dataset',name='Daily',parent=cid,csv='Branch,Period,Revenue,PrivateID\nA,Q1,100,P1\nA,Q2,200,P2\nB,Q1,150,P3\n')['id']
meta=studio('analyze',kind='dataset',id=did)
assert meta['total']==3 and meta['fields'][2]['type']=='long'
base=dict(kind='dataset',id=did,snapshot=meta['version'],version=meta['version'])
query=dict(mode='pivot',filters=[],rows=[dict(name='Branch',unit='raw')],columns=[],values=[dict(name='Revenue',agg='sum')])
assert studio('analyze',spec=query,**base)['cells'][-1][0]==['450']
sheet=dict(mode='sheet',filters=[],fields=['Branch','Revenue'],page=1,sort=dict(name='Revenue',dir='desc'))
assert studio('analyze',spec=sheet,**base)['rows'][0]==['A','200']
studio('analyze',409,spec=query,**dict(base,version=str(uuid4())))
studio('analyze',400,spec=dict(query,values=[dict(name='Unknown',agg='sum')]),**base)
other.call('studio',404,op='analyze',slug=slug+'-b',spec=query,**base)
print('PASS organization datasheet, pivot, version and scope')
def saved(action,status=200,client=owner,**kw):
    return client.call('studio',status,op='analyze',slug=slug,**base,saved=dict(action=action,**kw))
view=dict(mode='pivot',config=dict(fields=['Branch','Revenue'],page=1,sort=None,
    rows=query['rows'],columns=[],values=query['values'],filters=[]),ranking='none',
    measure=0,share='none',pinned=True,totals=True,subtotals=True)
params=dict(title='Branch analysis',view=view,version=meta['version'])
ref=saved('save',**params)
assert saved('open',**ref)==view
assert saved('list')[0]['mine']


saved('grant',403,user=other.actor,**ref)
saved('grant',403,user=viewer.actor,**ref)
access=owner.call('save-group',slug=slug,name='Analysts',members=[viewer.actor],routes=['Datasets'])['active']['groups'][0]
assert not saved('list',client=viewer)
assert saved('people',search='Dashboard',**ref)[0]['id']==viewer.actor
saved('grant',user=viewer.actor,**ref)
assert saved('open',client=viewer,**ref)==view
saved('delete',403,client=viewer,**ref)
saved('revoke',user=viewer.actor,**ref)
saved('open',403,client=viewer,**ref)
saved('grant',user=viewer.actor,**ref)
owner.call('delete-group',slug=slug,id=access['id'],revision=access['revision'])
saved('open',403,client=viewer,**ref)
updated=saved('save',**params,**ref)
saved('save',409,**params,**ref)
saved('delete',**updated)
assert not saved('list')
print('PASS private analysis, tenant grants, revocation and optimistic concurrency')
chart=studio('save',kind='chart',asset=did,name='Revenue',group='Branch',metric='Revenue',method='sum',style='bar')['id']
assert call('new')['charts'][0]['id']==chart
page=str(uuid4())
doc=dict(version=2,pages=[dict(id=page,name='Page 1')],style=dict(background='theme',textColor='#ffffff'),
         blocks=[],frames=[],cards=[dict(id=str(uuid4()),page_id=page,title='Revenue',x=0,y=0,w=8,h=7,
         background='#213345',chart_id=chart,mappings=[],drill_path=['Branch','Period'])])
call('save',403,other,name='Invalid',document=doc)
call('save',400,document=dict(doc,company_panels=[{}]),name='Legacy')
uid=call('save',document=doc,name='Test')['id']
assert call('open',id=uid)['document']==doc
assert not call('library')['items']
call('library',403,viewer)
group=owner.call('save-group',slug=slug,name='Readers',members=[viewer.actor],routes=['Dashboard Library'])['active']['groups'][0]
assert not call('library',user=viewer)['items']
viewer.call('studio',403,op='analyze',slug=slug,spec=query,**base)
call('view',403,viewer,id=uid)
call('open',403,viewer,id=uid)
call('publish',id=uid,revision=1)
assert studio('remove',409,id=chart)['code']=='CHART_IN_USE'
assert call('library',user=viewer)['items'][0]['name']=='Test'
view=call('view',user=viewer,id=uid)
assert 'PrivateID' not in str(view) and 'snapshot' not in str(view)
query=dict(id=uid,revision=1,chart=chart,dimension='Branch')
assert call('view-data',user=viewer,**query)['rows'][0]['value']==300
drill=dict(query,dimension='Period',filters=[dict(column='Branch',operator='eq',value='A')])
assert len(call('view-data',user=viewer,**drill)['rows'])==2
call('view-data',403,viewer,**dict(query,dimension='PrivateID'))
call('view-data',403,viewer,**dict(query,chart=str(uuid4())))
call('edit-data',403,viewer,chart=chart,dimension='Branch')
call('view-data',403,other,**query)
call('open',403,other,id=uid)
assert not call('library',user=other)['items']
call('save',id=uid,name='Revised',document=doc,revision=1,published=1)
call('save',409,id=uid,name='Stale',document=doc,revision=1,published=1)
assert call('view',user=viewer,id=uid)['name']=='Test'
call('publish',id=uid,revision=2,published=1)
call('view-data',409,viewer,**query)
assert call('view',user=viewer,id=uid)['name']=='Revised'
studio('run',kind='dataset',id=did,revision=1,csv='Branch,Period,Revenue,PrivateID\nA,Q1,560,P1\n')
assert call('view-data',user=viewer,**dict(query,revision=2))['rows'][0]['value']==560
owner.call('delete-group',slug=slug,id=group['id'],revision=group['revision'])
call('view',403,viewer,id=uid)
call('unpublish',id=uid,revision=2,published=2)
assert not call('library')['items']
call('archive',id=uid,revision=2)
studio('remove',id=chart)
for browser in (owner,other,viewer):
    browser.call('logout')
print('PASS organization dashboard drafts, publish, drill, versioning, isolation, access revocation and archive')
