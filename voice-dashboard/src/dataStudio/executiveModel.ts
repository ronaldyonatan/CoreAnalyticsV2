export const parts={story:'Smart Narrative',orb:'Executive Orb',dist:'Status Distribution',cards:'KPI Repeater',single:'KPI Scorecard',matrix:'Performance Matrix'}
export type Part=keyof typeof parts
export type Section={kind:Part,width:number,fold:boolean,title:string,metric:string}
export type Layout={sections:Section[],columns:number,transparent:boolean,sky:boolean,filter:boolean,heading:string,icons:boolean,bars:boolean}
export type Rules={detail:string[],mode:'score'|'threshold'|'target',target:number,lower:boolean,cuts:number[],minimum:number,labels:string[],palette:string[],story:string,unit:string,format:'number'|'percent',digits:number,layout:Layout}
export function section(kind:Part,width=12):Section{
  return {kind,width,fold:kind==='matrix',title:kind==='matrix'?'Rincian KPI':kind==='cards'?'Kinerja per indikator':'',metric:''}
}
export function template():Layout{
  return {heading:'CORA / EXECUTIVE SUMMARY',filter:true,columns:0,transparent:false,sky:true,icons:true,bars:true,sections:[section('story',4),section('orb',4),section('dist',4),section('cards'),section('matrix')]}
}
export function defaults():Rules{
  return {detail:Array(8).fill(''),mode:'score',target:100,lower:false,cuts:[60,80,100,120],minimum:3,labels:['Poor','Fair','Good','Outstanding','Exceptional'],palette:['#ff8597','#ffd080','#60e3be','#6dcfff','#c9a7ff'],story:'',unit:'fasilitas',format:'number',digits:1,layout:template()}
}
export function score(value:number|null,r:Rules){
  if(value==null||!Number.isFinite(value))return null
  if(r.mode==='score')return Number.isInteger(value)&&value>=1&&value<=5?value:null
  const x=r.mode==='target'?100*value/r.target:value
  return 1+r.cuts.filter(c=>r.lower?x<=c:x>=c).length
}
export function invalid(r:Rules){
  if(r.mode==='target'&&!(r.target>0))return 'Target harus positif'
  if(r.mode!=='score'&&r.cuts.some((x,i)=>!Number.isFinite(x)||i>0&&(r.lower?x>=r.cuts[i-1]:x<=r.cuts[i-1])))return 'Urutkan batas dari status kedua hingga terbaik sesuai arah kinerja.'
  if(!r.unit.trim()||r.labels.some(x=>!x.trim())||new Set(r.labels).size!==5)return 'Isi nama unit dan lima nama status yang berbeda.'
  return ''
}
