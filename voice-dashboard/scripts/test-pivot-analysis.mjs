import assert from 'node:assert/strict';
import {rankedRows,contribution,difference,ratio,drill} from '../src/dataStudio/pivotAnalysis.ts';

const data={
  rowKeys:[['A','x'],['A','y'],['A'],['B','z'],['B'],[]],
  columnKeys:[['2025-01-01'],['2026-01-01'],[]],
  cells:[[1,5,6],[4,0,4],[5,5,10],[3,7,10],[3,7,10],[8,12,20]].map(row=>row.map(v=>[String(v)])),
};
assert.equal(contribution(data,'column')(0,0,0),1/8);
assert.equal(contribution(data,'grand')(0,0,0),1/20);
assert.equal(contribution(data,'parent')(0,0,0),1/5);
assert.equal(contribution(data,'row')(0,0,0),1/6);
assert.deepEqual(rankedRows(data,'rank',0).map(r=>r.rank),[1,2,1,1,1,undefined]);
assert.equal(difference('9007199254740993.01','9007199254740993.00'),'0.01');
assert.equal(difference('10','12.50'),'-2.50');
assert.equal(difference(null,'12'),null);
assert.equal(ratio('10','0'),null);
const values=[null,0,1,1,2,3,4,5,6,7,8,9,10];
const test={rowKeys:[...values.map((_,i)=>[String(i)]),[]],cells:[...values.map(v=>[[v===null?null:String(v)]]),[['56']]]};
assert.deepEqual(rankedRows(test,'top',0).map(r=>r.rank),[1,2,3,4,5,6,7,8,9,10,10,undefined]);
assert.equal(rankedRows(test,'bottom',0)[0].index,1);
assert.equal(rankedRows(test,'rank',0).at(-2).rank,undefined);
const config={rows:[{name:'branch',unit:'raw'},{name:'dept',unit:'raw'}],columns:[{name:'date',unit:'year'}],
  filters:[{name:'branch',op:'eq',value:'A'},{name:'date',op:'year',value:'2026'}]};
assert.deepEqual(drill(config,data,2,1).scope,[{name:'branch',value:'A'},{name:'date',value:'2026-01-01',end:'2026-12-31'}]);
const comparison={...data,comparison:{windows:[{start:'2025-01-01',end:'2025-12-16'}]}};
const prior=drill({...config,compare:{name:'date',unit:'year'}},comparison,null,0,'columns');
assert.deepEqual(prior.filters,[config.filters[0]]);
assert.deepEqual(prior.scope,[{name:'date',value:'2025-01-01',end:'2025-12-16'}]);
assert.equal(prior.columns[0].unit,'quarter');
console.log('PASS rankings, ties, shares, decimal changes and scoped drill-down');

import {analysisChart,matchesPivot} from '../src/dataStudio/analysisChart.ts';
const chartInput={rows:[{name:'Branch',unit:'raw'}],columns:[{name:'Date',unit:'year'}],
  values:[{name:'Amount',agg:'sum'}],filters:[{name:'Date',op:'year',value:'2026'}],
  scope:[{name:'City',value:"O'Hare"}]};
const sample={rowKeys:[['A'],['B'],[]],columnKeys:[['2026-01-01'],[]],
  cells:[[['1'],['1']],[['2'],['2']],[['3'],['3']]]};
const mapped=analysisChart('local',false,{fields:[]},chartInput,sample,0,'grouped');
assert.equal(mapped.dataset_kind,'STORED');
assert.deepEqual(mapped.filters.map(f=>f.value),['2026-01-01','2027-01-01',"O'Hare"]);
assert.equal(mapped.dimension,'Branch');
assert.ok(mapped.custom_columns[0].sql.includes('YEAR("Date")'));
const points={rows:[{dimension:'B',series:'2026',value:2},{dimension:'A',series:'2026',value:1}]};
assert.ok(matchesPivot(chartInput,sample,0,points));
assert.ok(!matchesPivot(chartInput,sample,0,{...points,is_sample:true}));
assert.ok(!matchesPivot(chartInput,sample,0,{...points,truncated:true}));
assert.ok(!matchesPivot(chartInput,sample,0,{rows:points.rows.map(r=>({...r,value:3-r.value}))}));
assert.throws(()=>analysisChart('local',false,{fields:[]},{...chartInput,values:[{name:'Amount',agg:'distinct'}]},sample,0,'grouped'),/distinct/);
console.log('PASS chart mapping, year bounds, drill filters and category integrity');

