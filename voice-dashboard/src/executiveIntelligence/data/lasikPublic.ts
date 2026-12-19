import {cities} from './lasik.ts';
import type {PatientRow} from './lasikPatients.ts';

type Unit='patients'|'eyes';
type Source={provider:string;url:string;status:'checked'|'error'|'partial'|'conflict';pages:number};
type Observation={provider:string;area:string;unit:Unit;end:string;count:number;url:string;verifiedAt?:string};
export type PublicFeed={schema:number;checkedAt:string;nextCheck:string;sources:Source[];records:Observation[]};
const domains:Record<string,string>={
  JEC:'jec.co.id','Ciputra SMG':'ciputrasmgeyeclinic.com','KMN EyeCare':'www.klinikmatanusantara.com',
  'SILC Lasik Center':'silclasikcenter.com',EyeQu:'www.eyequ.com','RSI Sultan Agung':'www.rsisultanagung.co.id',
  'RS Mata Undaan':'rsmataundaan.co.id','National Eye Center':'nationaleyecenter.id',
};
export const annualReport='https://fliphtml5.com/JECEyeHospital/uwsc/FA_Upload_Annual_Report_Annual_Report_JEC_2025_-_Hires/';
// Operational highlights, p. 10. These are eyes across JEC, never branch or patient totals.
const reviewed:Observation[]=[8483,8254].map((count,i)=>({
  provider:'JEC',area:'network',unit:'eyes',end:(2024+i)+'-12-31',count,url:annualReport,
}));
function validSource({provider,url}:{provider:string;url:string}){
  const link=new URL(url);
  return Object.hasOwn(domains,provider)&&link.origin==='https://'+domains[provider]&&!link.username&&!link.password;
}
export function parsePublic(data:PublicFeed){
  if(data?.schema!==1||!Array.isArray(data.sources)||!Array.isArray(data.records)||
    !Number.isFinite(Date.parse(data.checkedAt))||!Number.isFinite(Date.parse(data.nextCheck)))throw Error('feed');
  const names=new Set<string>();
  for(const s of data.sources){
    if(!validSource(s)||!['checked','error','partial','conflict'].includes(s.status)||!Number.isSafeInteger(s.pages)||s.pages<0||names.has(s.provider))throw Error('source');
    names.add(s.provider);
  }
  const seen=new Set<string>();
  for(const r of data.records){
    const key=[r.provider,r.area,r.unit,r.end].join('|');
    if(!validSource(r)||r.end<'2023'||r.end>=data.checkedAt.slice(0,10)||!names.has(r.provider)||!['patients','eyes'].includes(r.unit)||seen.has(key)||
      !Number.isSafeInteger(r.count)||r.count<0||!/^20\d\d-(03-31|06-30|09-30|12-31)$/.test(r.end)||
      !(r.area==='network'||cities.some(c=>c.name===r.area&&(r.provider==='JEC'||c.peers.some(p=>p.name===r.provider))))||
      !Number.isFinite(Date.parse(r.verifiedAt??'')))throw Error('record');
    seen.add(key);
  }
  return data;
}
export async function loadPublic(signal:AbortSignal){
  const r=await fetch('/briefing-data/lasik.json',{cache:'no-store',credentials:'omit',signal});
  if(!r.ok)throw Error('unavailable');
  return parsePublic(await r.json());
}
const prior=(end:string)=>(Number(end.slice(0,4))-1)+end.slice(4);
export type VolumeRow=PatientRow & {sources?:Observation[]};
export function publicRows(feed:PublicFeed|undefined,focus:number,unit:Unit,end:string):VolumeRow[]{
  const city=cities[focus-1],area=city?.name??'network';
  const rows=[...reviewed,...(feed?.records??[])].filter(r=>r.area===area&&r.unit===unit);
  const peers=city?city.peers.map(p=>p.name):Object.keys(domains).filter(k=>k!=='JEC');
  return ['JEC',...peers].map(provider=>{
    const pair=[prior(end),end].map(date=>rows.filter(r=>r.provider===provider&&r.end===date));
    const sources=pair.flatMap(options=>new Set(options.map(r=>r.count)).size===1?[options[0]]:[]);
    return {name:provider==='JEC'?(city?'JEC · '+city.name:'Grup JEC'):provider,peer:provider!=='JEC',
      previous:sources.find(r=>r.end===prior(end))?.count,current:sources.find(r=>r.end===end)?.count,
      sources,note:sources.length?'Publik':feed?.sources.find(s=>s.provider===provider)?.status==='error'?'Sumber belum terbaca':'Belum tersedia'};
  });
}
export function publicPeriods(feed:PublicFeed|undefined,focus:number,end:string){
  const periods=[...new Set([end,...reviewed.map(r=>r.end),...(feed?.records??[]).map(r=>r.end)])].sort().reverse();
  const candidates=(unit:Unit)=>periods.map(date=>{
    const rows=publicRows(feed,focus,unit,date);
    const pair=rows.filter(r=>r.previous!=null&&r.current!=null);
    const jec=pair.some(r=>!r.peer),peer=pair.some(r=>r.peer);
    return {date,jec,peer,together:jec&&peer,reported:rows.some(r=>r.current!=null)};
  });
  const people=candidates('patients'),operations=candidates('eyes');
  const patients=people.find(p=>p.together)??(focus?people.find(p=>p.peer):undefined);
  const eyes=operations.find(p=>p.together)??operations.find(p=>p.jec)??
    operations.find(p=>p.peer)??operations.find(p=>p.reported);
  return {patients:patients?.date??end,eyes:eyes?.date??end,pairedEyes:!!eyes?.together};
}
