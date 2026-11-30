export const nativeSchedulerTrial=import.meta.env?.VITE_STUDIO_NATIVE_SCHEDULER==='YES_LOCAL_ONLY';
const nativeProviderTrial=import.meta.env?.VITE_STUDIO_PROVIDER==='postgres';
export type SchedulerCatalog<T>=T[] & {notices?:string[]};

export async function schedulerApi<T>(path:string, body?:unknown,signal?:AbortSignal,native=false):Promise<T> {
  const csrf=document.cookie.split('; ').find(c=>c.startsWith('core_csrf='));
  async function request(useNative:boolean, route=path):Promise<T> {
    const response=await fetch('/voice-api/api/studio/'+(useNative?'native-scheduler':'scheduler')+route,{credentials:'include',cache:'no-store',
      method:body===undefined?'GET':'POST',signal,headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf?decodeURIComponent(csrf.slice(10)):''},
      body:body===undefined?undefined:JSON.stringify(body)});
    if (response.status===401) throw Error('AUTH_REQUIRED');
    if (response.status===403) throw Error('DATA_STUDIO_FORBIDDEN');
    let result;
    try {result=await response.json();} catch {throw Error('SCHEDULER_RESPONSE_INVALID');}
    if (!response.ok || result.success!==true) throw Error(result.code||'SCHEDULER_METADATA_UNAVAILABLE');
    return result.data as T;
  }
  if(nativeProviderTrial){
    const result=await request(true);
    if(body===undefined&&(path===''||path==='/history')){
      if(!Array.isArray(result))throw Error('SCHEDULER_METADATA_UNAVAILABLE');
      return result.map(item=>({...item,provider:'native'})) as T;
    }
    return result;
  }
  if(nativeSchedulerTrial && body===undefined && (path===''||path==='/history')) {
    const read=async (nativeSource:boolean)=>{
      const rows:unknown=await request(nativeSource);
      if(!Array.isArray(rows))throw Error('SCHEDULER_METADATA_UNAVAILABLE');
      return rows;
    };
    const [legacy,local]=await Promise.allSettled([read(false),read(true)]);
    for(const entry of [legacy,local]) if(entry.status==='rejected' && /AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(entry.reason))) throw entry.reason;
    const old=legacy.status==='fulfilled' && Array.isArray(legacy.value)?legacy.value:[];
    const recent=local.status==='fulfilled' && Array.isArray(local.value)?local.value:[];
    const idField=path==='/history'?'event_id':'schedule_id';
    const rowId=(item:Record<string,unknown>)=>String(item[idField]||'').toLowerCase();
    const nativeIds=new Set(recent.map(rowId));
    const marked=recent.map((item:object)=>({...item,provider:'native'}));
    const notices:string[]=[];
    if(legacy.status==='rejected')notices.push(path==='/history'?'Riwayat jadwal lama belum dapat dimuat.':'Jadwal lama belum dapat dimuat.');
    if(local.status==='rejected')notices.push(path==='/history'?'Riwayat jadwal native belum dapat dimuat.':'Jadwal native belum dapat dimuat.');
    let snapshots: object[]=[];
    if (path==='' && legacy.status==='rejected') {
      try {
        const imported:unknown=await request(true,'/imported');
        if (!Array.isArray(imported)) throw Error('SCHEDULER_METADATA_UNAVAILABLE');
        snapshots=imported.filter(item=>!nativeIds.has(rowId(item)))
          .map(item=>({...item,provider:'snapshot',enabled:false,next_run_at:null}));
        if (snapshots.length) notices.push('Snapshot jadwal lama tersedia untuk ditinjau.');
      } catch (error) {
        if (/AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(error))) throw error;
      }
    }
    if (legacy.status==='rejected' && local.status==='rejected' && !snapshots.length) throw legacy.reason;
    const legacyOnly=old.filter(item=>!nativeIds.has(rowId(item))).map(item=>({...item,provider:'legacy'}));
    return Object.assign([...marked,...legacyOnly,...snapshots],{notices}) as T;
  }
  return request(native);
}
