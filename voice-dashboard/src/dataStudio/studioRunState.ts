export type RunKind = 'pipeline' | 'ingest';
export type StudioRun = { run_id:string; pipeline_id?:string; dataset_id?:string; status:string; created_at?:string|null; started_at?:string|null; finished_at?:string|null; error_code?:string|null; version?:number; provider?:'native'|'legacy'|'snapshot' };
export function runTime(value?:string|null){if(!value)return 0;const normalized=/(?:Z|[+-]\d\d:\d\d)$/.test(value)?value:value+'Z';return Date.parse(normalized)||0;}
export const activeRun = (run?:StudioRun) => !!run && ['QUEUED','RUNNING'].includes(run.status);
export const runLabels:Record<string,string> = {QUEUED:'Menunggu worker',RUNNING:'Sedang berjalan',SUCCEEDED:'Selesai',FAILED:'Gagal',CANCELLED:'Dibatalkan'};
export function currentRun(jobs:StudioRun[],kind:RunKind,id:string):StudioRun|undefined {
  const key=kind==='pipeline'?'pipeline_id':'dataset_id';
  return jobs.filter(job=>job[key]?.toLowerCase()===id.toLowerCase()).sort((a,b)=>Number(activeRun(b))-Number(activeRun(a)) || runTime(b.created_at)-runTime(a.created_at))[0];
}
export function mergeRuns(incoming:StudioRun[],previous:StudioRun[]):StudioRun[] {
  const known=new Map(incoming.map(job=>[job.run_id.toLowerCase(),job]));
  // Recently accepted jobs can precede list visibility; missing is never success.
  for(const job of previous) if(activeRun(job)&&!known.has(job.run_id.toLowerCase())) known.set(job.run_id.toLowerCase(),job);
  return [...known.values()];
}
export type RunSnapshot={jobs:StudioRun[];loading:boolean;error:string;checkedAt:number};
export function storedJobsPath(native=false) {
 return native?'native-connections/stored-jobs':'ingest/jobs';
}
export function createRunStore(kind:RunKind) {
 let snapshot:RunSnapshot={jobs:[],loading:true,error:'',checkedAt:0};
 const tracked=new Set<string>();const listeners=new Set<()=>void>();let timer:ReturnType<typeof setTimeout>|undefined;let controller:AbortController|undefined;let queued=false;
 const nativePipeline=kind==='pipeline' && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS==='YES_LOCAL_ONLY' && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_RUNTIME==='YES_LOCAL_ONLY';
 const nativeIngest=kind==='ingest' && import.meta.env?.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL==='YES_LOCAL_ONLY' && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DIRECT==='YES_LOCAL_ONLY';
 const nativeIngestOnly=nativeIngest && import.meta.env?.VITE_STUDIO_PROVIDER==='postgres';
 const path=kind==='pipeline'?(nativePipeline?'native-pipeline-drafts/jobs':'pipelines/jobs'):storedJobsPath();
 function emit(){for(const listener of listeners)listener();}
 async function request(url:string,signal:AbortSignal){
  const response=await fetch('/voice-api/api/studio/'+url,{credentials:'include',cache:'no-store',signal});
  if(response.status===401)throw Error('AUTH_REQUIRED');
  if(response.status===403)throw Error('DATA_STUDIO_FORBIDDEN');
  const result=await response.json();if(!response.ok||result.success!==true)throw Error(result.code||'JOB_STATUS_UNAVAILABLE');return result.data;
 }
 async function jobList(url:string,signal:AbortSignal,provider?:'native'|'legacy') {
  const data=await request(url,signal);
  if(!Array.isArray(data))throw Error('JOB_STATUS_INVALID');
  return data.filter((job:StudioRun)=>job&&typeof job.run_id==='string'&&typeof job.status==='string')
   .map((job:StudioRun)=>provider?{...job,provider}:job);
 }
 async function poll(){
  if(controller){queued=true;return;}
  if(!listeners.size||document.visibilityState==='hidden')return;
  if(timer)clearTimeout(timer);
  const current=new AbortController();controller=current;let timedOut=false;
  const timeout=setTimeout(()=>{timedOut=true;current.abort();},15000);
  try{
   let jobs:StudioRun[];
   let available=new Set<string>([path]);
   let partialError='';
   if(nativeIngestOnly){
    available=new Set([storedJobsPath(true)]);
    jobs=await jobList(storedJobsPath(true),current.signal,'native');
   }else if(nativeIngest){
    const nativePath=storedJobsPath(true);
    const [local,legacy]=await Promise.allSettled([
     jobList(nativePath,current.signal,'native'),jobList(path,current.signal,'legacy')
    ]);
    for(const result of [local,legacy]) {
     if(result.status==='rejected' && /AUTH_REQUIRED|FORBIDDEN/.test(String(result.reason)))throw result.reason;
    }
    if(local.status==='rejected'&&legacy.status==='rejected')throw local.reason;
    const nativeJobs=local.status==='fulfilled'?local.value:[];
    const nativeIds=new Set(nativeJobs.map(job=>job.run_id.toLowerCase()));
    jobs=[...nativeJobs,...(legacy.status==='fulfilled'?legacy.value.filter(job=>!nativeIds.has(job.run_id.toLowerCase())):[])];
    available=new Set([...(local.status==='fulfilled'?[nativePath]:[]),...(legacy.status==='fulfilled'?[path]:[])]);
    if(available.size<2)partialError='STORED_HISTORY_PARTIAL';
   }else jobs=await jobList(path,current.signal);
   // Recover known active jobs omitted by the bounded list using their exact ID.
   const detailPath=(job:StudioRun)=>nativeIngest?storedJobsPath(job.provider==='native'):path;
   const omitted=snapshot.jobs.filter(job=>(activeRun(job)||tracked.has(job.run_id))&&
    available.has(detailPath(job))&&!jobs.some(row=>row.run_id.toLowerCase()===job.run_id.toLowerCase()));
   const details=await Promise.all(omitted.map(async job=>({
    ...await request(`${detailPath(job)}/${encodeURIComponent(job.run_id)}`,current.signal),provider:job.provider
   })));
   if(current.signal.aborted)return;
   snapshot={jobs:mergeRuns([...jobs,...details],snapshot.jobs),loading:false,error:partialError,checkedAt:Date.now()};emit();
  }catch(failure){if((!current.signal.aborted||timedOut)&&listeners.size){snapshot={...snapshot,jobs:failure instanceof Error&&/AUTH_REQUIRED|HTTP_401|FORBIDDEN/.test(failure.message)?[]:snapshot.jobs,loading:false,error:timedOut?'JOB_STATUS_TIMEOUT':failure instanceof Error?failure.message:'JOB_STATUS_UNAVAILABLE'};emit();}}
  finally{clearTimeout(timeout);if(controller===current)controller=undefined;if(listeners.size&&(!current.signal.aborted||timedOut)){const delay=queued?0:4000;queued=false;timer=setTimeout(()=>void poll(),delay);}}
 }
 function visible(){if(document.visibilityState!=='hidden')void poll();}
 return {
  getSnapshot:()=>snapshot,
  subscribe(listener:()=>void){listeners.add(listener);if(listeners.size===1){document.addEventListener('visibilitychange',visible);void poll();}return()=>{listeners.delete(listener);if(!listeners.size){snapshot={jobs:[],loading:true,error:'',checkedAt:0};queued=false;tracked.clear();controller?.abort();controller=undefined;if(timer)clearTimeout(timer);document.removeEventListener('visibilitychange',visible);}};},
  refresh(){void poll();},
  track(job:StudioRun){if(!listeners.size)return;tracked.add(job.run_id);const prior=snapshot.jobs.find(row=>row.run_id===job.run_id);const accepted={...prior,...job,created_at:prior?.created_at||job.created_at};if(prior&&((prior.status==='RUNNING'&&job.status==='QUEUED')||(!activeRun(prior)&&activeRun(job))))accepted.status=prior.status;snapshot={...snapshot,jobs:[accepted,...snapshot.jobs.filter(row=>row.run_id!==job.run_id)],loading:false};emit();if(listeners.size)void poll();},
 };
}
const stores={pipeline:createRunStore('pipeline'),ingest:createRunStore('ingest')};
export function getRunStore(kind:RunKind){return stores[kind];}
export function trackStudioRun(kind:RunKind,job:StudioRun){stores[kind].track({...job,created_at:job.created_at||new Date().toISOString()});}
