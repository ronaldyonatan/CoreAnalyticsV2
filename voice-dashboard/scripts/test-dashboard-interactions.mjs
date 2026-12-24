import assert from 'node:assert/strict';
import { dashboardQuery } from '../src/dataStudio/dashboardInteractions.ts';

const config = { dimension: 'year', filters: [{column:'status',operator:'eq',value:'active'}] };
const mappings = [{ sourceCardId:'hospital', mappings:[{targetCardId:'revenue',targetColumn:'hospital_id'}] }];
const columns = ['year', 'month', 'hospital_id', 'status'];
const query = dashboardQuery(config, 'revenue', columns, mappings, [{sourceCardId:'hospital',value:'A'}], ['year','month'], [{column:'year',value:'2026'}]);
assert.equal(query.dimension, 'month');
assert.deepEqual(query.filters, [config.filters[0], {column:'hospital_id',operator:'eq',value:'A'}, {column:'year',operator:'eq',value:'2026'}]);
assert.equal(config.dimension, 'year');
assert.equal(config.filters.length, 1);
assert.equal(dashboardQuery(config, 'other', columns, mappings, [{sourceCardId:'hospital',value:'A'}], [], []).filters.length, 1);
assert.throws(() => dashboardQuery(config, 'revenue', columns, mappings, [{sourceCardId:'hospital',value:'(NULL)'}], [], []), /AMBIGUOUS_SELECTION/);
assert.throws(() => dashboardQuery(config, 'revenue', [], mappings, [{sourceCardId:'hospital',value:'A'}], [], []), /INVALID_TARGET_COLUMN/);
assert.throws(() => dashboardQuery(config, 'revenue', columns, [], [], ['year','month'], [{column:'month',value:'1'}]), /INVALID_DRILL_STEP/);
assert.throws(() => dashboardQuery({...config, filters:Array(8).fill(config.filters[0])}, 'revenue', columns, mappings, [{sourceCardId:'hospital',value:'A'}], [], []), /TOO_MANY_FILTERS/);
const dates = [{sourceCardId:'date', mappings:[{targetCardId:'revenue',targetColumn:'year'}]}];
assert.deepEqual(dashboardQuery(config, 'revenue', columns, dates, [{sourceCardId:'date',from:'2024-02-28',to:'2024-02-29'}], [], []).filters.slice(1), [
  {column:'year',operator:'gte',value:'2024-02-28'}, {column:'year',operator:'lt',value:'2024-03-01'},
]);
assert.throws(() => dashboardQuery(config, 'revenue', columns, dates, [{sourceCardId:'date',from:'2024-03-01',to:'2024-02-29'}], [], []), /INVALID_DATE_RANGE/);
assert.throws(() => dashboardQuery(config, 'revenue', columns, dates, [{sourceCardId:'date',to:'2024-02-30'}], [], []), /INVALID_DATE_RANGE/);
assert.throws(() => dashboardQuery(config, 'revenue', columns, dates, [{sourceCardId:'date',to:'9999-12-31'}], [], []), /INVALID_DATE_RANGE/);
console.log('Dashboard interaction query tests passed.');

const { monthRange, currentMonth } = await import('../src/dataStudio/monthFilter.ts');
assert.deepEqual(monthRange('2024-02'), {from:'2024-02-01',to:'2024-02-29'});
assert.deepEqual(monthRange('2025-02'), {from:'2025-02-01',to:'2025-02-28'});
assert.deepEqual(monthRange('2026-12'), {from:'2026-12-01',to:'2026-12-31'});
assert.equal(monthRange('2026-13'), null);
assert.equal(monthRange('9999-12'), null);
assert.equal(currentMonth(new Date(2026, 11, 9)), '2026-12');
const month = monthRange('2026-12');
assert.deepEqual(dashboardQuery(config, 'revenue', columns, dates, [{sourceCardId:'date',...month}], [], []).filters.slice(1), [
  {column:'year',operator:'gte',value:'2026-12-01'}, {column:'year',operator:'lt',value:'2027-01-01'},
]);
console.log('Month filter tests passed.');

