import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../src/dataStudio/schedulerClient.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText
 .replaceAll('import.meta.env?.',"({VITE_STUDIO_NATIVE_SCHEDULER:'YES_LOCAL_ONLY'}).");
const {schedulerApi}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
function reply(data,status=200){return {ok:status===200,json:async()=>data};}
test('native and legacy schedules remain visible together',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>reply({success:true,data:[{schedule_id:String(url).includes('native-scheduler')?'native':'legacy'}]});
 try{const rows=await schedulerApi('');assert.deepEqual(rows.map(row=>[row.schedule_id,row.provider]),[['native','native'],['legacy','legacy']]);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('one unavailable catalog does not erase the other',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).endsWith('/imported')?reply({success:true,data:[]}):String(url).includes('native-scheduler')?reply({success:true,data:[{schedule_id:'native'}]}):reply({success:false},503);
 try{const rows=await schedulerApi('');assert.equal(rows[0].schedule_id,'native');assert.deepEqual(rows.notices,['Jadwal lama belum dapat dimuat.']);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('a migrated schedule appears only once and stays on PostgreSQL',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>reply({success:true,data:[
   String(url).includes('native-scheduler')?{schedule_id:'abc',enabled:false}:{schedule_id:'ABC',enabled:true}
 ]});
 try {
  const rows=await schedulerApi('');
  assert.deepEqual([...rows],[{schedule_id:'abc',enabled:false,provider:'native'}]);
 } finally {globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('a BEAM outage can show stored schedule metadata without a live or active status',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).endsWith('/imported')
  ?reply({success:true,data:[{schedule_id:'old',enabled:true,next_run_at:'2026-11-01T00:00:00Z'}]})
  :reply({success:false},503);
 try {
  const rows=await schedulerApi('');
  assert.deepEqual([...rows],[{schedule_id:'old',provider:'snapshot',enabled:false,next_run_at:null}]);
  assert.ok(rows.notices.some(notice=>notice.includes('Snapshot')));
 } finally {globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('session failure cannot be downgraded to a partial catalog',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 globalThis.fetch=async url=>String(url).includes('native-scheduler')?reply({success:false,code:'AUTH_REQUIRED'},401):reply({success:true,data:[]});
 try{await assert.rejects(schedulerApi(''),/AUTH_REQUIRED/);}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('native toggle stays on native endpoint and includes CSRF',async()=>{
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:'core_csrf=token'};
 let captured;globalThis.fetch=async (url,options)=>{captured={url,options};return reply({success:true,data:{enabled:true}});};
 try{await schedulerApi('/id/toggle',{enabled:true},undefined,true);assert.match(captured.url,/native-scheduler\/id\/toggle$/);assert.equal(captured.options.headers['X-CSRF-Token'],'token');}
 finally{globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
test('PostgreSQL provider uses native endpoints for reads and writes',async()=>{
 const localJs=js.replaceAll("VITE_STUDIO_NATIVE_SCHEDULER:'YES_LOCAL_ONLY'","VITE_STUDIO_NATIVE_SCHEDULER:'YES_LOCAL_ONLY',VITE_STUDIO_PROVIDER:'postgres'");
 const {schedulerApi:localApi}=await import('data:text/javascript;base64,'+Buffer.from(localJs).toString('base64'));
 const oldFetch=globalThis.fetch,oldDoc=globalThis.document;globalThis.document={cookie:''};
 const requests=[];
 globalThis.fetch=async (url,options)=>{
  requests.push(url);
  return reply({success:true,data:options.method==='GET'?[{schedule_id:'id'}]:{enabled:false}});
 };
 try {
  assert.equal((await localApi(''))[0].provider,'native');
  await localApi('/history');
  await localApi('/id/toggle',{enabled:false});
  assert.deepEqual(requests.map(url=>url.replace('/voice-api/api/studio/','')),[
   'native-scheduler','native-scheduler/history','native-scheduler/id/toggle'
  ]);
 } finally {globalThis.fetch=oldFetch;globalThis.document=oldDoc;}
});
