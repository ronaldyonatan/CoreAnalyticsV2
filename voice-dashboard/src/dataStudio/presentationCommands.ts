import type { PresentationPage, FilterControl } from './dashboardPersistence';
import type { Selection } from './dashboardInteractions';
import type { SavedChart } from './visualization/chartTypes';
import { normalizeVoiceTranscript as normalize } from '../voiceCommand/voiceCommandRegistry';
import { periodSelection } from './templateControls';

export type PresentationCard = {
  id:string; pageId:string; x:number; y:number; title:string; chart:SavedChart; control?:FilterControl;
  mappings:{targetCardId:string;targetColumn:string}[];
};
export type Plot = { id:string; number:number; title:string; alias:string; enabled:boolean };
export type Pair = [string,string];
export type View = { ids:string[]; pair?:Pair; periods?:Pair };
export const original:View = {ids:[]};
export const titleOf = (c:PresentationCard) => c.title.trim() || c.chart.name;
export const targets = (filter:PresentationCard, id:string) => filter.mappings.some(m=>m.targetCardId===id && !!m.targetColumn);
export const isDate = (filter?:PresentationCard) => filter?.chart.config.chart_type==='filter_date';

export function availableFilters(cards:PresentationCard[]) {
  return cards.filter(c => c.chart.config.chart_type.startsWith('filter_') &&
    cards.some(plot => !plot.chart.config.chart_type.startsWith('filter_') && targets(c,plot.id)));
}

// Bind by instance ID, including charts in HTML slots. Reordering the canvas must
// never change a saved voice number. New charts are appended in reading order.
export function reconcilePage(pageId:string, cards:PresentationCard[], old?:PresentationPage):PresentationPage {
  const charts=cards.filter(c=>!c.chart.config.chart_type.startsWith('filter_')).sort((a,b)=>a.y-b.y || a.x-b.x);
  const retained=(old?.charts??[]).filter(row=>charts.some(c=>c.id===row.card_id));
  const added=charts.filter(c=>!retained.some(r=>r.card_id===c.id)).map(c=>({card_id:c.id,alias:'',enabled:true}));
  const filter=availableFilters(cards).find(c=>c.id===old?.compare_id);
  return {voice:true,layout:true,fade:true,direction:'columns',sync_period:true,...old,
    page_id:pageId,charts:[...retained,...added],compare_id:filter?.id??null};
}

export function plotList(page:PresentationPage,cards:PresentationCard[]):Plot[] {
  return page.charts.map((row,i)=>({id:row.card_id, number:i+1, alias:row.alias,enabled:row.enabled,
    title:titleOf(cards.find(c=>c.id===row.card_id)!)}));
}
export function aliasIssue(plots:Plot[]) {
  const enabled=plots.filter(p=>p.enabled);
  for(const p of enabled) {
    const alias=normalize(p.alias);
    if(p.alias.trim() && (!alias || /^\d+$/.test(alias)))return 'Gunakan nama yang mudah diucapkan untuk alias grafik '+p.number+'.';
    if(alias && enabled.some(q=>q.id!==p.id && (normalize(q.alias)===alias || normalize(q.title)===alias)))
      return 'Alias “'+p.alias+'” juga dipakai grafik lain. Pilih nama yang berbeda.';
  }
  return '';
}

const units=['nol','satu','dua','tiga','empat','lima','enam','tujuh','delapan','sembilan'];
const numbers=new Map<string,number>();
for(let n=1;n<=40;n++){
  const tens=Math.floor(n/10),tail=n%10;
  const name=n<10?units[n]:n===10?'sepuluh':n===11?'sebelas':n<20?units[tail]+' belas':units[tens]+' puluh'+(tail?' '+units[tail]:'');
  numbers.set(name,n);
}
'one two three four five six seven eight nine ten'.split(' ').forEach((word,i)=>numbers.set(word,i+1));
const monthNames=['januari january','februari february','maret march','april','mei may','juni june','juli july','agustus august','september','oktober october','november','desember december'];

export function spokenPeriods(text:string,yearOnly:boolean) {
  const words=normalize(text).split(' ');
  const found:string[]=[];
  words.forEach((word,i)=>{
    if(!/^[12]\d{3}$/.test(word))return;
    const month=monthNames.findIndex(names=>names.split(' ').includes(words[i-1]));
    if(yearOnly)found.push(word);
    else if(month>=0)found.push(word+'-'+String(month+1).padStart(2,'0'));
  });
  return found;
}

type Command = {action:'reset'|'previous'|'exit'|'help'|'compare'|'left'|'right'|'show'|'period';text:string;ids?:string[];error?:string};
const failure=(text:string,error:string):Command=>({action:'show',text,error});