const dailyPanel = {...config, panel:{type:'calendar_combo',period:''}};
const mappedDaily = dashboardQuery(dailyPanel,'revenue',columns,[...dates,...mappings],
  [{sourceCardId:'date',from:'2024-02-01',to:'2024-02-29'},{sourceCardId:'hospital',value:'A'}],[],[]);
assert.equal(mappedDaily.panel.period,'2024-02');
assert.equal(dailyPanel.panel.period,'');
assert.deepEqual(mappedDaily.filters, [config.filters[0],{column:'hospital_id',operator:'eq',value:'A'}]);
assert.equal(dashboardQuery(dailyPanel,'revenue',columns,dates,[{sourceCardId:'date',from:'2024-02-10',to:'2024-02-29'}],[],[]).filters.length,3);

const { calendarAxes, calendarWeeks } = await import('../src/dataStudio/visualization/panelConfig.ts');
const points = Array.from({length:31},(_,i)=>({day:i+1,bar0:1,bar1:2,line:i+1}));
assert.deepEqual(calendarWeeks(points), [
  {day:'W1',bar0:7,bar1:14,line:28},
  {day:'W2',bar0:7,bar1:14,line:77},
  {day:'W3',bar0:7,bar1:14,line:126},
  {day:'W4',bar0:7,bar1:14,line:175},
  {day:'W5',bar0:3,bar1:6,line:90},
]);
assert.equal(calendarWeeks(points.slice(0,28))[4].line,0);
assert.equal(calendarWeeks(points.slice(0,29))[4].line,29);
assert.equal(calendarWeeks([points[0],points[9]])[1].line,10);
assert.equal(points[0].line,1);
console.log('Weekly calendar aggregation tests passed.');

// Recalculate axes after filtering, unit conversion and optional weekly grouping.
const sample = [
  {day:1,bar0:35,bar1:2,line:14.1},
  {day:2,bar0:11,bar1:4,line:30.624},
];
const dailyAxes = calendarAxes(sample);
assert.deepEqual(dailyAxes.left.ticks,[0,10,20,30,40]);
assert.deepEqual(dailyAxes.right.ticks,[0,8,16,24,32]);
const weeklyAxes = calendarAxes(calendarWeeks(sample));
assert.deepEqual(weeklyAxes.left.domain,[0,60]);
assert.deepEqual(weeklyAxes.right.domain,[0,50]);
const tiny = calendarAxes([{bar0:1,bar1:0,line:0.047}]);
assert.deepEqual(tiny.left.ticks,[0,1]);
assert.equal(tiny.right.domain[1],0.05);
const signed = calendarAxes([{bar0:18,bar1:-15,line:-0.57},{bar0:-9,bar1:-11,line:0}]);
assert(signed.left.domain[0]<=-20 && signed.left.domain[1]>=18 && signed.left.ticks.includes(0));
assert(signed.right.domain[0]<=-0.57 && signed.right.domain[1]===0);
assert.deepEqual(calendarAxes([]).right.domain,[0,1]);
assert.deepEqual(calendarAxes([{bar0:0,bar1:0,line:0}]).left.domain,[0,1]);
assert.equal(calendarAxes([{bar0:13000,bar1:826,line:23115.592}]).left.domain[1],16000);
assert.deepEqual(calendarAxes(sample),dailyAxes);
console.log('Calendar combo adaptive axis tests passed.');

const { compactColumnAxis } = await import('../src/dataStudio/visualization/chartData.ts');
const amount = [{dimension:'A',series:null,value:410000000}];
assert.deepEqual(compactColumnAxis(amount,{divideBy:1e6}), {
  domain:[0,423000000],ticks:[0,140000000,280000000,423000000],
});
assert.deepEqual(compactColumnAxis([...amount,{value:-7}]),{});

