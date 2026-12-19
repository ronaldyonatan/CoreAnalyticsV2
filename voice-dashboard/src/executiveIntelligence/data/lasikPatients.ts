import type {ChartResult} from '../../dataStudio/visualization/chartTypes';
import {dailyTrackingQuery,lasikAccount} from './lasikRevenue.ts';
import {cities} from './lasik.ts';
import {fmt} from './briefingPeers.ts';

export function patientPeriods(end:string){
  if(!/^20\d\d-(03-31|06-30|09-30|12-31)$/.test(end))throw Error('period');
  const year=Number(end.slice(0,4)),months=Number(end.slice(5,7));
  const span=({3:'Jan–Mar',6:'Jan–Jun',9:'Jan–Sep',12:'Jan–Des'} as Record<number,string>)[months];
  return {months,previous:span+' '+(year-1),current:span+' '+year,year};
}

// Use the authorized chart reader's distinct-count metrics. Only counts and
// facility names leave the reader. Check period coverage independently of LASIK.
export function patientSpec(id:string,end:string){
  const {year,months}=patientPeriods(end);
  const date='CAST(TransactionDate AS DATE)';
  const patient="NULLIF(TRIM(CAST(PatientID AS VARCHAR)), '')";
  const metric=(field:string,match:string,values:string)=>({
    label:field+' '+values,aggregate:'distinct',field,scope:'',match,values,
  });
  const years=[String(year-1),String(year)];
  return {
    dataset_kind:'STORED',dataset_id:id,chart_type:'donut',aggregation:'count',dimension:'FasilitasJEC',
    measure:'',series:'',sort:'dimension_asc',limit:250,
    custom_columns:[
      {name:'FasilitasJEC',type:'text',sql:"CONCAT(HealthcareID, ' · ', HealthcareName)"},
      {name:'TahunJEC',type:'text',sql:'YEAR('+date+')'},
      {name:'BulanJEC',type:'number',sql:'MONTH('+date+')'},
      {name:'PasienLASIK',type:'text',sql:'CASE WHEN '+lasikAccount+' THEN '+patient+' END'},
      {name:'TanpaID',type:'text',sql:'CASE WHEN '+lasikAccount+' AND '+patient+" IS NULL THEN 'missing' END"},
    ],
    filters:[{column:'TahunJEC',operator:'gte',value:years[0]},{column:'TahunJEC',operator:'lte',value:years[1]},
      {column:'BulanJEC',operator:'lte',value:String(months)}],
    panel:{type:'donut',colors:[],metrics:['PasienLASIK','BulanJEC','TanpaID'].flatMap(field=>
      years.map(y=>metric(field,'TahunJEC',y)))},
  };
}

export type PatientRow={name:string;previous?:number;current?:number;note:string;peer?:boolean;site?:string};
export function patientRows(result:ChartResult,months:number):PatientRow[]{
  if(result?.source_kind!=='PARQUET'||result.truncated!==false||result.is_sample!==false||!Array.isArray(result.rows))throw Error('incomplete');
  const facilities=new Map<string,Map<string,number>>();
  for(const {dimension,series,value} of result.rows){
    if(!dimension?.trim()||!series||!/^m[0-5]$/.test(series)||value===null||!Number.isSafeInteger(value)||value<0)throw Error('invalid');
    const counts=facilities.get(dimension)??new Map<string,number>();
    if(counts.has(series))throw Error('duplicate');
    counts.set(series,value);
    facilities.set(dimension,counts);
  }
  const rows:PatientRow[]=[];
  const ids=new Set<string>();
  for(const [name,counts] of facilities){
    if(counts.size!==6)throw Error('incomplete');
    const [before,after,monthsBefore,monthsAfter,missingBefore,missingAfter]=Array.from({length:6},(_,i)=>counts.get('m'+i)!);
    if(!(before||after||missingBefore||missingAfter))continue;
    const id=name.split(' · ')[0].trim();
    if(!id||ids.has(id))throw Error('identity');
    ids.add(id);
    const words=name.toLowerCase().split(/[^a-z]+/);
    const sites=cities.flatMap(c=>c.sites).filter(s=>words.includes(s.toLowerCase())&&!words.includes('kediri')&&!words.includes('kendari'));
    const incomplete=monthsBefore!==months||monthsAfter!==months;
    const note=missingBefore||missingAfter?'ID pasien kosong':incomplete?'Bulan belum lengkap':!before||!after?'Periode tanpa baris LASIK':'Daily Tracking';
    // No LASIK rows might mean the facility is missing, so never impute zero.
    rows.push({name,site:sites.length===1?sites[0]:undefined,note,
      previous:monthsBefore===months&&!missingBefore&&before>0?before:undefined,
      current:monthsAfter===months&&!missingAfter&&after>0?after:undefined});
  }
  return rows;
}
export async function loadPatients(end:string,signal:AbortSignal){
  return patientRows(await dailyTrackingQuery(id=>patientSpec(id,end),signal),patientPeriods(end).months);
}

