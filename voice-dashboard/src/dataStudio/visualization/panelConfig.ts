import type { ChartConfig, ChartKind, ChartProperties, ChartResultRow } from './chartTypes';

type Metric = {label:string; color:string; field:string};
type Stack = Metric & {match:string; values:string};
export type ProfileGroup=Split | {field:string;label:string;top:number} | {field:string;label:string;categories:{label:string;color:string;values:string}[]};
type Split = {
  field:string; label:string; values:string; other:string;
  first:string; second:string; shortA:string; shortB:string; colorA:string; colorB:string;
};
export type CalendarConfig = {
  type:'calendar_combo'; bars:Stack[]; line:Metric; period:string;
  divisor:number; unit:string; summary:string;
};
export type ProfileConfig = {
  type:'profile_mix'; key:string; scope:string; breaks:string;
  unit:string; subtitle:string; distribution:string; groups:ProfileGroup[];
};
export type SliceMetric = {
  label:string; aggregate:'sum'|'count'|'distinct'; field:string;
  scope:string; match:string; values:string;
};
export type PieConfig = {
  type:'pie'|'donut'; metrics:SliceMetric[]; colors:{label:string;color:string}[];
};
export type PanelConfig = CalendarConfig | ProfileConfig | PieConfig;

export type PanelPeriod = {
  month:string;
  load:(month:string, ytd:boolean, signal:AbortSignal)=>Promise<ChartResultRow[]>;
};
export type PanelViewer = {mode:'2d'|'3d'; close:()=>void};

export function fullscreenFilters(type:PanelConfig['type'], properties?:ChartProperties) {
  const cumulative=type==='profile_mix'||type==='donut'||type==='pie';
  const daily=type==='calendar_combo' && (properties?.calendarGrain??'day')==='day';
  return {month:(cumulative||daily)&&properties?.showFullscreenMonth!==false,
    ytd:cumulative&&properties?.showFullscreenYtd!==false};
}

export function supportsPanel3D(panel?:PanelConfig, properties?:ChartProperties) {
  void properties;
  return panel?.type==='profile_mix' || panel?.type==='calendar_combo' || panel?.type==='pie' || panel?.type==='donut';
}

export function profileBands(rows:ChartResultRow[],p:ProfileConfig,tab:number) {
  const [a,b,c]=p.breaks.split(',').map(Number);
  const labels=['< '+a,a+' – '+(b-1),b+' – '+(c-1),'> '+(c-1)];
  const values=new Map(rows.map(r=>[r.series+'-'+r.dimension,r.value]));
  return labels.map((label,index)=>{
    const first=values.get(tab+'a-'+index) ?? 0, second=values.get(tab+'b-'+index) ?? 0;
    return {label,first,second,count:first+second};
  }).reverse();
}

// One shared scale keeps proportions comparable across all metrics.
export function pieShareAxisMax(shares:readonly number[]) {
  const max=Math.max(0,...shares.filter(Number.isFinite));
  if (!max) return 100;
  return Math.min(100, Math.max(10, Math.ceil(max*1.05/10)*10));
}

export function pieCategoryColors(panel:PieConfig,rows:import('./chartTypes').ChartResultRow[]) {
  const palette=['#38bdf8','#34d399','#f59e0b','#e879f9','#818cf8','#fb7185','#a3e635'];
  const colors=new Map(panel.colors.map(c=>[c.label,c.color]));
  for(const {dimension,series,value} of rows) {
    if(!series || value==null || colors.has(dimension)) continue;
    const used=new Set(colors.values());
    colors.set(dimension,palette.find(color=>!used.has(color)) ?? 'hsl('+Math.round(colors.size*137.508%360)+' 75% 65%)');
  }
  return colors;
}

export function blankPieMetric(index:number):SliceMetric {
  return {label:'Metrik '+(index+1),aggregate:'count',field:'',scope:'',match:'',values:''};
}