const { chartQuerySpec } = await import('../src/dataStudio/visualization/chartTypes.ts');
const { calendarMonths, panelIssue, piePanel } = await import('../src/dataStudio/visualization/panelConfig.ts');
const yearSpec = chartQuerySpec({...mappedDaily,properties:{calendarGrain:'month',showGrid:true}});
assert.deepEqual(yearSpec.properties,{calendarGrain:'month'});
assert.equal(yearSpec.panel.period,'2024-02');
assert.deepEqual(yearSpec.filters,mappedDaily.filters);
assert(!('properties' in chartQuerySpec({...mappedDaily,properties:{calendarGrain:'week'}})));
assert.deepEqual(chartQuerySpec({chart_type:'progress',properties:{gaugeTarget:12}}).properties,{gaugeTarget:12});
const annual = calendarMonths([
  {dimension:'2024-02',series:'year',value:null},
  {dimension:'2024-03',series:'line',value:2250},
  {dimension:'2024-01',series:'line',value:1500},
  {dimension:'2024-01',series:'bar1',value:5},
  {dimension:'2023-12',series:'line',value:4500},
],1000);
assert.equal(annual.year,'2024');
assert.equal(annual.data.length,12);
assert.deepEqual(annual.data[0],{day:'Jan',bar0:0,bar1:5,line:1.5,ytd:1.5});
assert.equal(annual.data[1].line,0);
assert.equal(annual.data[2].ytd,3.75);
assert.equal(annual.data[11].day,'Dec');
assert.equal(calendarMonths([],1),null);

const pie = {dataset_kind:'STORED',chart_type:'donut',dimension:'Category',filters:[]};
const fields = [{name:'Category',type:'text'},{name:'Amount',type:'number'}];
assert.equal(panelIssue(pie,fields),'');
pie.panel=piePanel('donut',{aggregation:'sum',measure:'Amount'});
assert.equal(pie.panel.metrics.length,2);
assert.equal(panelIssue(pie,fields),'');
const sliced=dashboardQuery(pie,'revenue',columns,dates,[{sourceCardId:'date',...month}],[],[]);
assert.equal(sliced.filters.length,2);
assert.deepEqual(sliced.panel,pie.panel);
pie.panel.metrics[0].field='Category';
assert(panelIssue(pie,fields));
pie.panel.metrics[0].field='Amount';
pie.panel.metrics[1].match='Category';
assert(panelIssue(pie,fields));
pie.panel.metrics[1].values='a,b';
assert.equal(panelIssue(pie,fields),'');
pie.panel.colors=[{label:'A',color:'#000000'},{label:'A',color:'#aaaaaa'}];
assert(panelIssue(pie,fields));
console.log('Monthly calendar and multi-metric pie tests passed.');

const { mappedMonth } = await import('../src/dataStudio/dashboardInteractions.ts');
const { profileBands, calendarData, supportsPanel3D } = await import('../src/dataStudio/visualization/panelConfig.ts');
assert.deepEqual(mappedMonth('revenue',dates,[{sourceCardId:'date',...month}]),{month:'2026-12',source:'date'});
assert.equal(mappedMonth('other',dates,[{sourceCardId:'date',...month}]),undefined);
assert.equal(mappedMonth('revenue',dates,[{sourceCardId:'date',...month,to:'2026-12-16'}]),undefined);
assert.equal(mappedMonth('revenue',dates,[{sourceCardId:'date',...month,from:'2026-01-01'}]),undefined);
assert(supportsPanel3D({type:'calendar_combo'}));
assert(supportsPanel3D({type:'profile_mix'}));
assert(supportsPanel3D({type:'calendar_combo'},{calendarGrain:'week'}));
assert(supportsPanel3D({type:'calendar_combo'},{calendarGrain:'month'}));
assert(supportsPanel3D({type:'donut'}));
const dailyData=calendarData([
  {series:'ytd',dimension:'2024-02',value:5000},
  {series:'line',dimension:'2024-02-29',value:1875},
  {series:'bar0',dimension:'2024-02-29',value:17},
  {series:'bar1',dimension:'2024-02-29',value:2},
],{divisor:1000});
assert.equal(dailyData.data.length,29);
assert.equal(dailyData.period,'2024-02');
assert.deepEqual(dailyData.data[28],{day:29,bar0:17,bar1:2,line:1.875});
const mixRows=[
  {series:'0a',dimension:'3',value:21},{series:'0b',dimension:'3',value:30},
  {series:'0x',dimension:'3',value:12},{series:'1b',dimension:'3',value:63},
  {series:'0b',dimension:'0',value:8},
];
const mix={breaks:'25,45,66'};
assert.deepEqual(profileBands(mixRows,mix,0)[0],{label:'> 65',first:21,second:30,count:51});
assert.equal(profileBands(mixRows,mix,0)[3].count,8);
assert.equal(profileBands(mixRows,mix,1)[0].count,63);
console.log('Fullscreen period, daily data and profile breakdown tests passed.');

