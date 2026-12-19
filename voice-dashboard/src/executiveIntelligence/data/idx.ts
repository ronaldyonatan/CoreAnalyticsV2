import type {ExecutiveBriefing,ExecutiveBriefingScene,BriefingSceneType} from '../types';
import {hospitals,fmt,matchPeers,type Indicator} from './briefingPeers.ts';

type Pair={current:number;previous:number};
export type Filing={ticker:string;end:string;url:string;audit:string;sha256:string;values:Record<string,Pair>};
export type Feed={checkedAt:string;nextCheck:string;reports:Record<string,Filing>;checks:Record<string,'current'|'pending'|'error'>};
export const codes=hospitals.map(h=>h.ticker);
// Only these exact filings have the manually reviewed note-level explanations.
const reviewed=[
  'eaaa3b89e15377f1260ce619821272f87dc26f1c0a64847066b8ceeafc049ba9',
  'b3d91a6fec7a7c4e757ebba787f87ccfb012d4f1169cceca17304c21a7e30b7f',
  '10a5d535abbc568e35dc04f1500c2917b61aad1816bbb6e3926debfdb1185bae',
  '8496a99e4e3dc0f4e6a12063cf210ed4a783e4b8f5eee47f3c4a94ee4f1e35c6',
];
export const updated=(feed:Feed|undefined,code:string)=>{
  const r=feed?.reports[code];
  return !!r && (r.end!=='2026-09-30'||r.sha256!==reviewed[codes.indexOf(code)]);
};
export function readFeed(data:unknown):Feed {
  const f=data as Feed & {schema:number};
  if(f?.schema!==1 || !Number.isFinite(Date.parse(f.checkedAt)) || !Number.isFinite(Date.parse(f.nextCheck))) throw Error('Feed');
  for(const code of codes){
    if(!['current','pending','error'].includes(f.checks[code])) throw Error('Status');
    const r=f.reports[code];
    if(!r) continue;
    if(r.ticker!==code || !/^20\d\d-(03-31|06-30|09-30|12-31)$/.test(r.end) || r.end<'2026-09-30'
      || !/^https:\/\/idx\.id\/Portals\//.test(r.url) || !r.url.endsWith('/'+code+'/instance.zip')
      || !/^[0-9a-f]{64}$/.test(r.sha256)) throw Error('Filing');
    for(const k of ['revenue','profit','gross','admin','net','assets','liabilities','equity',...Object.keys(r.values)]){
      const v=r.values[k];
      if(!Number.isFinite(v?.current)||!Number.isFinite(v?.previous))throw Error('Amounts');
    }
  }
  return f;
}

