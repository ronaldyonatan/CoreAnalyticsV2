import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../src/dataStudio/dashboardPersistence.ts',import.meta.url),'utf8');
const chartSource=await readFile(new URL('../src/dataStudio/visualization/chartTypes.ts',import.meta.url),'utf8');
const chartJs=ts.transpileModule(chartSource,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText;
const chartUrl='data:text/javascript;base64,'+Buffer.from(chartJs).toString('base64');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText
  .replace("'./visualization/chartTypes'",JSON.stringify(chartUrl));
const loadWithProvider=async enabled=>import('data:text/javascript;base64,'+Buffer.from(js.replace("import { nativeProviderTrial } from './datasetCatalog';",`const nativeProviderTrial = ${enabled};`)).toString('base64'));
const {hydrateDashboard,dashboardApi,DashboardApiError,loadLobbyDashboards,dashboardDesignerPath}=await loadWithProvider(false);
const doc={version:2,pages:[],frames:[],blocks:[],cards:[{chart_id:'chart-1'}],style:{}};
test('opening and editing a dashboard keeps its original storage provider',()=>{
  assert.equal(dashboardDesignerPath(true,'native/id'),'/native-designer/dashboards/native%2Fid');
  assert.equal(dashboardDesignerPath(false,'legacy/id'),'/designer/dashboards/legacy%2Fid');
});
for (const [native,chartPath,columnPath] of [
  [true,'/native-charts/chart-1','/native-chart-query/datasets/data-1/columns?kind=DIRECT'],
  [false,'/charts/chart-1','/charts/datasets/data-1/columns?kind=DIRECT'],
]) test(`dashboard hydration uses ${native?'native':'legacy'} chart endpoints`,async()=>{
  const previous=globalThis.fetch;const calls=[];
  globalThis.fetch=async url=>{calls.push(url);return {ok:true,json:async()=>({success:true,data:calls.length===1?{chart_id:'chart-1',config:{dataset_id:'data-1',dataset_kind:'DIRECT'}}:{columns:[{name:'amount',type:'integer'}]}})};};
  try {const loaded=await hydrateDashboard('test',doc,undefined,native);assert.equal(loaded.charts['chart-1'].columns[0].name,'amount');assert.ok(calls[0].endsWith(chartPath));assert.ok(calls[1].endsWith(columnPath));}
  finally {globalThis.fetch=previous;}
});
test('dashboard permission errors retain HTTP status for catalog access checks',async()=>{
  const previous=globalThis.fetch;
  globalThis.fetch=async()=>({ok:false,status:403,json:async()=>({success:false,code:'DASHBOARD_ACCESS_DENIED'})});
  try {await assert.rejects(dashboardApi('/native-designer/dashboards'), error => error instanceof DashboardApiError && error.status===403 && error.message==='DASHBOARD_ACCESS_DENIED');}
  finally {globalThis.fetch=previous;}
});
test('folder keeps saved legacy dashboards and owner native drafts together',async()=>{
  const previous=globalThis.fetch;const calls=[];
  globalThis.fetch=async url=>{calls.push(url);const native=String(url).includes('/native-designer/');
    return {ok:true,status:200,json:async()=>({success:true,data:native?[{dashboard_id:'native',name:'Draft',version:1}]:[{dashboard_id:'legacy',dashboard_name:'Saved',version:2}]})};};
  try {const {entries,notices}=await loadLobbyDashboards(true);
    assert.deepEqual(entries.map(row=>[row.dashboard_id,row.provider]),[['legacy','legacy'],['native','native']]);
    assert.deepEqual(notices,[]);assert.equal(calls.length,2);
  } finally {globalThis.fetch=previous;}
});
test('an unavailable source gives a notice without hiding the other dashboard list',async()=>{
  const previous=globalThis.fetch;
  globalThis.fetch=async url=>String(url).includes('/native-designer/')
    ? {ok:false,status:503,json:async()=>({success:false})}
    : {ok:true,status:200,json:async()=>({success:true,data:[{dashboard_id:'legacy',dashboard_name:'Saved',version:2}]})};
  try {const {entries,notices}=await loadLobbyDashboards(true);assert.equal(entries.length,1);assert.equal(notices.length,1);}
  finally {globalThis.fetch=previous;}
});
test('a denied native catalog is not treated as a partial success',async()=>{
  const previous=globalThis.fetch;
  globalThis.fetch=async url=>String(url).includes('/native-designer/')
    ? {ok:false,status:403,json:async()=>({success:false,code:'DASHBOARD_ACCESS_DENIED'})}
    : {ok:true,status:200,json:async()=>({success:true,data:[]})};
  try {await assert.rejects(loadLobbyDashboards(true),error=>error instanceof DashboardApiError && error.status===403);}
  finally {globalThis.fetch=previous;}
});
test('legacy-only folder does not call the native gateway',async()=>{
  const previous=globalThis.fetch;const calls=[];
  globalThis.fetch=async url=>{calls.push(url);return {ok:true,status:200,json:async()=>({success:true,data:[]})};};
  try {await loadLobbyDashboards(false);assert.equal(calls.length,1);assert.ok(calls[0].endsWith('/designer/dashboards'));}
  finally {globalThis.fetch=previous;}
});

test('PostgreSQL mode loads only native dashboards and never queries BEAM',async()=>{
  const {loadLobbyDashboards: load}=await loadWithProvider(true);
  const previous=globalThis.fetch;const calls=[];
  globalThis.fetch=async url=>{calls.push(String(url));return {ok:true,status:200,json:async()=>({success:true,data:[{dashboard_id:'native',name:'Draft',version:1}]})};};
  try {const {entries}=await load(true);assert.equal(entries.length,1);assert.equal(entries[0].provider,'native');assert.equal(calls.length,1);assert.ok(calls[0].endsWith('/native-designer/dashboards/folder'));}
  finally {globalThis.fetch=previous;}
});
