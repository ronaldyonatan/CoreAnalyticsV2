// Loopback only. Do not overwrite any existing plans, projects or attachments.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const origin='http://127.0.0.1:18094';
const base=origin+'/voice-api/api/nd/';
const slug='nitrasanata-dharma';
const headers={Origin:origin,'X-Core-Scope':'internal','X-Core-Organization':slug,Cookie:'core_session=pg.'+'a'.repeat(64)};
const json={...headers,'Content-Type':'application/json'};
const call=async(path,init={})=>fetch(base+path,{headers,redirect:'error',...init});
(async()=>{
  const session=await (await call('session',{method:'POST',headers:json,body:JSON.stringify({slug})})).json();
  assert(session.internalAdmin);
  const prefix='native/'+slug+'/'+session.user.id+'/enterprise-architecture/';
  const path=prefix+'workspace';
  const {state,revision}=await (await call(path)).json();
  const empty={plans:[],kpis:[],activities:[],cascade:[],published:[],templates:{},regular:{},manual:{},unitRows:{}};
  assert.deepEqual(state??empty,empty);
  const id=randomUUID(),name='sample.txt',text='Test project attachment';
  const upload=new FormData();
  const task={id:randomUUID(),attachments:[{id,name,size:text.length}]};
  const changes={revision,state:{...empty,projectTasks:{trial:[task]}}};
  upload.set('workspace',new Blob([JSON.stringify(changes)],{type:'application/json'}),'workspace.json');
  upload.set(id,new Blob([text],{type:'text/plain'}),name);
  const save=await call(path,{method:'PUT',body:upload});
  assert.equal(save.status,200);
  const saved=await save.json();
  const file=prefix+'task-files/'+id;
  try{
    assert.equal((await call(file.replace(slug,'another-pt'))).status,403);
    assert.equal((await call(file,{headers:{...headers,Cookie:''}})).status,401);
    const response=await call(file);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-disposition'),/attachment.*sample.txt/);
    assert.equal(await response.text(),text);
  }finally{
    const reset=await call(path,{method:'PUT',headers:json,body:JSON.stringify({state:empty,revision:saved.revision})});
    assert.equal(reset.status,200);
  }
  assert.equal((await call(file)).status,404);
  console.log('PASS isolated project attachment upload, download, login required, other tenant denied, file removed');
})().catch(error=>{console.error(error.message);process.exitCode=1});