export const period=(r:Filing,prior=false)=>{
  const month=Number(r.end.slice(5,7));
  return (month===12?'FY':month+'M')+' '+(Number(r.end.slice(0,4))-Number(prior));
};
export const growth=(v:Pair)=>v.previous>0?100*(v.current/v.previous-1):null;
const labels:Record<string,string>={
  revenue:'Pendapatan',profit:'Laba bersih induk',net:'Laba konsolidasi',gross:'Laba kotor',cost:'Beban pokok',
  admin:'Beban umum dan administrasi',marketing:'Pemasaran',finance:'Beban keuangan',tax:'Manfaat (beban) pajak',
  cash:'Kas neto operasi',funding:'Kas neto pendanaan',assets:'Aset',liabilities:'Liabilitas',equity:'Ekuitas',
  surgery:'Bedah',polyclinic:'Poliklinik',lasik:'LASIK',pharmacy:'Farmasi',optical:'Optik',inpatient:'Rawat inap',
  patientAdmin:'Administrasi pasien',doctorFees:'Honor dokter',others:'Layanan lain',
  margin:'Margin laba induk',
};
const services=['surgery','polyclinic','lasik','pharmacy','optical','inpatient','patientAdmin','doctorFees','others'];
const balance=['assets','liabilities','equity'];
const financial=['revenue','gross','cost','admin','marketing','finance','tax','net','profit','margin'];
const topics=[
  ['Kinerja JEC',['revenue','profit','margin']],
  ['Pendapatan dan laba kotor',['revenue','cost','gross']],
  ['Pendapatan per layanan',services],
  ['Laba dan beban',['gross','admin','marketing','finance','net','profit']],
  ['Posisi keuangan',balance],
  ['Ringkasan eksekutif',['revenue','margin','profit','cash','equity']],
] as const;
export function metric(r:Filing,key:string):Pair|undefined {
  const {profit,revenue}=r.values;
  return key==='margin'?{current:100*profit.current/revenue.current,previous:100*profit.previous/revenue.previous}:r.values[key];
}
export function line(r:Filing,key:string){
  const v=metric(r,key);
  if(!v) return '';
  const change=v.current-v.previous, rate=growth(v);
  const amount=key==='margin'?fmt(v.current)+' persen':fmt(v.current)+' miliar rupiah';
  const delta=key!=='margin' && rate!==null?fmt(Math.abs(rate))+' persen':fmt(Math.abs(change))+(key==='margin'?' poin persentase':' miliar rupiah');
  return labels[key]+' sebesar '+amount+', '+(change===0?'tetap':(change>0?'naik ':'turun ')+delta)+'.';
}
export type Panel={title:string;rows:{label:string;pair:Pair;key:string}[];story:string;current:string;previous:string;focus:number;links:Filing[];note:string};
export function section(r:Filing,index:number,focus?:string):Panel {
  const [title,keys]=topics[index];
  const fields=focus && index===3 ? financial : (focus && ['cash','funding'].includes(focus)?['cash','funding']:keys);
  const rows=fields.flatMap(key=>{const pair=metric(r,key);return pair?[{key,label:labels[key],pair}]:[]});
  const selected=rows.find(x=>x.key===focus);
  const main=selected?.key ?? rows[0]?.key;
  const extra=rows.filter(x=>x.key!==main&&x.key!=='margin').sort((a,b)=>Math.abs(b.pair.current-b.pair.previous)-Math.abs(a.pair.current-a.pair.previous))[0];
  const prior=Number(r.end.slice(0,4))-1;
  const note=index===4?'Perubahan posisi sejak akhir tahun sebelumnya.':
    index===2?'Menurut pengelompokan layanan di laporan BEI. Honor dokter mengurangi pendapatan.':
    index===5?'Perbandingan ekuitas menggunakan posisi 31 Desember '+prior+'.':'Perbandingan tahun berjalan dengan periode yang sama tahun sebelumnya.';
  const story=main?[line(r,main),extra?line(r,extra.key):'',index===0||index===5?line(r,'margin'):''].filter(Boolean).join(' '):
    'Rincian layanan belum tersedia atau belum cocok dengan total pendapatan pada laporan ini.';
  return {title,rows,story,current:index===4?r.end:period(r),previous:index===4?'31 Des '+prior:period(r,true),
    focus:rows.findIndex(x=>x.key===main),links:[r],note};
}
export function latestDeck(r:Filing):ExecutiveBriefing {
  const types:BriefingSceneType[]=['overview','revenue','services','profitability','balance-sheet','summary'];
  const scenes=types.map((type,i):ExecutiveBriefingScene=>{
    const panel=section(r,i);
    return {id:type,type,title:panel.title,eyebrow:panel.title,narration:panel.story,
      payload:{panel},minimumVisualMs:2400};
  });
  return {id:'jec-'+r.end,title:'JEC Executive Briefing',subtitle:'BEI',periodLabel:period(r),sourceLabel:'BEI · '+r.audit,scenes};
}

