"""Loopback integration test for organization tools. Only synthetic CSV data."""
import runpy
import secrets
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

Browser = runpy.run_path(str(Path(__file__).with_name('test-local-organizations.py')))['Browser']
suffix=secrets.token_hex(8)
print('Tools QA',suffix,flush=True)
slug='org-test-'+suffix
owner,other,member=Browser(),Browser(),Browser()
org=dict(name='Local organization test',slug=slug,industry='Healthcare',size='1–10',country='Indonesia',
         zone='Asia/Jakarta',currency='IDR',language='English',modules=['Data Studio','Workspace'])
for browser,letter in zip([owner,other,member],'abc'):
    browser.call('register',name='Studio Test',email='ca-org-'+suffix+'-'+letter+'@example.org',
                 password='L0!'+secrets.token_urlsafe(18)+'a')
owner.call('create',**org)
other.call('create',**dict(org,slug=slug+'-b'))
member.call('request',slug=slug)
owner.call('approve',slug=slug,id=member.actor)
member.call('switch',slug=slug)
def call(op,status=200,**kw):
    return owner.call('studio',status,slug=slug,op=op,**kw)
def wait(uid):
    for _ in range(95):
        result=next((r for r in call('list')['runs'] if r['id']==uid),None)
        if result and result['status'] not in ('queued','running'):
            assert result['status']=='done',result['result']
            return result['result']
        time.sleep(2)
    raise AssertionError('Worker timeout')
cid=call('create',kind='connection',name='CSV',connector='csv')['id']
did=call('create',kind='dataset',name='Daily',parent=cid,csv='Branch,Period,Revenue\nA,Q1,100\nA,Q2,200\nB,Q1,150\n')['id']
call('run',id=did,kind='dataset',revision=1,csv='Branch,Period,Revenue\nA,Q1,120\nA,Q2,200\nC,Q1,50\n')
spark=call('spark',name='Spark Revenue',asset=did,group='Branch',metric='Revenue',method='sum',filter='Branch',value='A')
pid=spark['id']
check=call('save',kind='check',name='Review',asset=did,keys=['Branch','Period'])
dup=call('save',kind='check',name='Duplicate',asset=did,keys=['Branch'])
chart=call('save',kind='chart',asset=did,name='Revenue',group='Branch',metric='Revenue',method='sum',style='bar')['id']
assert call('chart',id=chart)['points'][0]==dict(label='A',value=320)
clock=(datetime.now(timezone(timedelta(hours=7)))+timedelta(seconds=75)).strftime('%H:%M')
schedule=call('save',kind='schedule',asset=did,name='Daily review',keys=['Branch','Period'],task='check',
              time=clock,frequency='daily')['id']
print('Scheduled next minute',flush=True)
for op,body in [('chart',dict(id=chart)),('execute',dict(id=schedule)),('review',dict(id=check['job'])),('spark',dict(asset=pid))]:
    other.call('studio',403,slug=slug+'-b',op=op,**body)
group=owner.call('save-group',slug=slug,name='Charts',members=[member.actor],routes=['Datasets'])['active']['groups'][0]
assert not member.call('studio',slug=slug,op='list')['plans']
member.call('studio',403,slug=slug,op='chart',id=chart)
member.call('studio',403,slug=slug,op='spark',asset=pid)
update=owner.call('save-group',**dict(group,slug=slug,routes=['Datasets','Chart Library','Data Forensics','Scheduler']))['active']['groups'][0]
revoked=member.call('studio',slug=slug,op='save',kind='schedule',asset=did,name='Withdraw access',
                    task='check',keys=['Branch','Period'],time=clock,frequency='daily')['id']
owner.call('save-group',**dict(update,slug=slug,routes=['Datasets','Chart Library']))
assert member.call('studio',slug=slug,op='chart',id=chart)['points'][0]['value']==320
print('PASS plans and charts isolated',flush=True)
assert wait(spark['job'])['revision']==1
assert call('preview',kind='pipeline',id=pid)['rows']==[['A','320']]
print('PASS Spark',flush=True)
result=wait(check['job'])
assert (result['added'],result['changed'],result['removed'])==(1,1,1)
assert wait(dup['job'])['duplicates']==1
call('review',id=check['job'])
assert next(j for j in call('list')['runs'] if j['id']==check['job'])['reviewed_at']
print('PASS Forensics',flush=True)
for _ in range(45):
    job=next((r for r in call('list')['runs'] if r['plan']==schedule),None)
    if job: break
    time.sleep(2)
assert job and wait(job['id'])['changed']==1
for _ in range(15):
    revoked_job=next((r for r in call('list')['runs'] if r['plan']==revoked and r['status']=='failed'),None)
    if revoked_job: break
    time.sleep(2)
assert revoked_job and revoked_job['result']=={'error':'FORBIDDEN'}
print('PASS revoked schedule blocked at execution',flush=True)
call('toggle',id=revoked)
call('toggle',id=schedule)
assert not next(p for p in call('list')['plans'] if p['id']==schedule)['enabled']
weekly=call('save',kind='schedule',asset=pid,name='Weekly Spark',task='run',time='02:00',frequency='weekly',day='6')['id']
assert wait(call('execute',id=weekly)['job'])['revision']==2
call('toggle',id=weekly)
print('PASS scheduled and manual executions, pause',flush=True)
call('remove',id=chart)
for browser in [owner,other,member]:
    browser.call('logout')