const { pieShareAxisMax } = await import('../src/dataStudio/visualization/panelConfig.ts');
assert.equal(pieShareAxisMax([59.6,36.7,44.1]),70);
assert.equal(pieShareAxisMax([100,20]),100);
assert.equal(pieShareAxisMax([2,4]),10);
assert.equal(pieShareAxisMax([0,0]),100);
console.log('Shared percentage axis tests passed.');

const { chartTargets, togglePoint, calendarPoint } = await import('../src/dataStudio/dashboardInteractions.ts');
const card = (id, dataset_id, name='IsNewPatient', type='boolean', chart_type='column') => ({
  id, mappings:[], columns:[{name,type},{name:'TransactionDate',type:'date'},{name:'Channel',type:'varchar'}],
  chart:{config:{dataset_id,dataset_kind:'STORED',chart_type,filters:[]}},
});
const demo=card('demo','daily','IsNewPatient','boolean','profile_mix');
const totalCard=card('total','daily','IsNewPatient','boolean','kpi');
const outside=card('other','visits','isnewpatient','bool');
const all=[demo,totalCard,outside,card('unrelated','cost','Amount'),card('wrong','cost','IsNewPatient','varchar'),
  card('control','daily','IsNewPatient','boolean','filter_dropdown')];
const links=chartTargets(demo,'IsNewPatient',all,'auto');
assert.deepEqual(links,[{targetCardId:'total',targetColumn:'IsNewPatient'},{targetCardId:'other',targetColumn:'isnewpatient'}]);
assert.deepEqual(chartTargets(demo,'IsNewPatient',all,'dataset'),links.slice(0,1));
assert.deepEqual(chartTargets(demo,'IsNewPatient',all,'manual'),[]);
assert.deepEqual(chartTargets({...demo,mappings:[links[1]]},'IsNewPatient',all,'auto'),[links[1]]);
const base=[{sourceCardId:'clinic',value:'A'},{sourceCardId:'period',from:'2026-12-01',to:'2026-12-31'}];
const patient={column:'IsNewPatient',value:'New',predicate:{operator:'profile_in',value:'true,1'}};
const picked=togglePoint(base,'demo',patient,all,'auto');
assert.deepEqual(togglePoint(picked,'demo',patient,all,'auto'),base);
assert.equal(togglePoint(picked,'demo',{...patient,value:'Returning'},all,'auto').length,3);
assert.equal(togglePoint(picked,'other',{column:'isnewpatient',value:'false'},all,'auto').length,3);
assert.equal(togglePoint(picked,'other',{column:'Channel',value:'A'},all,'auto').length,4);
const controls=[{sourceCardId:'clinic',mappings:[{targetCardId:'total',targetColumn:'Channel'}]},
  {sourceCardId:'period',mappings:[{targetCardId:'total',targetColumn:'TransactionDate'}]}];
