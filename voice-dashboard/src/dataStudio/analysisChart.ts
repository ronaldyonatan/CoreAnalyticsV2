import {drill} from './pivotAnalysis.ts';
import {numericType,blankPanel,type PanelConfig} from './visualization/panelConfig.ts';

import {layout,isDate,type Config,type Dimension,type Meta,type Pivot} from './datasetAnalysis.ts';
import {emptyConfig,type ChartConfig,type ChartFilterOperator,type ChartKind} from './visualization/chartTypes.ts';

const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';

// Use only native Chart Library constructs so saved charts still work in dashboards.
export function analysisChart(id:string,etl:boolean,meta:Meta,c:Config,pivot:Pivot,index:number,kind:ChartKind):ChartConfig {
  const {rows,columns}=layout(c);
  const value=c.values[index];
  if(!value||value.agg==='distinct')throw Error('distinct');
  const chart:ChartConfig={...emptyConfig(),dataset_id:id,dataset_kind:etl?'PARQUET':'STORED',
    aggregation:value.agg as ChartConfig['aggregation'],measure:value.name??'',chart_type:kind,
    sort:'dimension_asc',limit:250,custom_columns:[]};
  const names=new Set(meta.fields.map(f=>f.name.toLowerCase()));
  const calculated=(name:string,sql:string,type:'number'|'text'='text')=>{
    let label=name;
    for(let i=2;names.has(label.toLowerCase());i++)label=name+' '+i;
    names.add(label.toLowerCase());
    chart.custom_columns!.push({name:label,sql,type});
    return label;
  };
  if(value.agg==='count'&&value.name){
    chart.measure=calculated('Count', 'CASE WHEN '+quote(value.name)+' IS NULL THEN 0 ELSE 1 END','number');
    chart.aggregation='sum';
  }
  const filter=(column:string,operator:ChartFilterOperator,value:string)=>chart.filters.push({column,operator,value});
  const compared=c.compare?.name;
  const dateFields=new Set(meta.fields.filter(isDate).map(f=>f.name));
  const day=(name:string)=>'CAST('+quote(name)+' AS DATE)';
  const dates=new Map<string,string>();
  function add(name:string,op:string,v:string|null){
    if(name===compared)return; // The two resolved date windows already include date filters and drill scope.
    if(v===null||op==='null'||op==='filled'){
      filter(calculated('Null check','CASE WHEN '+quote(name)+' IS NULL THEN 1 ELSE 0 END','number'),'eq',op==='filled'?'0':'1');
    }else if(op==='year'){
      filter(name,'gte',v+'-01-01');
      filter(name,'lt',String(+v+1).padStart(4,'0')+'-01-01');
    }else if(op==='contains'){
      filter(calculated('Search','LOWER(CAST('+quote(name)+' AS VARCHAR))'),'contains',v.toLowerCase());
    }else{
      if(op!=='exact'&&dateFields.has(name)){
        if(!dates.has(name))dates.set(name,calculated('Date',day(name)));
        name=dates.get(name)!;
      }
      filter(name,op==='exact'?'eq':op==='ne'?'neq':op as ChartFilterOperator,v);
    }
  }
  for(const f of c.filters)add(f.name,f.op,f.value);
  for(const s of c.scope??[]){
    if(s.end){add(s.name,'gte',s.value);add(s.name,'lte',s.end)}
    else add(s.name,'exact',s.value);
  }
  function expression(d:Dimension){
    const col=quote(d.name);
    if(d.unit==='raw')return 'CAST('+col+' AS VARCHAR)';
    if(d.unit==='quarter')return "YEAR("+col+") || ' Q' || CAST(CEIL(MONTH("+col+") / 3) AS INTEGER)";
    if(d.unit==='year')return 'YEAR('+col+')';
    if(d.unit==='month')return 'SUBSTRING(CAST('+day(d.name)+' AS VARCHAR),1,7)';
    return day(d.name);
  }
  function axis(dims:Dimension[],title:string){
    if(!dims.length)return '';
    if(dims.length===1&&dims[0].unit==='raw'){
      const keys=dims===rows?pivot.rowKeys:pivot.columnKeys;
      if(!keys.some(key=>key[0]===null))return dims[0].name;
    }
    if(dims[0].name===compared){
      const windows=pivot.comparison?.windows;
      if(!windows||windows.length!==2)throw Error('period');
      const cases=windows.map(({start,end})=>{
        if(![start,end].every(s=>/^\d{4}-\d\d-\d\d$/.test(s)))throw Error('period');
        return "WHEN "+day(compared)+" BETWEEN DATE '"+start+"' AND DATE '"+end+"' THEN '"+start+" – "+end+"'";
      });
      const name=calculated('Period',"CASE "+cases.join(' ')+" ELSE '' END");
      filter(name,'neq','');
      return name;
    }
    const sql=dims.map(d=>"COALESCE(CAST("+expression(d)+" AS VARCHAR),'(NULL)')").join(" || ' / ' || ");
    return calculated(dims.length===1?dims[0].name.slice(0,48)+' · '+dims[0].unit:title,sql);
  }
  chart.dimension=axis(rows.length?rows:columns,'Category');
  chart.series=rows.length?axis(columns,'Series'):'';
  if(chart.custom_columns!.length>8||chart.filters.length>8)throw Error('limit');
  return chart;
}

