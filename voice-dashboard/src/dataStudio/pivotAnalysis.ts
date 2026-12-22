import {layout,type Config,type Dimension,type Pivot,type Scope,type WindowRange} from './datasetAnalysis.ts';

export type Ranking='none'|'rank'|'top'|'bottom';
export type Contribution='none'|'column'|'row'|'grand'|'parent';
type Key=(string|null)[];
const keyOf=(key:Key)=>JSON.stringify(key);

// Compare decimal strings without rounding a large integer to a JS number.
function align(a:string,b:string){
  const places=(v:string)=>v.split('.')[1]?.length??0;
  const scale=Math.max(places(a),places(b));
  const units=(v:string)=>BigInt(v.replace('.','')+'0'.repeat(scale-places(v)));
  return {a:units(a),b:units(b),scale};
}
const decimal=(v:string)=>/^-?\d+(\.\d+)?$/.test(v);
function order(a:string,b:string){
  if(!decimal(a)||!decimal(b))return Math.sign(Number(a)-Number(b));
  const n=align(a,b);
  return n.a<n.b?-1:n.a>n.b?1:0;
}
export function difference(now:string|null,prior:string|null){
  if(now==null||prior==null||!Number.isFinite(Number(now))||!Number.isFinite(Number(prior)))return null;
  if(!decimal(now)||!decimal(prior))return String(Number(now)-Number(prior));
  const {a,b,scale}=align(now,prior);
  const digits=(a<b?b-a:a-b).toString().padStart(scale+1,'0');
  return (a<b?'-':'')+(scale?digits.slice(0,-scale)+'.'+digits.slice(-scale):digits);
}
export function ratio(value:string|null|undefined,base:string|null|undefined){
  if(value==null||base==null||Number(base)===0)return null;
  const n=Number(value)/Number(base);
  return Number.isFinite(n)?n:null;
}

export function rankedRows(p:Pivot,ranking:Ranking,measure:number){
  const children=new Map<string,number[]>();
  for(const [i,key] of p.rowKeys.entries()){
    if(!key.length)continue;
    const parent=keyOf(key.slice(0,-1));
    if(!children.has(parent))children.set(parent,[]);
    children.get(parent)!.push(i);
  }
  const rows:{index:number;rank?:number}[]=[];
  // Compare siblings only. Use the current period, or the complete row if not comparing.
  const score=(i:number)=>p.cells[i].at(-1)?.[measure]??null;
  function walk(parent:Key){
    const indices=children.get(keyOf(parent))??[];
    if(ranking!=='none')indices.sort((a,b)=>{
      const x=score(a),y=score(b);
      if(x==null||y==null)return Number(x==null)-Number(y==null);
      return (ranking==='bottom'?1:-1)*order(x,y);
    });
    let last:string|null=null,rank=0;
    for(const [pos,index] of indices.entries()){
      const value=score(index);
      if(value!=null&&(last===null||order(value,last)!==0))rank=pos+1;
      last=value;
      if(!parent.length&&(ranking==='top'||ranking==='bottom')&&(value==null||rank>10))continue;
      walk(p.rowKeys[index]);
      rows.push({index,rank:ranking==='none'||value==null?undefined:rank});
    }
  }
  walk([]);
  const total=p.rowKeys.findIndex(k=>!k.length);
  if(total!==-1)rows.push({index:total});
  return rows;
}

export function contribution(p:Pivot,mode:Contribution){
  const rows=new Map(p.rowKeys.map((key,i)=>[keyOf(key),i]));
  const total=rows.get('[]')!;
  const all=p.columnKeys.findIndex(key=>key.length===0);
  return (i:number,j:number,k:number)=>{
    const r=mode==='row'?i:mode==='parent'?rows.get(keyOf(p.rowKeys[i].slice(0,-1)))!:total;
    const c=mode==='row'||mode==='grand'?all:j;
    return ratio(p.cells[i][j]?.[k],p.cells[r]?.[c]?.[k]);
  };
}

export function nextUnit(d:Dimension){
  return ({year:'quarter',quarter:'month',month:'day'} as Record<string,string>)[d.unit];
}
function periodKey(d:Dimension,value:string|null,window?:WindowRange):Scope{
  if(window)return {name:d.name,value:window.start,end:window.end};
  if(value===null||d.unit==='raw')return {name:d.name,value};
  const months=({year:12,quarter:3,month:1} as Record<string,number>)[d.unit];
  const end=new Date(value);
  if(months)end.setUTCMonth(end.getUTCMonth()+months,0);
  return {name:d.name,value,end:end.toISOString().slice(0,10)};
}

// Remove only the comparison date constraints already incorporated in the requested window.
export function drill(config:Config,p:Pivot,r:number|null,c:number|null,axis?:'rows'|'columns'){
  const {rows,columns}=layout(config);
  const window=p.comparison&&c!=null?p.comparison.windows[c]:undefined;
  const retain=(f:{name:string})=>!window||f.name!==config.compare?.name;
  const scope=(config.scope??[]).filter(retain);
  const filters=config.filters.filter(retain);
  const rowKey=r===null?[]:p.rowKeys[r],colKey=c===null?[]:p.columnKeys[c];
  const dims=axis==='rows'?rows:columns;
  const key=axis==='rows'?rowKey:colKey;
  const level=axis?key.findIndex((v,i)=>v!==null&&nextUnit(dims[i])):-1;
  const base={...config,rows,columns,scope,filters,page:1,compare:undefined};
  if(axis&&level!==-1){
    scope.push(periodKey(dims[level],key[level],window));
    return {...base,[axis]:dims.map((d,i)=>i===level?{...d,unit:nextUnit(d)}:d)};
  }
  rowKey.forEach((v,i)=>scope.push(periodKey(rows[i],v)));
  colKey.forEach((v,i)=>scope.push(periodKey(columns[i],v,window)));
  return {...base,sort:null};
}
