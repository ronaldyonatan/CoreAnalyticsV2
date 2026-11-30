import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../src/dataStudio/pipelineClient.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText.replaceAll(
 'import.meta.env?.',"({VITE_STUDIO_NATIVE_PIPELINE_DRAFTS:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_RUNTIME:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_DIRECT:'YES_LOCAL_ONLY'})."
);
const {pipelineApi,pipelineLifecycleCatalog,setPipelineArchived}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const legacy='00000000-0000-4000-8000-000000000001',native='00000000-0000-4000-8000-000000000002';
const reply=(data,status=200)=>({ok:status===200,status,json:async()=>data});
test('native trial preserves legacy pipeline listing and routes details by provider',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 const calls=[];globalThis.fetch=async (url,opts)=>{calls.push([url,opts.method]);const local=String(url).includes('native-pipeline-drafts');
  return reply({success:true,data:String(url).endsWith('pipelines')||String(url).endsWith('native-pipeline-drafts')
   ?[{pipeline_id:local?native:legacy,pipeline_name:local?'Native':'Legacy',version:1}]
   :{pipeline_id:local?native:legacy,document:{}}});};
 try{
  const rows=await pipelineApi('');assert.deepEqual(rows.map(x=>x.provider),['native','legacy']);
  const old=await pipelineApi('/'+legacy);assert.equal(old.provider,'legacy');
  const modern=await pipelineApi('/'+native);assert.equal(modern.provider,'native');
  assert.ok(calls.some(([url])=>url.endsWith('/pipelines/'+legacy)));
  assert.ok(calls.some(([url])=>url.endsWith('/native-pipeline-drafts/'+native)));
  await assert.rejects(pipelineApi('/'+legacy+'/runs',{version:1}),/PIPELINE_LEGACY_TRIAL_READ_ONLY/);
  await assert.rejects(pipelineApi('',{pipeline_id:legacy,name:'x',document:{},expected_version:1}),/PIPELINE_LEGACY_TRIAL_READ_ONLY/);
 }finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('native listing remains if legacy is temporarily unavailable',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).endsWith('/imported')?reply({success:true,data:[]}):String(url).includes('native-pipeline-drafts')?reply({success:true,data:[{pipeline_id:native}]}):reply({success:false},503);
 try{const rows=await pipelineApi('');assert.equal(rows.length,1);assert.equal(rows[0].provider,'native');assert.deepEqual(rows.notices,['Daftar pipeline lama belum dapat dimuat.']);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('PostgreSQL provider loads and executes pipelines without contacting BEAM',async()=>{
 const localJs=js.replaceAll("VITE_STUDIO_NATIVE_PIPELINE_DIRECT:'YES_LOCAL_ONLY'","VITE_STUDIO_NATIVE_PIPELINE_DIRECT:'YES_LOCAL_ONLY',VITE_STUDIO_PROVIDER:'postgres'");
 const {pipelineApi:localApi}=await import('data:text/javascript;base64,'+Buffer.from(localJs).toString('base64'));
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 const paths=[];
 globalThis.fetch=async url=>{
  paths.push(url);
  return reply({success:true,data:url.endsWith('/native-pipeline-drafts')?[{pipeline_id:native}]:{run_id:'run'}});
 };
 try {
  assert.equal((await localApi(''))[0].provider,'native');
  await localApi('/'+native+'/runs',{version:1});
  await assert.rejects(localApi('/'+legacy),/PIPELINE_ENDPOINT_NOT_FOUND/);
  assert.deepEqual(paths.map(url=>url.replace('/voice-api/api/studio/','')),[
   'native-pipeline-drafts',`native-pipeline-drafts/${native}/runs`,'native-pipeline-drafts'
  ]);
 } finally {globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('imported pipeline can open during a BEAM outage but cannot overwrite or run',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 const calls=[];
 globalThis.fetch=async (url,opts)=>{
  calls.push([url,opts.method]);
  if(String(url).endsWith('/imported')) return reply({success:true,data:[{pipeline_id:legacy}]});
  if(String(url).endsWith('/imported/'+legacy)) return reply({success:true,data:{pipeline_id:legacy,document:{nodes:[]}}});
  if(String(url).endsWith('/native-pipeline-drafts')) return reply({success:true,data:[]});
  return reply({success:false},503);
 };
 try{
  assert.equal((await pipelineApi(''))[0].provider,'snapshot');
  const opened=await pipelineApi('/'+legacy);assert.equal(opened.provider,'snapshot');
  assert.deepEqual(opened.document,{nodes:[]});
  await assert.rejects(pipelineApi('/'+legacy+'/runs',{version:1}),/PIPELINE_LEGACY_TRIAL_READ_ONLY/);
  await assert.rejects(pipelineApi('',{pipeline_id:legacy,name:'x',document:{},expected_version:1}),/PIPELINE_LEGACY_TRIAL_READ_ONLY/);
  assert.ok(calls.every(([,method])=>method==='GET'));
 }finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('BEAM permission denial cannot use an imported definition as a fallback',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 const calls=[];
 globalThis.fetch=async url=>{
  calls.push(url);
  return String(url).endsWith('/pipelines') ? reply({success:false,code:'OBJECT_ACCESS_DENIED'},403) : reply({success:true,data:[]});
 };
 try{
  await assert.rejects(pipelineApi(''),/DATA_STUDIO_FORBIDDEN/);
  assert.ok(!calls.some(url=>String(url).endsWith('/imported')));
 }finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('authentication errors do not downgrade to partial pipeline catalog',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).includes('native-pipeline-drafts')?reply({success:false,code:'AUTH_REQUIRED'},401):reply({success:true,data:[]});
 try{await assert.rejects(pipelineApi(''),/AUTH_REQUIRED/);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('malformed legacy catalog raises a visible partial-catalog notice',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).includes('native-pipeline-drafts')?reply({success:true,data:[{pipeline_id:native}]}):reply({success:true,data:{unexpected:true}});
 try{const rows=await pipelineApi('');assert.deepEqual(rows.notices,['Daftar pipeline lama belum dapat dimuat.']);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});

test('archive catalog masks the legacy copy and archive mutations carry CSRF and version',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;
 globalThis.document={cookie:'core_csrf=test-csrf'};
 const writes=[];
 globalThis.fetch=async (url,opts)=>{
  if(url.endsWith('/archive')){
   writes.push([url,opts.method,opts.headers['X-CSRF-Token'],JSON.parse(opts.body)]);
   return reply({success:true,data:{}});
  }
  const isNative=url.endsWith('/native-pipeline-drafts?include_archive=1');
  return reply({success:true,data:isNative?[{pipeline_id:native,archived:true,can_archive:true}]:[{pipeline_id:native}]});
 };
 try {
  const rows=await pipelineLifecycleCatalog();
  assert.equal(rows.length,1);
  assert.equal(rows[0].provider,'native');
  assert.equal(rows[0].archived,true);
  await setPipelineArchived(native,3,true);
  await setPipelineArchived(native,3,false);
  assert.deepEqual(writes,[true,false].map(archived=>[
   `/voice-api/api/studio/native-pipeline-drafts/${native}/archive`,'POST','test-csrf',{archived,expected_version:3}
  ]));
 }finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