export function piePanel(kind:PieConfig['type'], config?:ChartConfig):PieConfig {
  const first=blankPieMetric(0);
  if(config?.aggregation==='sum' && config.measure) {
    first.aggregate='sum';
    first.label=first.field=config.measure;
  }
  return {type:kind,metrics:[first,blankPieMetric(1)],colors:[]};
}

export function blankPanel(kind:ChartKind):PanelConfig|undefined {
  if (kind==='calendar_combo') return {
    type:kind, period:'', divisor:1, unit:'', summary:'Avg/day',
    bars:['#00bfff','#00d084'].map((color,i)=>({label:'Bar '+(i+1),color,field:'',match:'',values:''})),
    line:{label:'Line',color:'#fb923c',field:''},
  };
  if (kind==='profile_mix') return {
    type:kind, key:'',scope:'',breaks:'25,45,66',subtitle:'Mix',unit:'items',distribution:'Distribution',
    groups:[['#818cf8','#ec4899'],['#22d3ee','#34d399']].map(([colorA,colorB],i)=>({
      label:'Group '+(i+1),field:'',values:'',other:'',first:'A',second:'B',shortA:'A',shortB:'B',colorA,colorB,
    })),
  };
}

export const numericType = (type:string) => /^(u?(tiny|small|big|huge)?int(eger)?|number|decimal|double|float|numeric|real|long|short|byte)\b/i.test(type);
export function panelIssue(config:ChartConfig, columns:{name:string; type:string}[]):string {
  const p = config.panel;
  if (!p) return '';
  const type = (field:string) => columns.find(c=>c.name===field)?.type || '';
  if(config.dataset_kind==='DIRECT') return 'Pilih dataset tersimpan atau output Parquet.';
  const split = (s:string) => s.split(',').map(v=>v.trim().toLowerCase()).filter(Boolean);
  if (p.type==='calendar_combo') {
    if(!/^date|^timestamp/i.test(type(config.dimension))) return 'Pilih kolom tanggal.';
    if([...p.bars,p.line].some(m=>!numericType(type(m.field)) || !m.label.trim())) return 'Lengkapi kolom angka dan nama ketiga seri.';
    if(p.bars.some(b=>b.match ? !type(b.match) || !split(b.values).length : !!b.values)) return 'Lengkapi kondisi batang atau kosongkan kolom kondisi.';
    if(!Number.isInteger(p.divisor) || p.divisor<1 || p.divisor>1e9) return 'Pembagi garis harus bilangan bulat 1–1.000.000.000.';
    if(p.period && !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(p.period)) return 'Pilih bulan dan tahun yang valid.';
  } else if(p.type==='profile_mix') {
    if(!numericType(type(config.dimension))) return 'Pilih kolom angka untuk distribusi.';
    if(!type(p.key) || (p.scope && !type(p.scope))) return 'Pilih identitas unik dan periksa kolom lingkup.';
    const breaks = p.breaks.split(',').map(Number);
    if(!/^-?\d{1,9}(,\s*-?\d{1,9}){2}$/.test(p.breaks) || !(breaks[0]<breaks[1] && breaks[1]<breaks[2])) return 'Isi tiga batas bilangan bulat yang menaik, misalnya 25,45,66.';
    if(!p.distribution.trim()||!p.groups.length||p.groups.length>6)return 'Isi judul distribusi dan pilih 1–6 tab.';
    for(const g of p.groups){
      if(!g.label.trim()||!type(g.field))return 'Lengkapi judul dan kolom setiap tab.';
      if('top' in g){
        if(!Number.isInteger(g.top)||g.top<1||g.top>8)return 'Pilih 1–8 kategori utama.';
      }else if('categories' in g){
        const values=g.categories.flatMap(c=>split(c.values));
        if(!g.categories.length||g.categories.length>8||g.categories.some(c=>!c.label.trim()||!split(c.values).length)||
          new Set(values).size!==values.length||new Set(g.categories.map(c=>c.label.trim().toLowerCase())).size!==g.categories.length)
          return 'Isi label dan nilai unik untuk setiap kategori.';
      }else{
        if(!split(g.values).length||[g.first,g.second,g.shortA,g.shortB].some(v=>!v.trim()))return 'Lengkapi label dan nilai kategori.';
        if(split(g.values).some(v=>split(g.other).includes(v)))return 'Nilai A dan B harus berbeda.';
      }
    }
  } else {
    if(!type(config.dimension)) return 'Pilih kategori bersama untuk semua metrik.';
    if(!p.metrics.length || p.metrics.length>8) return 'Pilih 1–8 metrik.';
    for (const m of p.metrics) {
      if(!m.label.trim()) return 'Lengkapi nama metrik.';
      if(m.aggregate==='sum' && !numericType(type(m.field))) return 'Pilih kolom angka yang akan dijumlahkan.';
      if(m.aggregate==='distinct' && (!type(m.field) || (m.scope && !type(m.scope)))) return 'Pilih identitas unik dan periksa kolom lingkup.';
      if(m.match && (!type(m.match) || !split(m.values).length || split(m.values).length>128)) return 'Lengkapi filter metrik dengan 1–128 nilai.';
    }
    const names=p.colors.map(c=>c.label.trim());
    if(names.includes('') || new Set(names).size!==names.length) return 'Isi satu nama kategori yang berbeda untuk setiap warna.';
  }
  return '';
}