const applyPoints=(choices,active)=>dashboardQuery(totalCard.chart.config,'total',totalCard.columns.map(c=>c.name),
  [...controls,...active],choices,[],[]).filters;
assert.deepEqual(applyPoints(picked,[{sourceCardId:'demo',mappings:links}]),[
  {column:'Channel',operator:'eq',value:'A'},{column:'TransactionDate',operator:'gte',value:'2026-12-01'},
  {column:'TransactionDate',operator:'lt',value:'2027-01-01'},{column:'IsNewPatient',...patient.predicate}]);
assert.equal(totalCard.chart.config.filters.length,0);
const monthPoint=calendarPoint('TransactionDate','2026-11','month',10);
const monthSelection=togglePoint(base,'other',monthPoint,all,'auto');
assert.deepEqual(applyPoints(monthSelection,[{sourceCardId:'other',mappings:chartTargets(outside,'TransactionDate',all,'auto')}]).slice(1),
  [{column:'TransactionDate',operator:'gte',value:'2026-11-01'},{column:'TransactionDate',operator:'lt',value:'2026-12-01'}]);
assert.deepEqual(calendarPoint('date','2024-02','week',4).period,{from:'2024-02-29',to:'2024-03-01'});
assert.equal(calendarPoint('date','2025-02','week',4),undefined);
assert.deepEqual(calendarPoint('date','2026-12','day',30).period,{from:'2026-12-31',to:'2027-01-01'});
console.log('Automatic chart links, profile selections and period overrides passed.');
const definition={name:'Group',type:'text',sql:'UPPER("Channel")'};
const calculated=card('derived','daily','Group','varchar');
calculated.chart.config.custom_columns=[definition];
const calcLinks=chartTargets(calculated,'Group',[calculated,totalCard,outside],'auto');
assert.deepEqual(calcLinks,[{targetCardId:'total',targetColumn:'Group',calculation:definition}]);
const derivedQuery=dashboardQuery(totalCard.chart.config,'total',totalCard.columns.map(c=>c.name),
  [{sourceCardId:'derived',mappings:calcLinks}],[{sourceCardId:'derived',value:'A'}],[],[]);
assert.deepEqual(derivedQuery.custom_columns,[definition]);
assert.equal(totalCard.chart.config.custom_columns,undefined);
assert.equal(chartTargets(calculated,'Group',[card('physical','daily','Group','varchar')],'auto').length,0);

const {fullscreenFilters}=await import('../src/dataStudio/visualization/panelConfig.ts');
assert.deepEqual(fullscreenFilters('profile_mix'),{month:true,ytd:true});
for(const month of [true,false])for(const ytd of [true,false]){
  const saved=JSON.parse(JSON.stringify({showFullscreenMonth:month,showFullscreenYtd:ytd}));
  for(const kind of ['profile_mix','pie','donut'])assert.deepEqual(fullscreenFilters(kind,saved),{month,ytd});
  assert.deepEqual(fullscreenFilters('calendar_combo',saved),{month,ytd:false});
  assert.deepEqual(fullscreenFilters('calendar_combo',{...saved,calendarGrain:'week'}),{month:false,ytd:false});
}
console.log('Fullscreen Interaction settings passed.');

import {profileSeries} from '../src/dataStudio/visualization/panelConfig.ts';
const dynamicPanel={breaks:'25,45,66',groups:[{top:1},{categories:[{label:'One',values:'a,b',color:'#111111'}]}]};
const dynamicRows=[['0:A,B','0',5],['0*','3',2],['1#0','2',4]].map(([series,dimension,value])=>({series,dimension,value}));
const autoTab=profileSeries(dynamicRows,dynamicPanel,0);
assert.equal(autoTab.total,7);
assert.deepEqual(autoTab.bands[0].values,[0,2]);
assert.deepEqual(autoTab.slices[1].predicate,{operator:'profile_exclude',value:'["A,B"]'});
assert.equal(profileSeries(dynamicRows,dynamicPanel,1).total,4);
