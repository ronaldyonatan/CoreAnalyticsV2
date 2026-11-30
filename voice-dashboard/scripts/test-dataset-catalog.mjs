import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

test('PostgreSQL provider reads only native datasets, outputs and pipeline inputs',async()=>{
 const source=await readFile(new URL('../src/dataStudio/datasetCatalog.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText
  .replaceAll('import.meta.env?.',"({VITE_STUDIO_PROVIDER:'postgres'}).");
 const local=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const oldFetch=globalThis.fetch;
 const paths=[];
 globalThis.fetch=async url=>{paths.push(url);return reply({success:true,data:[]});};
 try {
  await local.loadDatasetCatalog();
  await local.loadDirectSources();
  assert.deepEqual(paths.map(url=>url.replace('/voice-api/api/studio/','')),[
   'native-connections/dataset-catalog','native-connections/stored-datasets',
   'native-pipeline-outputs','native-connections/dataset-catalog?visibility=all'
  ]);
 } finally {globalThis.fetch=oldFetch;}
});
import { parquetDatasets,loadDatasetCatalog,parquetPreviewUrl,isNativePipelineOutput } from '../src/dataStudio/datasetCatalog.ts';
const output={output_version_id:'ABC00000-0000-4000-8000-000000000001',output_name:'Result',pipeline_name:'Sales',version:3,row_count:5000,run_id:'00000000-0000-4000-8000-000000000002'};
const direct={dataset_id:'DEF00000-0000-4000-8000-000000000003',dataset_name:'Direct',access_mode:'DIRECT'};
function reply(data,status=200){return {ok:status===200,status,json:async()=>data};}
test('Parquet versions retain their immutable identity, total rows, and pipeline version',()=>{
 const rows=parquetDatasets([output,{...output,output_version_id:'00000000-0000-4000-8000-000000000004'}]);
 assert.equal(rows[0].dataset_id,output.output_version_id.toLowerCase());assert.equal(rows[0].access_mode,'PARQUET');assert.equal(rows[0].row_count,5000);assert.equal(rows[0].version,3);assert.notEqual(rows[0].dataset_id,rows[1].dataset_id);
});
test('catalog merges Direct and Parquet while keeping both sources independent',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>reply({success:true,data:String(url).endsWith('/outputs') ? [output]:[direct]});
 try {const result=await loadDatasetCatalog();assert.equal(result.items.length,2);assert.deepEqual(result.notices,[]);assert.equal(result.items[0].dataset_id,direct.dataset_id.toLowerCase());}finally{globalThis.fetch=previous;}
});
test('unavailable output metadata does not hide working Direct datasets',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>String(url).endsWith('/outputs') ? reply({success:false,code:'PIPELINE_SCHEMA_REQUIRED'},503):reply({success:true,data:[direct]});
 try {const result=await loadDatasetCatalog();assert.equal(result.items.length,1);assert.equal(result.notices.length,1);}finally{globalThis.fetch=previous;}
});
test('Parquet stays browsable if the Direct catalog is unavailable',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>String(url).endsWith('/outputs') ? reply({success:true,data:[output]}):reply({success:false},503);
 try {const result=await loadDatasetCatalog();assert.equal(result.items[0].access_mode,'PARQUET');assert.equal(result.notices.length,1);}finally{globalThis.fetch=previous;}
});
test('malformed output metadata leaves the Direct catalog available with a notice',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>String(url).endsWith('/outputs') ? reply({success:true,data:[{output_name:'incomplete'}]}):reply({success:true,data:[direct]});
 try {const result=await loadDatasetCatalog();assert.equal(result.items.length,1);assert.equal(result.items[0].dataset_id,direct.dataset_id.toLowerCase());assert.equal(result.notices.length,1);}finally{globalThis.fetch=previous;}
});
test('malformed Direct metadata leaves the output catalog available with a notice',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>String(url).endsWith('/outputs') ? reply({success:true,data:[output]}):reply({success:true,data:[{}]});
 try {const result=await loadDatasetCatalog();assert.equal(result.items.length,1);assert.equal(result.items[0].access_mode,'PARQUET');assert.equal(result.notices.length,1);}finally{globalThis.fetch=previous;}
});
test('session loss is never downgraded to a partial catalog warning',async()=>{
 const previous=globalThis.fetch;globalThis.fetch=async url=>String(url).endsWith('/outputs') ? reply({success:false,code:'AUTH_REQUIRED'},401):reply({success:true,data:[direct]});
 try {await assert.rejects(loadDatasetCatalog(),/AUTH_REQUIRED/);}finally{globalThis.fetch=previous;}
});
test('page navigation uses the output ID endpoint and carries no storage path',()=>{
 assert.equal(parquetPreviewUrl('output-id',100),'/voice-api/api/studio/pipelines/outputs/output-id/preview?page=100');
});
test('native output keeps its identity and uses the native preview endpoint',()=>{
 const native=parquetDatasets([output],true)[0];
 assert.equal(native.dataset_id,output.output_version_id.toLowerCase());
 assert.equal(isNativePipelineOutput(native),true);
 assert.equal(isNativePipelineOutput(parquetDatasets([output])[0]),false);
 assert.equal(parquetPreviewUrl(native.dataset_id,2,true),`/voice-api/api/studio/native-pipeline-outputs/${native.dataset_id}/preview?page=2`);
});
test('native trial merges Direct, STORED and both output catalogs without hiding legacy datasets',async()=>{
 const source=await readFile(new URL('../src/dataStudio/datasetCatalog.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText.replaceAll(
   'import.meta.env?.',"({VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_DRAFTS:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_RUNTIME:'YES_LOCAL_ONLY',VITE_STUDIO_NATIVE_PIPELINE_DIRECT:'YES_LOCAL_ONLY'})."
 );
 const catalog=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const nativeDirect={...direct,dataset_id:'00000000-0000-4000-8000-000000000005',origin_type:'NATIVE_DIRECT'};
 const nativeOutput={...output,output_version_id:'00000000-0000-4000-8000-000000000006'};
 const nativeStored={...direct,dataset_id:'00000000-0000-4000-8000-000000000007',origin_type:'NATIVE_STORED',access_mode:'STORED'};
 const previous=globalThis.fetch;
 globalThis.fetch=async url=>{
  const path=String(url);
  if(path.endsWith('/native-pipeline-outputs'))return reply({success:true,data:[nativeOutput]});
  if(path.endsWith('/native-connections/stored-datasets'))return reply({success:true,data:[nativeStored]});
  if(path.endsWith('/native-connections/dataset-catalog'))return reply({success:true,data:[nativeDirect]});
  if(path.endsWith('/pipelines/outputs'))return reply({success:true,data:[output]});
  return reply({success:true,data:[direct]});
 };
 try{
  const result=await catalog.loadDatasetCatalog(undefined,true);
  assert.equal(result.items.length,5);
  assert.equal(catalog.isNativeStoredDataset(result.items.find(row=>row.dataset_id===nativeStored.dataset_id)),true);
  assert.equal(result.items.find(row=>row.dataset_id===nativeOutput.output_version_id).origin_type,'NATIVE_ETL_PIPELINE');
  assert.ok(result.items.some(row=>row.dataset_id===direct.dataset_id.toLowerCase()));
  assert.deepEqual(result.notices,[]);
 }finally{globalThis.fetch=previous;}
});
test('native and legacy catalog identifiers match regardless of UUID case',async()=>{
 const source=await readFile(new URL('../src/dataStudio/datasetCatalog.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText.replaceAll('import.meta.env?.',"({VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL:'YES_LOCAL_ONLY'}).");
 const catalog=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const previous=globalThis.fetch;
 globalThis.fetch=async url=>String(url).endsWith('/native-connections/dataset-catalog') ? reply({success:true,data:[{...direct,origin_type:'NATIVE_DIRECT'}]}) : String(url).endsWith('/outputs') ? reply({success:true,data:[]}) : reply({success:true,data:[direct]});
 try {const result=await catalog.loadDatasetCatalog(undefined,true);assert.equal(result.items.length,1);assert.equal(result.items[0].origin_type,'NATIVE_DIRECT');}finally{globalThis.fetch=previous;}
});
test('DataFlow can select a native source and use its own preview route during a BEAM outage',async()=>{
 const source=await readFile(new URL('../src/dataStudio/datasetCatalog.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText.replaceAll('import.meta.env?.',"({VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL:'YES_LOCAL_ONLY'}).");
 const catalog=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const previous=globalThis.fetch;
 const native={...direct,origin_type:'NATIVE_DIRECT',connection_id:'source-id'};
 globalThis.fetch=async url=>String(url).endsWith('/native-connections/dataset-catalog?visibility=all')
   ? reply({success:true,data:[native,{...native,dataset_id:'ignored',access_mode:'STORED'}]})
   : reply({success:false},503);
 try{
  const {items,notice}=await catalog.loadDirectSources();
  assert.equal(items.length,1);
  assert.ok(notice);
  assert.deepEqual(catalog.datasetSourcePreview(items[0],items[0].dataset_id),{
    url:`/voice-api/api/studio/native-connections/source-id/direct-datasets/${items[0].dataset_id}/preview`,method:'POST',
  });
 }finally{globalThis.fetch=previous;}
});

test('Datasets shows PostgreSQL snapshots on BEAM failure and restores the live list on recovery', async () => {
 const source=await readFile(new URL('../src/dataStudio/datasetCatalog.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText.replaceAll('import.meta.env?.',"({VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL:'YES_LOCAL_ONLY'}).");
 const catalog=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const previous=globalThis.fetch;
 const snapshot={...direct,origin_type:'BEAM_DATASET_SNAPSHOT',storage_status:'SNAPSHOT'};
 let beamStatus=503;
 let snapshotRequests=0;
 globalThis.fetch=async url=>{
  const path=String(url);
  if(path.endsWith('/dataset-snapshots')) {
   snapshotRequests++;
   return reply({success:true,data:[snapshot]});
  }
  if(path.endsWith('/datasets')) return beamStatus===200 ? reply({success:true,data:[direct]}) : reply({success:false},beamStatus);
  return reply({success:true,data:[]});
 };
 try {
  const load=()=>catalog.loadDatasetCatalog(undefined,true,{fallbackToSnapshot:true});
  const offline=await load();
  assert.equal(catalog.isDatasetSnapshot(offline.items[0]),true);
  assert.match(offline.notices[0],/snapshot/);
  beamStatus=200;
  const online=await load();
  assert.equal(catalog.isDatasetSnapshot(online.items[0]),false);
  beamStatus=403;
  await assert.rejects(load,/DATA_STUDIO_FORBIDDEN/);
  assert.equal(snapshotRequests,1);
 }finally{globalThis.fetch=previous;}
});