type CalendarPoint = { day:number; bar0:number; bar1:number; line:number };

// Aim for four readable intervals and a little space above the highest mark.
// Keep zero on the axis even for a series consisting entirely of refunds.
function calendarAxis(values:number[], integerTicks:boolean) {
  const low = Math.min(0,...values);
  const high = Math.max(0,...values);
  if (low === high) return {domain:[0,1], ticks:[0,1]};

  const range = high - low;
  const padding = integerTicks && range <= 8 ? 1 : 1.04;
  const target = range * padding / 4;
  const power = 10 ** Math.floor(Math.log10(target));
  const steps = [1,1.25,1.5,1.75,2,2.5,3,3.5,4,4.5,5,6,7,8,9,10];
  const nice = (steps.find(n => n * power >= target) ?? 10) * power;
  const step = integerTicks ? Math.max(1, Math.ceil(nice)) : nice;
  const first = Math.floor(low * padding / step);
  const last = Math.ceil(high * padding / step);
  const ticks = Array.from({length:last-first+1}, (_,i) => Number(((first+i)*step).toPrecision(12)));
  return {domain:[ticks[0],ticks[ticks.length-1]], ticks};
}

export function calendarAxes(points:readonly Omit<CalendarPoint,'day'>[]) {
  // Recharts' sign stack accumulates positive and negative bars separately.
  const stacks = points.flatMap(({bar0,bar1}) => [
    Math.max(0,bar0) + Math.max(0,bar1),
    Math.min(0,bar0) + Math.min(0,bar1),
  ]);
  return {
    left: calendarAxis(stacks, stacks.every(Number.isInteger)),
    right: calendarAxis(points.map(point => point.line), false),
  };
}

export function calendarMonths(rows:import('./chartTypes').ChartResultRow[], divisor:number) {
  const year=rows.find(r=>r.series==='year')?.dimension.slice(0,4);
  if (!year) return null;
  const data=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    .map(day=>({day,bar0:0,bar1:0,line:0,ytd:0}));
  for(const {dimension,series,value} of rows) {
    if (!dimension.startsWith(year+'-') || value==null) continue;
    const point=data[Number(dimension.slice(5,7))-1];
    if (!point) continue;
    if (series==='line') point.line=value/divisor;
    if (series==='bar0' || series==='bar1') point[series]=value;
  }
  data.forEach((point,i)=>{point.ytd=(data[i-1]?.ytd ?? 0)+point.line;});
  return {year,data};
}