const compareKeys:Record<Indicator,string>={salesGrowth:'revenue',profitGrowth:'profit',adminGrowth:'admin',margin:'margin'};
export function comparison(f:Feed,indicator:Indicator,focus:number):Panel|undefined {
  const j=f.reports.JECX;
  if(!j)return;
  const key=compareKeys[indicator];
  const target=f.reports[codes[focus]];
  if(target && target.end!==j.end){
    const label=hospitals[focus].name;
    return {title:label+' · '+period(target),rows:[{label:labels[key],key,pair:metric(target,key)!}],
      links:[target],focus:0,previous:period(target,true),current:period(target),note:'JEC masih menggunakan '+period(j)+'.',
      story:label+' melaporkan periode '+period(target)+'. '+line(target,key)+' Periode JEC berbeda sehingga belum dibandingkan.'};
  }
  const links=codes.map(c=>f.reports[c]).filter(r=>r?.end===j.end);
  const rows=links.map(r=>({key,label:hospitals[codes.indexOf(r.ticker)].name,pair:metric(r,key)!}));
  const index=links.findIndex(r=>r.ticker===codes[focus]);
  const story=rows.filter((_,i)=>!focus||i===index||i===0).map(({label,pair})=>{
    const rate=growth(pair);
    return label+' '+(key==='margin'?fmt(pair.current)+' persen':rate===null?fmt(pair.current)+' miliar rupiah':
      rate===0?'tetap':(rate>0?'naik ':'turun ')+fmt(Math.abs(rate))+' persen')+'.';
  }).join(' ');
  const absent=codes.filter(c=>!links.some(r=>r.ticker===c));
  const note=absent.length?'Periode belum sama atau laporan belum tersedia untuk '+absent.join(', ')+'. Angka tersebut tidak dimasukkan.':'Seluruh grup melaporkan periode yang sama.';
  return {title:labels[key]+' per grup',rows,links,story:labels[key]+' untuk '+period(j)+'. '+story+(absent.length?' '+note:''),
    current:period(j),previous:period(j,true),focus:Math.max(0,index),note};
}
const requests:[RegExp,string][]=[
  [/lasik|lasig|lasic/,'lasik'],[/bedah|surgery/,'surgery'],[/poli/,'polyclinic'],[/optik/,'optical'],[/rawat inap/,'inpatient'],
  [/farmasi/,'pharmacy'],[/honor dokter/,'doctorFees'],[/layanan|service/,'surgery'],[/ekuitas|equity/,'equity'],
  [/liabilitas|utang|neraca/,'liabilities'],[/aset|assets/,'assets'],[/beban pokok|hpp/,'cost'],[/pemasaran/,'marketing'],
  [/administrasi|beban umum/,'admin'],[/biaya keuangan|beban keuangan/,'finance'],[/pajak/,'tax'],[/margin|marjin/,'margin'],
  [/laba kotor|gross profit/,'gross'],[/laba berjalan|konsolidasi/,'net'],[/pendanaan|ipo/,'funding'],[/arus kas|cash flow/,'cash'],
  [/profit|laba bersih|keuntungan/,'profit'],[/pendapatan|revenue|pertumbuhan/,'revenue'],
];
export function liveQuestion(f:Feed,q:string,prior?:{key:string;focus:number;metric?:Indicator}):Panel|undefined {
  const j=f.reports.JECX;
  if(!j)return;
  const peer=matchPeers(q,prior);
  if(peer?.key==='hospitals') return comparison(f,peer.metric??'salesGrowth',peer.focus);
  const key=requests.find(([re])=>re.test(q))?.[1];
  if(!key||!metric(j,key))return;
  const result=section(j,services.includes(key)?2:balance.includes(key)?4:3,key);
  if(key==='profit'){
    const v=j.values, delta=(k:string)=>v[k].current-v[k].previous;
    const changes=[['Laba kotor',delta('gross')],['Beban umum dan administrasi',-delta('admin')],['Bagian nonpengendali',-delta('minority')]] as [string,number][];
    for(const [k,label] of [['marketing','Pemasaran'],['finance','Beban keuangan']])if(v[k])changes.push([label,-delta(k)]);
    const other=delta('profit')-changes.reduce((s,[,n])=>s+n,0);
    changes.push(['Pos lain bersih',other]);
    const [label,value]=changes.sort((a,b)=>delta('profit')<0?a[1]-b[1]:b[1]-a[1])[0];
    result.story=line(j,'profit')+' '+label+' memberi dampak '+(value<0?'negatif':'positif')+' sekitar '+fmt(Math.abs(value))+' miliar rupiah. Penyebab operasional perlu diperiksa lebih lanjut.';
  }
  return result;
}