// Compare the exact category and series as well as the value. Repeated amounts
// at different branches cannot make a mismatched chart pass validation.
export function matchesPivot(config:Config,p:Pivot,index:number,data:import('./visualization/chartTypes').ChartResult){
  if(data.truncated||data.is_sample||!data.rows.length)return false;
  const {rows,columns}=layout(config);
  type Key=(string|null)[];
  function label(dims:Dimension[],key:Key,j:number){
    if(!dims.length)return 'Total';
    if(dims[0].name===config.compare?.name){
      const w=p.comparison!.windows[j];
      return w.start+' – '+w.end;
    }
    return dims.map(({unit},k)=>{
      const v=key[k];
      if(v===null)return '(NULL)';
      if(unit==='year')return v.slice(0,4);
      if(unit==='quarter')return v.slice(0,4)+' Q'+Math.ceil(Number(v.slice(5,7))/3);
      if(unit==='month')return v.slice(0,7);
      return v;
    }).join(' / ');
  }
  const points=new Map<string,number|null>();
  for(const r of data.rows){
    const key=JSON.stringify([r.dimension,r.series]);
    if(points.has(key))return false;
    points.set(key,r.value);
  }
  for(const [i,r] of p.rowKeys.entries()){
    if(r.length!==rows.length)continue;
    for(const [j,c] of p.columnKeys.entries()){
      const cell=p.cells[i][j];
      if(!cell||c.length!==columns.length)continue;
      const dim=rows.length?label(rows,r,i):label(columns,c,j);
      const series=rows.length&&columns.length?label(columns,c,j):null;
      const key=JSON.stringify([dim,series]);
      const actual=points.get(key);
      const expected=cell[index]===null?null:Number(cell[index]);
      if(actual===undefined)return false;
      if(actual!==expected&&(actual===null||expected===null||!Number.isFinite(actual)||!Number.isFinite(expected)
        ||Math.abs(actual-expected)>Math.max(1,Math.abs(expected))*1e-10))return false;
      points.delete(key);
    }
  }
  return !points.size;
}

export type ChartChoice={
  kind:ChartKind;index:number;column:number;target:string;field:string;panel?:PanelConfig;
  grain:'day'|'week'|'month';
};
export function chartFields(kind:ChartKind,meta:Meta){
  if(kind==='calendar_combo'||kind==='filter_date')return meta.fields.filter(isDate);
  if(kind==='profile_mix')return meta.fields.filter(f=>numericType(f.type));
  return meta.fields;
}
export function selectKind(kind:ChartKind,meta:Meta,c:Config,p:Pivot,index:number):ChartChoice {
  const fields=chartFields(kind,meta);
  const primary=kind==='profile_mix'?c.values[index]?.name:layout(c).rows[0]?.name;
  const field=fields.find(f=>f.name===primary)?.name??fields[0]?.name??'';
  return {kind,index,field,panel:blankPanel(kind),grain:'day',target:'',
    column:p.comparison?p.comparison.windows.length-1:p.columnKeys.findIndex(k=>!k.length)};
}

export function chartShape(kind:ChartKind,c:Config){
  const {rows,columns}=layout(c);
  const source=['calendar_combo','profile_mix','filter_date','filter_dropdown'].includes(kind);
  const series=!!rows.length&&!!columns.length;
  const needsSeries=['grouped','stacked','stacked100','area100','heatmap','combo'].includes(kind);
  const single=['pie','donut','pareto','progress','treemap','waffle','funnel','waterfall','radial','bullet'].includes(kind);
  const slice=source?!!c.compare:kind==='kpi'?!!columns.length:single&&series;
  return {source,slice,needsSeries,series};
}

// Reuse the pivot's own subtotals (also for averages) and drill boundaries.
// Only filter cards and purpose-built panels query different metrics by design.
export function chartPlan(id:string,etl:boolean,meta:Meta,c:Config,p:Pivot,choice:ChartChoice){
  const {kind,index,column,field,panel,grain,target}=choice;
  const {source,slice,needsSeries,series}=chartShape(kind,c);
  if(needsSeries&&!series)throw Error('series');
  let config=c,expected=p;
  if(slice){
    if(!p.columnKeys[column])throw Error('mismatch');
    config={...drill(c,p,null,column),columns:[]};
    expected={...p,comparison:undefined,columnKeys:[[]],cells:p.cells.map(r=>[r[column]])};
  }
  if(source){
    if(!field)throw Error('field');
    const base={...config,rows:[],columns:[],values:[{name:null,agg:'count'}]};
    const cfg=analysisChart(id,etl,meta,base,expected,0,kind);
    cfg.dimension=field;
    if(panel)cfg.panel=panel;
    if(kind==='calendar_combo')cfg.properties!.calendarGrain=grain;
    return {cfg,expected:undefined,config:base};
  }
  if(kind==='kpi'){
    const total=p.rowKeys.findIndex(k=>!k.length);
    if(total<0)throw Error('mismatch');
    config={...config,rows:[]};
    expected={...expected,rowKeys:[[]],cells:[expected.cells[total]]};
  }
  const cfg=analysisChart(id,etl,meta,config,expected,index,kind);
  if(!cfg.dimension&&kind!=='kpi')throw Error('category');
  if(kind==='pareto')cfg.sort='value_desc';
  if(kind==='progress'||kind==='bullet'){
    if((kind==='progress'||target)&&(!Number.isInteger(+target)||+target<1||+target>1e9))throw Error('target');
    cfg.properties!.gaugeTarget=Number(target);
  }
  return {cfg,expected,config};
}
