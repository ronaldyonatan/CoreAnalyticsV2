import {chartShape} from './analysisChart.ts';
import {layout,type Config,type Pivot} from './datasetAnalysis.ts';
import {contribution,type Contribution} from './pivotAnalysis.ts';
import type {ChartKind,ChartResultRow} from './visualization/chartTypes.ts';

export type LiveChart={kind?:ChartKind;columnKey?:string;target:string};
export type SavedPivotChart={
  kind:ChartKind;visible:boolean;tableRatio:number;fieldsOpen:boolean;settingsOpen:boolean;
  column?:(string|null)[];target?:number;
};
export type AxisLabel={i:number;label:string;kind:string};

export function liveKind(c:Config,requested?:ChartKind):ChartKind {
  const {rows,columns}=layout(c);
  if(!rows.length&&!columns.length)return 'kpi';
  if(requested){
    const shape=chartShape(requested,c);
    if(!shape.source&&(!shape.needsSeries||shape.series))return requested;
  }
  return rows.length&&rows[0].unit==='raw'?'bar':'column';
}

// Persist a slice by field and key, never by its position in a filtered result.
function columnKey(c:Config,column:(string|null)[]){
  return JSON.stringify([layout(c).columns.map(d=>[d.name,d.unit]),column]);
}
export function chartColumn(c:Config,p:Pivot,selection:LiveChart){
  const key=(j:number)=>columnKey(c,p.columnKeys[j]);
  const current=p.columnKeys.findIndex((_,j)=>key(j)===selection.columnKey);
  const fallback=p.comparison?p.comparison.windows.length-1:p.columnKeys.findIndex(k=>!k.length);
  return {key,index:current<0?fallback:current};
}

export function savePivotChart(c:Config,p:Pivot,selection:LiveChart,
  layoutState:Pick<SavedPivotChart,'visible'|'tableRatio'|'fieldsOpen'|'settingsOpen'>):SavedPivotChart{
  const kind=liveKind(c,selection.kind);
  const saved:SavedPivotChart={...layoutState,kind};
  if(selection.columnKey&&chartShape(kind,c).slice){
    const {index,key}=chartColumn(c,p,selection);
    if(index>=0&&key(index)===selection.columnKey)saved.column=p.columnKeys[index];
  }
  const target=Number(selection.target);
  if((kind==='progress'||kind==='bullet')&&Number.isInteger(target)&&target>0&&target<=1e9)saved.target=target;
  return saved;
}

export function restorePivotChart(c:Config,saved?:SavedPivotChart):LiveChart{
  return {kind:saved?.kind,columnKey:saved?.column?columnKey(c,saved.column):undefined,
    target:saved?.target===undefined?'':String(saved.target)};
}

// Display labels can coincide (e.g. SQL NULL and a literal "(NULL)").
// Keep each axis entry distinct in the shared renderer's series map.
function distinctLabels(items:AxisLabel[],series=false){
  const used=new Set(series?['dimension','value','__proto__','constructor','prototype']:[]);
  return items.map(({i,label})=>{
    let name=label;
    for(let n=2;used.has(name);n++)name=label+' ('+n+')';
    used.add(name);
    return {i,name};
  });
}

export function pivotPoints(c:Config,p:Pivot,rr:AxisLabel[],cc:AxisLabel[],measure:number,share:Contribution,kind:ChartKind,column:number){
  const {rows,columns}=layout(c);
  const metric=c.values[measure];
  const aggregate=['kpi','radial','bullet'].includes(kind);
  const slice=chartShape(kind,c).slice;
  const asPercent=!aggregate&&share!=='none'&&['sum','count'].includes(metric.agg);
  const part=contribution(p,share);
  const points:ChartResultRow[]=[];
  const total=p.rowKeys.findIndex(key=>!key.length);
  const categories=aggregate?[{i:total,name:'Total'}]:distinctLabels(rr.filter(r=>r.kind==='detail'));
  const bySeries=!!rows.length&&!!columns.length&&!slice;
  const series=slice?[{i:column,name:''}]:distinctLabels(cc.filter(x=>x.kind==='detail'),bySeries);
  // Aggregate cards read the actual subtotal, never a sum of averages or
  // distinct counts. Regular plots exclude both subtotal and grand total.
  for(const r of categories){
    for(const s of series){
      const raw=p.cells[r.i]?.[s.i]?.[measure];
      if(raw==null)continue;
      const value=asPercent?part(r.i,s.i,measure):Number(raw);
      if(value===null||!Number.isFinite(value))continue;
      points.push({dimension:rows.length||aggregate?r.name:s.name,series:bySeries?s.name:null,value:asPercent?value*100:value});
    }
  }
  if(kind==='pareto')points.sort((a,b)=>Number(b.value)-Number(a.value));
  return {points,asPercent,aggregate,bySeries};
}