export type PatientDrafts=Record<string,[string,string]>;
export function localRows(data:PatientRow[],focus:number,drafts:PatientDrafts):PatientRow[]{
  const city=cities[focus-1];
  if(!city)return data;
  function manual(name:string,peer:boolean,site?:string){
    const pair=drafts[city.name+'|'+name];
    const valid=pair?.length===2 && pair.every(s=>/^\d{1,9}$/.test(s));
    return {name,site,peer,previous:valid?Number(pair[0]):undefined,current:valid?Number(pair[1]):undefined,
      note:valid?'Input manual':pair?.some(Boolean)?'Lengkapi dua angka':'Belum tersedia'};
  }
  return [...city.sites.flatMap(site=>{
    const matches=data.filter(r=>r.site===site);
    return matches.length?matches:[manual('JEC '+site,false,site)];
  }),...city.peers.map(p=>manual(p.name,true))];
}

export function patientMix(rows:PatientRow[]){
  const paired=rows.filter(r=>r.previous!=null&&r.current!=null);
  const previous=paired.reduce((n,r)=>n+r.previous!,0),current=paired.reduce((n,r)=>n+r.current!,0);
  const shares=paired.length>1&&previous>0&&current>0;
  const entries=rows.map(r=>{
    const yoy=r.previous&&r.current!=null?100*(r.current/r.previous-1):null;
    const mix=shares&&r.previous!=null&&r.current!=null?
      {before:100*r.previous/previous,after:100*r.current/current}:null;
    return {...r,yoy,mix,delta:mix?mix.after-mix.before:null};
  }).sort((a,b)=>(b.current??-1)-(a.current??-1));
  const jec=paired.filter(r=>!r.peer);
  const peers=paired.length-jec.length;
  const jecMix=shares&&jec.length&&peers?{
    before:100*jec.reduce((n,r)=>n+r.previous!,0)/previous,
    after:100*jec.reduce((n,r)=>n+r.current!,0)/current,
  }:null;
  return {previous,current,paired:paired.length,entries,shares,jecMix,peers};
}

export function patientStory(mix:ReturnType<typeof patientMix>,site?:string,unit='pasien'){
  const comparable=mix.entries.filter(r=>r.delta!==null);
  const chosen=site?mix.entries.find(r=>r.site===site):undefined;
  const lead=chosen??comparable[0]??mix.entries.find(r=>r.previous!=null&&r.current!=null);
  if(!lead||lead.previous==null||lead.current==null)return 'Belum ada dua periode lengkap untuk '+(site?'JEC '+site:'perbandingan ini')+'. Angka yang belum tersedia tidak dihitung sebagai nol.';
  const change=lead.yoy===null?'Persentase pertumbuhan tidak tersedia karena tahun lalu nol.':
    lead.yoy===0?'Jumlahnya tetap.':(lead.yoy>0?'Naik ':'Turun ')+fmt(Math.abs(lead.yoy))+' persen.';
  const group=mix.jecMix?'Porsi JEC dalam sampel berubah dari '+fmt(mix.jecMix.before)+' menjadi '+fmt(mix.jecMix.after)+' persen. ':
    !mix.peers&&mix.shares?'Perbandingan ini baru mencakup fasilitas JEC. ':'';
  const first=group+lead.name.replace(/^.*? · /,'')+' mencatat '+lead.current+' '+unit+', dibanding '+lead.previous+' pada periode yang sama tahun lalu. '+change;
  const gain=comparable.reduce((best,r)=>r.delta!>best.delta!?r:best,comparable[0]);
  if(!gain)return first+' Perlu setidaknya dua penyedia dengan data lengkap dan total positif untuk melihat sebaran.';
  if(gain.delta!<0.05)return first+' Porsi dalam sampel relatif tetap.';
  return first+' Porsi '+gain.name.replace(/^.*? · /,'')+' naik paling besar, dari '+fmt(gain.mix!.before)+' menjadi '+fmt(gain.mix!.after)+' persen. Perubahan porsi tidak membuktikan pasien berpindah.';
}