import {chartPlan,selectKind} from '../src/dataStudio/analysisChart.ts';
import {CHART_KINDS,CHART_GROUPS} from '../src/dataStudio/visualization/chartTypes.ts';
assert.deepEqual(CHART_GROUPS.flatMap(g=>g.kinds).sort(),CHART_KINDS.map(k=>k.value).sort());
const meta={fields:[{name:'Date',type:'date'},{name:'Branch',type:'string'},{name:'Amount',type:'double'}]};
const choice=kind=>selectKind(kind,meta,chartInput,sample,0);
const plan=options=>chartPlan('test',false,meta,chartInput,sample,options);
for(const {value:kind} of CHART_KINDS){
  const {cfg}=plan({...choice(kind),target:'100'});
  assert.equal(cfg.chart_type,kind);
  if(kind==='pareto')assert.equal(cfg.sort,'value_desc');
  if(kind==='progress')assert.equal(cfg.properties.gaugeTarget,100);
  if(kind==='calendar_combo'||kind==='filter_date')assert.equal(cfg.dimension,'Date');
  if(kind==='profile_mix')assert.equal(cfg.dimension,'Amount');
}
const pie=plan(choice('pie'));
assert.equal(pie.cfg.series,'');
assert.ok(matchesPivot(pie.config,pie.expected,0,{rows:points.rows.map(r=>({...r,series:null}))}));
const kpi=plan(choice('kpi'));
assert.ok(matchesPivot(kpi.config,kpi.expected,0,{rows:[{dimension:'Total',series:null,value:3}]}));
assert.throws(()=>plan(choice('progress')),/target/);
assert.throws(()=>chartPlan('test',false,meta,{...chartInput,columns:[]},sample,choice('heatmap')),/series/);
const periods={...sample,columnKeys:[['2025-01-01'],['2026-01-01']],comparison:{windows:[
  {start:'2025-01-01',end:'2025-12-16'},{start:'2026-01-01',end:'2026-12-16'}]}};
const compared={...chartInput,compare:{name:'Date',unit:'year'}};
const priorPie=chartPlan('test',false,meta,compared,periods,{...choice('pie'),column:0});
assert.deepEqual(priorPie.cfg.filters.map(f=>f.value),["O'Hare",'2025-01-01','2025-12-16']);
console.log('PASS Chart Library catalog, single-series windows, KPI, targets and required axes');

import {chartColumn,liveKind,pivotPoints} from '../src/dataStudio/pivotChartData.ts';
const keys=(arr,n)=>arr.map((key,i)=>({i,kind:key.length===n?'detail':'subtotal',label:key.join(' / ')}));
const rowLabels=keys(data.rowKeys,2);
const colLabels=keys(data.columnKeys,1);
const source={...config,values:chartInput.values};
const plot=(kind,share='none',j=2)=>pivotPoints(source,data,rowLabels,colLabels,0,share,kind,j).points;
assert.equal(plot('bar').length,6);
assert.deepEqual(plot('bar').map(p=>p.value),[1,5,4,0,3,7]);
assert.deepEqual(plot('pie','none',1).map(p=>p.value),[5,0,7]);
assert.equal(plot('bar','column')[0].value,12.5);
assert.equal(plot('bar','parent')[0].value,20);
assert.equal(plot('kpi')[0].value,20);
const filtered={...sample,columnKeys:[['2026-01-01'],[]]};
const picked=chartColumn(source,data,{target:''}).key(1);
assert.equal(chartColumn(source,filtered,{columnKey:picked,target:''}).index,0);
assert.equal(liveKind({...source,columns:[]},'heatmap'),'bar');
assert.equal(liveKind({...source,columns:[],rows:[]},'line'),'kpi');
const colOnly={...source,rows:[]};
assert.deepEqual(pivotPoints(colOnly,data,[{i:5,kind:'detail',label:'Total'}],colLabels,0,'none','column',2).points.map(v=>v.value),[8,12]);
console.log('PASS live pivot series, subtotal exclusion, percentages, fallback and column selection');