// Resolve only commands for the visible dashboard. Parse layout and comparison
// together so a single utterance cannot silently apply just half the request.
export function presentationCommand(raw:string,plots:Plot[]):Command|undefined {
  const text=normalize(raw).replace(/^(?:(?:(?:hey|hei|hai|hi) )?(?:cora|core|kora) |tolong )+/,'');
  if(/^(?:buka|open) (?:arsip|archive)\b/.test(text))return;
  if(/^(kembali ke tampilan awal|tampilan awal|tampilkan semua grafik|semua grafik|reset layout|show all charts|reset view)$/.test(text))return {action:'reset',text};
  if(/^(kembali ke tampilan sebelumnya|tampilan sebelumnya|sebelumnya|previous view|previous layout)$/.test(text))return {action:'previous',text};
  if(/^(keluar dari perbandingan|keluar perbandingan|tutup perbandingan|exit comparison|single view)$/.test(text))return {action:'exit',text};
  if(/^(panduan presentasi|presentation guide)$/.test(text))return {action:'help',text};
  if(/^(ubah|ganti|pilih|set|change) (periode|bulan|tahun|period)\b/.test(text))return {action:'period',text};
  const side=text.match(/^(?:ganti|ubah|pilih|change|set) (?:sebelah |sisi )?(kiri|kanan|left|right|atas|bawah|top|bottom)\b/);
  if(side)return {action:['kiri','left','atas','top'].includes(side[1])?'left':'right',text:text.slice(side[0].length).trim()};
  const compare=/^(bandingkan|compare|mode perbandingan)\b/.test(text);
  const [subject,values]=compare?text.split(/\b(?:untuk|for|antara|between)\b(.+)/):[text];
  const graph=/\b(grafik|panel|charts?|graphs?)\b/.test(subject);
  if(!compare && !/^(tampilkan|munculkan|show|buka|grafik|panel|charts?|graphs?)\b/.test(text))return;
  const selected=new Set<string>();
  const active=plots.filter(p=>p.enabled);
  let rest=' '+subject.trim()+' ';
  if(graph){
    const tokens=subject.split(/\b(?:grafik|panel|charts?|graphs?)\b/).slice(1).join(' ').trim().split(/\s+/);
    let i=0;
    while(i<tokens.length){
      if(['dan','and','nomor','number','serta'].includes(tokens[i])){i++;continue;}
      let n=0;
      for(let size=Math.min(3,tokens.length-i);size>0;size--){
        const word=tokens.slice(i,i+size).join(' ');
        n=numbers.get(word)??(/^\d{1,2}$/.test(word)?Number(word):0);
        if(n){i+=size;break;}
      }
      if(!n)break;
      const plot=active.find(p=>p.number===n);
      if(!plot)return failure(text,'Grafik '+n+' tidak aktif atau tidak ada di halaman ini.');
      selected.add(plot.id);
    }
    if(selected.size)rest=' '+tokens.slice(i).join(' ')+' ';
  }
  // Longest whole phrase first, so "Revenue" never swallows "Monthly Revenue".
  const names=active.flatMap(p=>[p.alias,p.title].map(normalize).filter(Boolean).map(name=>({id:p.id,name})))
    .sort((a,b)=>b.name.length-a.name.length);
  if(!compare || graph || values)for(const {id,name} of names){
    if(!rest.includes(' '+name+' '))continue;
    if(names.some(other=>other.name===name && other.id!==id))return failure(text,'Nama grafik sama. Sebut nomor grafiknya.');
    selected.add(id);
    rest=rest.replaceAll(' '+name+' ',' ');
  }
  if(!selected.size && graph)return failure(text,'Grafik tidak dikenali. Coba sebut nomor atau alias di Panduan.');
  if(!selected.size && !compare)return;
  return {action:compare?'compare':'show',text:(values??rest).trim(),ids:selected.size?[...selected]:undefined};
}

export function resolveValues(phrase:string,values:string[],allowLastWord=false):string[] {
  // Only match real filter values. A shortened branch name must identify one value.
  const text=' '+normalize(phrase)+' ';
  const candidates=values.flatMap(value=>{
    const full=normalize(value);
    const short=full.split(' ').filter(w=>!['rs','mata','jec','eye','center','rumah','sakit'].includes(w)).join(' ');
    // Company Performance also accepts the last word of a multi-word site name.
    const aliases=allowLastWord?[full,short,short.split(' ').at(-1)??'']:[full,short];
    return [...new Set(aliases)].filter(name=>name && (name===full || name.length>=3))
      .map(name=>({name,value,index:text.indexOf(' '+name+' ')})).filter(c=>c.index>=0);
  }).sort((a,b)=>b.name.length-a.name.length);
  const matches:typeof candidates=[];
  for(const c of candidates){
    if(matches.some(m=>c.index<=m.index+m.name.length && m.index<=c.index+c.name.length))continue;
    if(candidates.some(other=>other.name===c.name && other.value!==c.value))return [];
    matches.push(c);
  }
  return matches.sort((a,b)=>a.index-b.index).map(c=>c.value);
}

export function forSide(base:Selection[],view:View,side:0|1,compare?:PresentationCard,dates:PresentationCard[]=[]){
  let next=base;
  const replace=(selection:Selection|null)=>{
    if(selection)next=[...next.filter(s=>s.sourceCardId!==selection.sourceCardId),selection];
  };
  const value=view.pair?.[side];
  if(compare && value){
    if(isDate(compare)){
      // Month and year controls on the same calendar must not keep a conflicting base period.
      replace(periodSelection(compare.id,value,compare.control==='year'));
      for(const date of dates)if(date.id!==compare.id && date.chart.chart_id===compare.chart.chart_id)
        replace(periodSelection(date.id,value,compare.control==='year'));
    }else replace({sourceCardId:compare.id,value});
  }
  const period=view.periods?.[side];
  if(period)for(const date of dates)replace(periodSelection(date.id,period,period.length===4));
  return next;
}
