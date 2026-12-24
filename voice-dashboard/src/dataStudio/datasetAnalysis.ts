export type Field = {name:string;type:string};
export type Meta = {version:string;total:number;fields:Field[]};
export type Dimension = {name:string;unit:string};
export type Measure = {name:string|null;agg:string};
export type Filter = {name:string;op:string;value:string};
export type Sort = {name:string;dir:'asc'|'desc'}|null;
export type Scope = {name:string;value:string|null;end?:string};
export type Compare = {name:string;unit:'year'|'quarter'|'month';period:string};
export type WindowRange = {start:string;end:string};
export type Config = {
  scope?:Scope[];compare?:Compare;
  fields:string[];sort:Sort;page:number;
  rows:Dimension[];columns:Dimension[];values:Measure[];filters:Filter[];
};
export type Sheet = {mode:'sheet';fields:string[];matched:number;rows:(string|null)[][];page:number;pages:number;truncated:boolean};
export type Pivot = {mode:'pivot';comparison?:{windows:WindowRange[];periods:string[];partial:boolean};matched:number;rowKeys:(string|null)[][];columnKeys:(string|null)[][];cells:((string|null)[]|null)[][]};
export type Mode = 'pivot'|'sheet';
export function isNumber(f:Field){
  return /^(byte|short|integer|int|long|bigint|float|double|decimal.*)$/i.test(f.type);
}
export function isDate(f:Field){return /^(date|timestamp|timestamp_ntz)$/i.test(f.type)}
export function dim(f:Field){return {name:f.name,unit:isDate(f)?'year':'raw'}}
export function metric(f:Field):Measure{return {name:f.name,agg:isNumber(f)?'sum':'count'}}
export function initial(fields:Field[]):Config {
  // Prefer a business dimension and a currency measure when available.
  const row=fields.find(f=>/^(branch|facility|healthcare|cabang|region|wilayah|category|kategori)[_ ]?(name)?$/i.test(f.name));
  const amount=fields.find(f=>isNumber(f)&&/^(amount|revenue|sales|pendapatan|nilai|omzet)$/i.test(f.name));
  const date=fields.find(isDate);
  return {fields:fields.slice(0,30).map(f=>f.name),sort:null,page:1,
    rows:row?[dim(row)]:[],columns:date?[dim(date)]:[],
    values:[amount?metric(amount):{name:null,agg:'count'}],filters:[]};
}
export function layout(config:Config){
  const {rows,columns,compare}=config;
  if(!compare)return {rows,columns};
  const {name,unit}=compare;
  return {rows:[...rows,...columns].filter(d=>d.name!==name),columns:[{name,unit}]};
}
export function spec(mode:Mode,config:Config){
  const {fields,page,sort,values,filters,scope,compare}=config;
  return mode==='sheet'?{mode,fields,page,sort,filters,scope}:{mode,...layout(config),values,filters,scope,compare};
}
export async function requestAnalysis<T>(url:string,signal:AbortSignal,body?:object):Promise<T>{
  const token=document.cookie.split('; ').find(c=>c.startsWith('core_csrf='));
  const res=await fetch(url,{signal,credentials:'include',cache:'no-store',method:body?'POST':'GET',
    headers:body?{'Content-Type':'application/json','X-CSRF-Token':token?decodeURIComponent(token.slice(10)):''}:{},
    body:body?JSON.stringify(body):undefined});
  if(res.status===429)throw Error('ANALYZE_BUSY');
  const json=await res.json();
  if(!res.ok||json.success!==true)throw Error(json.code||'ANALYZE_UNAVAILABLE');
  return json.data;
}

export function labels(en:boolean){
  const t=(id:string,eng:string)=>en?eng:id;
  const locale=en?'en-US':'id-ID';
  const number=(value:number)=>value.toLocaleString(locale);
  const dates=new Intl.DateTimeFormat(locale,{month:'short',year:'numeric',timeZone:'UTC'});
  const units:Record<string,string>={year:t('Tahun','Year'),quarter:t('Kuartal','Quarter'),month:t('Bulan','Month'),day:t('Hari','Day'),raw:t('Asli','Raw')};
  const aggs:Record<string,string>={sum:t('Jumlah','Sum'),avg:t('Rata-rata','Average'),min:'Min',max:'Max',count:t('Hitung','Count'),distinct:t('Hitung unik','Distinct count')};
  const ops:Record<string,string>={eq:'=',year:units.year,ne:'≠',contains:t('Mengandung','Contains'),gte:'≥',lte:'≤',gt:'>',lt:'<',null:t('Kosong (NULL)','Is null'),filled:t('Terisi','Not null')};
  function dimension(value:string|null,d:Dimension){
    if(value===null)return '(NULL)';
    switch(d.unit){
      case 'year':return value.slice(0,4);
      case 'quarter':return 'Q'+Math.ceil(Number(value.slice(5,7))/3)+' '+value.slice(0,4);
      case 'month':return dates.format(new Date(value));
      default:return value||t('(kosong)','(empty)');
    }
  }
  function formatted(value:string|null){
    if(value===null)return '—';
    // Keep large integers and exact decimal totals out of binary floating point.
    if(!/^-?\d+(\.\d+)?$/.test(value))return value;
    const [whole,decimal]=value.split('.');
    return (whole==='-0'?'-0':BigInt(whole).toLocaleString(locale))+(decimal?(en?'.':',')+decimal:'');
  }
  const messages:Record<string,string>={
    ANALYZE_LIMIT:t('Hasil terlalu besar. Tambahkan filter atau pilih kolom dengan lebih sedikit nilai berbeda.','Result too large. Filter the data or choose fields with fewer distinct values.'),
    ANALYZE_INVALID:t('Periksa tipe nilai filter dan pengaturan kolom.','Check your filter values and field settings.'),
    ANALYZE_STALE:t('Versi data berubah. Muat ulang untuk menggunakan data terbaru.','The dataset changed. Reload to use its latest version.'),
    ANALYZE_BUSY:t('Analisis lain masih berlangsung. Coba lagi sebentar.','Another analysis is running. Try again shortly.'),
    ANALYZE_DENIED:t('Anda tidak memiliki akses untuk menganalisis data ini.','You do not have permission to analyze this data.')
  };
  return {t,number,units,aggs,ops,dimension,formatted,messages};
}
