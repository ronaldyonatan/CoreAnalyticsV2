export type RunKind = 'pipeline' | 'ingest';
export type StudioRun = { run_id:string; pipeline_id?:string; dataset_id?:string; status:string; created_at?:string|null; started_at?:string|null; finished_at?:string|null; error_code?:string|null; version?:number };
export function runTime(value?:string|null){if(!value)return 0;const normalized=/(?:Z|[+-]\d\d:\d\d)$/.test(value)?value:value+'Z';return Date.parse(normalized)||0;}
export const activeRun = (run?:StudioRun) => !!run && ['QUEUED','RUNNING'].includes(run.status);
export const runLabels:Record<string,string> = {QUEUED:'Menunggu worker',RUNNING:'Sedang berjalan',SUCCEEDED:'Selesai',FAILED:'Gagal',CANCELLED:'Dibatalkan'};
export function currentRun(jobs:StudioRun[],kind:RunKind,id:string):StudioRun|undefined {
  const key=kind==='pipeline'?'pipeline_id':'dataset_id';
  return jobs.filter(job=>job[key]?.toLowerCase()===id.toLowerCase()).sort((a,b)=>Number(activeRun(b))-Number(activeRun(a)) || runTime(b.created_at)-runTime(a.created_at))[0];
}
export function mergeRuns(incoming:StudioRun[],previous:StudioRun[]):StudioRun[] {
  const known=new Map(incoming.map(job=>[job.run_id,job]));
  // Recently accepted jobs can precede list visibility; missing is never success.
  for(const job of previous) if(activeRun(job)&&!known.has(job.run_id)) known.set(job.run_id,job);
  return [...known.values()];
}
export type RunSnapshot={jobs:StudioRun[];loading:boolean;error:string;checkedAt:number};
export function createRunStore(kind:RunKind) {
 let snapshot:RunSnapshot={jobs:[],loading:true,error:'',checkedAt:0};
 const tracked=new Set<string>();const listeners=new Set<()=>void>();let timer:ReturnType<typeof setTimeout>|undefined;let controller:AbortController|undefined;let queued=false;
 const path=kind==='pipeline'?'pipelines':'ingest';
 function emit(){for(const listener of listeners)listener();}
 async function request(url:string,signal:AbortSignal){
  const response=await fetch('/voice-api/api/studio/'+url,{credentials:'include',cache:'no-store',signal});
  const result=await response.json();if(!response.ok||result.success!==true)throw Error(result.code||'JOB_STATUS_UNAVAILABLE');return result.data;
 }
 async function poll(){
  if(controller){queued=true;return;}
  if(!listeners.size||document.visibilityState==='hidden')return;
  if(timer)clearTimeout(timer);
  const current=new AbortController();controller=current;let timedOut=false;
  const timeout=setTimeout(()=>{timedOut=true;current.abort();},15000);
  try{
   const data=await request(path+'/jobs',current.signal);
   if(!Array.isArray(data))throw Error('JOB_STATUS_INVALID');
   const jobs:StudioRun[]=data.filter((row:StudioRun)=>row&&typeof row.run_id==='string'&&typeof row.status==='string');
   // Recover known active jobs omitted by the bounded list using their exact ID.
   const omitted=snapshot.jobs.filter(job=>(activeRun(job)||tracked.has(job.run_id))&&!jobs.some(row=>row.run_id===job.run_id));
   const details=await Promise.all(omitted.map(job=>request(`${path}/jobs/${encodeURIComponent(job.run_id)}`,current.signal)));
   if(current.signal.aborted)return;
   snapshot={jobs:mergeRuns([...jobs,...details],snapshot.jobs),loading:false,error:'',checkedAt:Date.now()};emit();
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
