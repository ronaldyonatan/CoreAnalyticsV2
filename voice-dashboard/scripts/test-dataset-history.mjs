import test from 'node:test';
import assert from 'node:assert/strict';
import { datasetRunTarget, enqueueDatasetRun } from '../src/dataStudio/datasetHistoryApi.ts';
const id='11111111-1111-4111-8111-111111111111';
const pipeline='22222222-2222-4222-8222-222222222222';
const row={dataset_id:id,dataset_name:'Finance',connection_name:'Finance ETL',access_mode:'STORED'};
const reply=data=>({ok:true,json:async()=>({success:true,data})});

test('run targets distinguish STORED dataset UUID from ETL pipeline UUID',()=>{
 assert.deepEqual(datasetRunTarget(row),{type:'STORED',id,name:'Finance'});
 assert.deepEqual(datasetRunTarget({...row,access_mode:'PARQUET',pipeline_id:pipeline}),{type:'PIPELINE',id:pipeline,name:'Finance ETL'});
 assert.equal(datasetRunTarget({...row,access_mode:'DIRECT'}),null);
 assert.equal(datasetRunTarget({...row,access_mode:'PARQUET'}),null);
});
test('STORED Run now queues once with CSRF and propagates duplicate-run rejection',async()=>{
 const previous=globalThis.fetch, doc=globalThis.document;
 globalThis.document={cookie:'core_csrf=csrf-value'};
 const calls=[];
 globalThis.fetch=async(url,options)=>{calls.push({url,options});return reply({run_id:id})};
 try{
  assert.deepEqual(await enqueueDatasetRun(datasetRunTarget(row),new AbortController().signal),{run_id:id});
  assert.equal(calls.length,1);assert.equal(calls[0].url,`/voice-api/api/studio/datasets/${id}/ingest`);
  assert.equal(calls[0].options.method,'POST');assert.equal(calls[0].options.credentials,'include');assert.equal(calls[0].options.headers['X-CSRF-Token'],'csrf-value');assert.deepEqual(JSON.parse(calls[0].options.body),{});
  globalThis.fetch=async()=>({ok:false,json:async()=>({success:false,code:'INGEST_ALREADY_PENDING'})});
  await assert.rejects(enqueueDatasetRun(datasetRunTarget(row),new AbortController().signal),/INGEST_ALREADY_PENDING/);
 }finally{globalThis.fetch=previous;if(doc===undefined)delete globalThis.document;else globalThis.document=doc;}
});
test('ETL Run now resolves latest version and submits to pipeline, never to output UUID',async()=>{
 const previous=globalThis.fetch,doc=globalThis.document;globalThis.document={cookie:'core_csrf=token'};
 const calls=[];globalThis.fetch=async(url,options)=>{calls.push({url,options});return reply(options.method==='GET'?{version:7}:{run_id:id})};
 const target=datasetRunTarget({...row,access_mode:'PARQUET',pipeline_id:pipeline,version:2});
 try{
  await enqueueDatasetRun(target,new AbortController().signal);
  assert.deepEqual(calls.map(x=>x.url),[`/voice-api/api/studio/pipelines/${pipeline}`,`/voice-api/api/studio/pipelines/${pipeline}/runs`]);
  const body=JSON.parse(calls[1].options.body);assert.equal(body.version,7);assert.match(body.request_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  calls.length=0;globalThis.fetch=async(url,options)=>{calls.push({url,options});return reply({version:0})};
  await assert.rejects(enqueueDatasetRun(target,new AbortController().signal),/PIPELINE_NOT_READY/);assert.equal(calls.length,1);
 }finally{globalThis.fetch=previous;if(doc===undefined)delete globalThis.document;else globalThis.document=doc;}
});
