import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { activeRun, currentRun, mergeRuns, runTime, createRunStore } from '../src/dataStudio/studioRunState.ts';
const queued={run_id:'new',pipeline_id:'p',status:'QUEUED',created_at:'2026-11-16T10:00:00'};
const done={run_id:'old',pipeline_id:'p',status:'SUCCEEDED',created_at:'2026-11-16T11:00:00'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('active jobs take precedence over newer finished jobs and scope to the right object',()=>{
 assert.equal(currentRun([done,queued],'pipeline','P').run_id,'new');
 assert.equal(currentRun([done,{...queued,dataset_id:'d'}],'ingest','d').run_id,'new');
 assert.equal(currentRun([done,queued],'pipeline','another'),undefined);
 assert.equal(activeRun(queued),true);assert.equal(activeRun(done),false);
 assert.equal(runTime('2026-11-16T10:00:00'),Date.parse('2026-11-16T10:00:00Z'));
});
test('absence from bounded list never fabricates completion; authoritative terminal state replaces queued',()=>{
 assert.equal(mergeRuns([done],[queued]).find(item=>item.run_id==='new').status,'QUEUED');
 assert.equal(mergeRuns([{...queued,status:'FAILED'}],[queued])[0].status,'FAILED');
});
function setup(t,fetch){const previousFetch=globalThis.fetch,previousDocument=globalThis.document;globalThis.fetch=fetch;globalThis.document={visibilityState:'visible',addEventListener(){},removeEventListener(){}};return ()=>{globalThis.fetch=previousFetch;if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;};}
test('multiple views share a single poll request and unsubscribe clears private state',async t=>{
 let calls=0;const restore=setup(t,async()=>{calls++;return {ok:true,json:async()=>({success:true,data:[queued]})};});
 const store=createRunStore('pipeline');const close1=store.subscribe(()=>{}),close2=store.subscribe(()=>{});t.after(()=>{close1();close2();restore();});await tick();
 assert.equal(calls,1);assert.equal(store.getSnapshot().jobs[0].status,'QUEUED');
 close1();assert.equal(store.getSnapshot().jobs.length,1);close2();assert.deepEqual(store.getSnapshot().jobs,[]);
});
test('accepted run is visible immediately and exact job lookup reconciles bounded-list omission',async t=>{
 const requested=[];const restore=setup(t,async url=>{requested.push(url);return {ok:true,json:async()=>({success:true,data:url.endsWith('/jobs')?[]:{...queued,status:'RUNNING'}})};});
 const store=createRunStore('pipeline');const close=store.subscribe(()=>{});t.after(()=>{close();restore();});
 store.track(queued);assert.equal(store.getSnapshot().jobs[0].status,'QUEUED');await tick();await tick();
 assert.equal(store.getSnapshot().jobs.find(item=>item.run_id==='new').status,'RUNNING');
 assert(requested.some(url=>url.endsWith('/jobs/new')));
 store.track(queued);assert.equal(store.getSnapshot().jobs.find(item=>item.run_id==='new').status,'RUNNING');
});
test('poll failures retain known active state and report unavailable status',async t=>{
 const restore=setup(t,async()=>{throw Error('NETWORK_FAILED');});const store=createRunStore('ingest');const close=store.subscribe(()=>{});t.after(()=>{close();restore();});
 store.track({...queued,dataset_id:'d'});await tick();assert.equal(store.getSnapshot().jobs[0].status,'QUEUED');assert.equal(store.getSnapshot().error,'NETWORK_FAILED');
});
test('a BEAM outage still shows PostgreSQL STORED jobs and resolves their details there',async t=>{
 const source=await readFile(new URL('../src/dataStudio/studioRunState.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText
  .replaceAll('import.meta.env?.',"({VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_DIRECT:'YES_LOCAL_ONLY'}).");
 const {createRunStore:nativeStore}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const requested=[];
 const run={run_id:'new',dataset_id:'d',status:'QUEUED'};
 let listed=true;
 const restore=setup(t,async url=>{
  requested.push(url);
  if(url.includes('/ingest/'))throw Error('NETWORK_FAILED');
  const data=url.endsWith('/new')?{...run,status:'RUNNING'}:listed?[run]:[];
  return {ok:true,json:async()=>({success:true,data})};
 });
 const store=nativeStore('ingest');
 const close=store.subscribe(()=>{});
 t.after(()=>{close();restore();});
 await tick();
 assert.equal(store.getSnapshot().jobs[0].provider,'native');
 assert.equal(store.getSnapshot().error,'STORED_HISTORY_PARTIAL');
 listed=false;
 store.refresh();
 await tick();
 assert.equal(store.getSnapshot().jobs[0].status,'RUNNING');
 assert(requested.some(url=>url.endsWith('/native-connections/stored-jobs/new')));
 assert(!requested.some(url=>url.endsWith('/ingest/jobs/new')));
});