// Fixed seven-day windows of the selected month, independent of the weekday.
export function calendarWeeks(days:CalendarPoint[]) {
  const weeks = Array.from({length:5}, (_,i)=>({day:'W'+(i+1),bar0:0,bar1:0,line:0}));
  for (const point of days) {
    const week=weeks[Math.floor((point.day-1)/7)];
    if (!week) continue;
    week.bar0+=point.bar0;
    week.bar1+=point.bar1;
    week.line+=point.line;
  }
  return weeks;
}

export function calendarData(rows:ChartResultRow[], p:CalendarConfig) {
  const summary = rows.find(r=>r.series==='ytd');
  const period = summary?.dimension ?? rows[0]?.dimension.slice(0,7);
  if(!period) return null;
  const date = new Date(period+'-01T00:00:00Z');
  if (Number.isNaN(date.valueOf())) return null;
  const days = new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  const data = Array.from({length:days},(_,i)=>({day:i+1,bar0:0,bar1:0,line:0}));
  let sum=0, count=0;
  for(const {dimension,series,value} of rows) {
    if(!dimension.startsWith(period+'-')) continue;
    const item=data[Number(dimension.slice(8,10))-1];
    if(!item || value==null) continue;
    if(series==='line') {
      item.line=value/p.divisor;
      sum+=item.line;
      count++;
    } else if(series==='bar0'||series==='bar1') item[series]=value;
  }
  const label=date.toLocaleDateString('en-US',{month:'long',timeZone:'UTC'});
  return {data, period, month:label, date:label+'-'+period.slice(2,4),
    current:count?(sum/count).toFixed(2):'—', ytd:summary?.value==null?'—':(summary.value/p.divisor).toFixed(2)};
}

export const profileColors=['#818cf8','#ec4899','#22d3ee','#34d399','#fbbf24','#c084fc','#fb8364','#60a5fa'];
export function profileSeries(rows:ChartResultRow[],p:ProfileConfig,tab:number){
  const g=p.groups[tab], prefix=String(tab);
  const counts=new Map<string,number[]>();
  for(const r of rows){
    if(!r.series?.startsWith(prefix))continue;
    const bucket=counts.get(r.series)??[0,0,0,0];
    bucket[Number(r.dimension)]+=r.value??0;
    counts.set(r.series,bucket);
  }
  const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
  const count=(tag:string)=>sum(counts.get(tag)??[]);
  const slice=(tag:string,name:string,color:string,operator:import('./chartTypes').ChartFilterOperator,value:string,short=name)=>
    ({tag,name,color,value:count(tag),short,predicate:{operator,value}});
  let slices:ReturnType<typeof slice>[];
  if('top' in g){
    const tags=[...counts.keys()].filter(t=>t.startsWith(prefix+':')||t===prefix+'~').sort((a,b)=>count(b)-count(a)||a.localeCompare(b));
    const raw=tags.map(t=>t===prefix+'~'?null:t.slice(2));
    slices=tags.map((t,i)=>slice(t,raw[i]===null?'(Null)':raw[i]||'(Kosong)',profileColors[i],'profile_set',JSON.stringify([raw[i]])));
    if(counts.has(prefix+'*'))slices.push(slice(prefix+'*','Lainnya','#94a3b8','profile_exclude',JSON.stringify(raw)));
  }else if('categories' in g){
    slices=g.categories.map((c,i)=>slice(prefix+'#'+i,c.label,c.color,'profile_in',c.values));
  }else{
    const rest=!g.other.trim();
    slices=[slice(prefix+'a',g.first,g.colorA,'profile_in',g.values,g.shortA),
      slice(prefix+'b',g.second,g.colorB,rest?'profile_rest':'profile_in',rest?g.values:g.other,g.shortB)];
  }
  const bands=profileBands(rows,p,tab).map(({label},i)=>{
    const values=slices.map(s=>counts.get(s.tag)?.[3-i]??0);
    return {label,values,count:sum(values)};
  });
  return {bands,slices,total:sum(slices.map(s=>s.value)),unknown:count(prefix+'x')};
}
