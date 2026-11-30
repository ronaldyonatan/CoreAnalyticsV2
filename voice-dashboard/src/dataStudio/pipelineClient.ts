const legacyBase='/voice-api/api/studio/pipelines';
const nativeBase='/voice-api/api/studio/native-pipeline-drafts';
export const pipelineDraftTrial=import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS==='YES_LOCAL_ONLY';
export const nativePipelineRuntime=pipelineDraftTrial && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_RUNTIME==='YES_LOCAL_ONLY';
export const nativePipelineDirect=nativePipelineRuntime && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DIRECT==='YES_LOCAL_ONLY';
const nativeProviderTrial=import.meta.env?.VITE_STUDIO_PROVIDER==='postgres';
export type PipelineProvider='native'|'legacy'|'snapshot';
type Provider=PipelineProvider;
type PipelineSummary={pipeline_id:string;provider?:Provider;archived?:boolean;can_archive?:boolean};
export type PipelineCatalog<T=PipelineSummary>=T[] & {notices?:string[]};
const providers=new Map<string,Provider>();

async function request<T>(url:string,method:string,body:unknown,signal?:AbortSignal):Promise<T> {
  const cookie=document.cookie.split('; ').find(item=>item.startsWith('core_csrf='));
  const response=await fetch(url,{method,credentials:'include',cache:'no-store',signal,
    headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':cookie?decodeURIComponent(cookie.slice(10)):''},
    body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401)throw Error('AUTH_REQUIRED');
  if(response.status===403)throw Error('DATA_STUDIO_FORBIDDEN');
  let result;
  try{result=await response.json();}catch{throw Error(response.status===404?'PIPELINE_ENDPOINT_NOT_FOUND':'PIPELINE_RESPONSE_INVALID');}
  if(!response.ok||result.success!==true)throw Error(result.code||'PIPELINE_METADATA_UNAVAILABLE');
  return result.data as T;
}

async function catalog(signal?:AbortSignal, includeArchive=false):Promise<PipelineCatalog> {
  const nativeCatalog=includeArchive?nativeBase+'?include_archive=1':nativeBase;
  const read=async (base:string)=>{
    const rows=await request<PipelineSummary[]>(base,'GET',undefined,signal);
    if(!Array.isArray(rows))throw Error('PIPELINE_METADATA_UNAVAILABLE');
    return rows;
  };
  if(nativeProviderTrial){
    const rows=(await read(nativeCatalog)).map(row=>({...row,provider:'native' as const}));
    providers.clear();
    for(const row of rows) if(typeof row.pipeline_id==='string')providers.set(row.pipeline_id.toLowerCase(),'native');
    return rows;
  }
  const [legacy,native]=await Promise.allSettled([
    read(legacyBase),read(nativeCatalog),
  ]);
  for(const result of [legacy,native]) if(result.status==='rejected'&&/AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(result.reason)))throw result.reason;
  const old=legacy.status==='fulfilled'&&Array.isArray(legacy.value)?legacy.value:[];
  const local=native.status==='fulfilled'&&Array.isArray(native.value)?native.value:[];
  const markedNative=local.map(row=>({...row,provider:'native' as const}));
  const nativeIds=new Set(markedNative.map(row=>String(row.pipeline_id).toLowerCase()));
  const markedLegacy=old.filter(row=>!nativeIds.has(String(row.pipeline_id).toLowerCase())).map(row=>({...row,provider:'legacy' as const}));
  let snapshots:PipelineSummary[]=[];
  if(legacy.status==='rejected'){
    try {
      const imported=await read(nativeBase+'/imported');
      snapshots=imported.filter(row=>typeof row.pipeline_id==='string'&&!nativeIds.has(row.pipeline_id.toLowerCase()))
        .map(row=>({...row,provider:'snapshot'}));
    } catch(error) {
      if(/AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(error))) throw error;
    }
  }
  if(legacy.status==='rejected'&&native.status==='rejected'&&!snapshots.length)throw legacy.reason;
  const rows=[...markedNative,...markedLegacy,...snapshots];
  for(const row of rows) if(typeof row.pipeline_id==='string' && row.provider)providers.set(row.pipeline_id.toLowerCase(),row.provider);
  const notices:string[]=[];
  if(legacy.status==='rejected')notices.push('Daftar pipeline lama belum dapat dimuat.');
  if(native.status==='rejected')notices.push('Daftar pipeline native belum dapat dimuat.');
  if(snapshots.length)notices.push('Salinan pipeline lama dari PostgreSQL tersedia untuk ditinjau.');
  return Object.assign(rows,{notices});
}

async function provider(id:string,signal?:AbortSignal):Promise<Provider> {
  const key=id.toLowerCase();
  if(!providers.has(key))await catalog(signal);
  const value=providers.get(key);
  if(!value)throw Error('PIPELINE_ENDPOINT_NOT_FOUND');
  return value;
}

export async function pipelineLifecycleCatalog<T>(signal?:AbortSignal):Promise<PipelineCatalog<T>> {
  return await catalog(signal,true) as PipelineCatalog<T>;
}

export async function setPipelineArchived(id:string,version:number,archived:boolean):Promise<void> {
  await request(nativeBase+'/'+encodeURIComponent(id)+'/archive','POST',{archived,expected_version:version});
}

export async function pipelineApi<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T> {
  if(!pipelineDraftTrial)return request<T>(legacyBase+path,body===undefined?'GET':'POST',body,signal);
  if(path==='/status'&&body===undefined)return {metadata_ready:true} as T;
  if(path===''&&body===undefined)return await catalog(signal) as T;
  if(path===''&&body!==undefined){
    const draft=body as {name:string;document:unknown;pipeline_id:string|null;expected_version:number};
    if(draft.pipeline_id && await provider(draft.pipeline_id,signal)!=='native')throw Error('PIPELINE_LEGACY_TRIAL_READ_ONLY');
    const data=await request<{pipeline_id:string}>(nativeBase+(draft.pipeline_id?'/'+encodeURIComponent(draft.pipeline_id):''),
      draft.pipeline_id?'PUT':'POST',{name:draft.name,document:draft.document,expected_version:draft.expected_version},signal);
    if(data&&typeof data.pipeline_id==='string')providers.set(data.pipeline_id.toLowerCase(),'native');
    return {...data,provider:'native'} as T;
  }
  const detail=/^\/([0-9a-f-]{36})$/i.exec(path);
  if(detail&&body===undefined){
    const which=await provider(detail[1],signal);
    const base=which==='snapshot'?nativeBase+'/imported':which==='native'?nativeBase:legacyBase;
    const data=await request<Record<string,unknown>>(base+path,'GET',undefined,signal);
    return {...data,provider:which} as T;
  }
  const run=/^\/([0-9a-f-]{36})\/runs$/i.exec(path);
  if(run&&body!==undefined){
    if(await provider(run[1],signal)!=='native')throw Error('PIPELINE_LEGACY_TRIAL_READ_ONLY');
    if(!nativePipelineRuntime)throw Error('PIPELINE_NATIVE_RUNTIME_UNAVAILABLE');
    return request<T>(nativeBase+path,'POST',body,signal);
  }
  if(nativePipelineRuntime && /^\/jobs(?:\/[0-9a-f-]{36}(?:\/cancel)?)?$/i.test(path))
    return request<T>(nativeBase+path,body===undefined?'GET':'POST',body,signal);
  throw Error('PIPELINE_NATIVE_RUNTIME_UNAVAILABLE');
}
