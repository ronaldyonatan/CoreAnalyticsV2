import {layoutLineage,connected,cardWidth} from '../src/dataStudio/lineageLayout.ts';
import assert from 'node:assert/strict';
import {buildGraph,traverse,chartReferences} from '../src/dataStudio/lineageGraph.ts';

const fields=['Amount','AmountNet','Qty','Date','Branch'];
const config={dataset_id:'output',chart_type:'bar',dimension:'Date',measure:'Revenue',aggregation:'sum',
  custom_columns:[{name:'Revenue',sql:"CASE WHEN [Branch] = 'Qty' THEN Adjusted ELSE 0 END"},
                  {name:'Adjusted',sql:'[Amount] * 2 /* AmountNet */'},
                  {name:'Unused',sql:'Qty'}]};
assert.deepEqual(chartReferences(config,fields).metrics[0].fields,['Branch','Amount']);
const pipeline=(pipeline_id,datasetId)=>({pipeline_id,pipeline_name:pipeline_id,version:1,document:{
  nodes:[{id:'in',data:{label:'Input Dataset',datasetId}},{id:'calc',data:{label:'Add Formula',formulas:[{expression:'Amount + 1'}]}}],
  edges:[{source:'in',target:'calc'}]}});
const deck={id:'d',name:'Deck',version:1,filters:{},charts:[{chart:'graph',slide:2}],meetings:[{id:'meeting',name:'One'}]};
const meta={fields,analyses:[],links:[]};
const dashboard={id:'board',name:'Dashboard',version:1,published:true,document:{cards:[{chart_id:'graph',id:'card'}],
  global_filters:[{dataset_id:'output',column:'Qty'}]}};
const docs={
  datasets:[{dataset_id:'src',connection_id:'sql',dataset_name:'Source',connection_name:'SQL'},
    {dataset_id:'stage',dataset_name:'Stage',pipeline_id:'one'},{dataset_id:'output',dataset_name:'Output',pipeline_id:'two'}],
  pipelines:[pipeline('one','src'),pipeline('two','stage')],
  charts:[{chart_id:'graph',name:'Monthly',config,version:1}],
  dashboards:[dashboard,{...dashboard,published:false,version:2}],
  decks:[deck,{...deck,version:2,charts:[],meetings:[{id:'new',name:'New'}]}],
  policies:[],briefing:[],schedules:[],
  extras:new Map([['src',meta],['stage',meta],['output',{...meta,links:[{id:'k',name:'Plan',year:2026,field:'Amount',
    activities:[{id:'a',year:2026,name:'Annual'}]}],analyses:[{id:'mine',name:'Analysis',fields:['Qty']}]}]])};
const g=buildGraph(docs);
const downstream=traverse(g,'dataset:src','amount');
const meeting=downstream.find(h=>h.node.key==='meeting:meeting');
assert.ok(meeting.possible);
assert.deepEqual(meeting.path,['dataset:src','pipeline:one','dataset:stage','pipeline:two','dataset:output','metric:graph/0','chart:graph','deck:d/1','meeting:meeting']);
assert.ok(!downstream.some(h=>h.node.key==='meeting:new'));
assert.equal(downstream.find(h=>h.node.key==='pipeline:one').possible,false);
assert.ok(traverse(g,'dataset:src','Qty').every(h=>h.possible));
assert.ok(traverse(g,'chart:graph','',true).some(h=>h.node.key==='connection:sql'));
const used=traverse(g,'dataset:output','Amount');
assert.ok(used.every(h=>!h.possible));
assert.equal(used.filter(h=>h.node.kind==='dashboard').length,1);
assert.equal(used.find(h=>h.node.kind==='dashboard').via.length,2);
assert.ok(used.some(h=>h.node.key==='activity:a'));
assert.deepEqual(traverse(g,'dataset:output','Qty').map(h=>h.node.key).sort(),['analysis:mine','dashboard:board']);
assert.equal(traverse(g,'dataset:output','AmountNet').length,0);
g.edges.push({from:'dataset:output',to:'pipeline:one',reason:'cycle'});
assert.equal(traverse(g,'dataset:src','Amount').length,downstream.length);
console.log('PASS lineage graph, expressions, ETL chain, filters, published/draft, deck revisions, KPIs, cycles');

const start='dataset:output';
const root=g.nodes.get(start), sources=traverse(g,start,'',true);
for(const aspect of [.65,1.7,3.2]){
  const diagram=layoutLineage(root,sources,used,undefined,aspect);
  const drawn=new Set(diagram.points.map(p=>p.node.key));
  assert.deepEqual(drawn,new Set([start,...sources.concat(used).map(h=>h.node.key)]));
  assert.ok(diagram.points.every(p=>p.y>=0&&p.x>=0&&p.y+p.height<=diagram.height&&p.x+cardWidth<=diagram.width));
  assert.ok(!diagram.points.some((a,i)=>diagram.points.slice(i+1).some(b=>a.x===b.x&&a.y<b.y+b.height&&b.y<a.y+a.height)));
  assert.ok(diagram.links.every(l=>drawn.has(l.from)&&drawn.has(l.to)&&!l.path.includes('NaN')));
  assert.ok(!diagram.links.some(l=>l.from===start&&l.to==='dashboard:board'),'excluded filter leaked into edges');
  const focused=layoutLineage(root,sources,used,new Set(['meeting:meeting']),aspect);
  assert.ok(!focused.points.some(p=>p.node.kind==='kpi'));
  assert.ok(connected(focused.parents,'meeting:meeting').has('connection:sql'));
  assert.ok(connected(focused.children,start).has('meeting:meeting'));
}
console.log('PASS diagram fit, filtering, hidden branches and path highlighting');

// A dashboard can consume multiple charts. Folding one input must not
// disconnect another input, or leave an orphan when both are folded.
const shared=buildGraph({...docs,
  charts:[...docs.charts,{chart_id:'second',name:'Weekly',version:1,config}],
  dashboards:[{...dashboard,document:{cards:[...dashboard.document.cards,{id:'card2',chart_id:'second'}]}}]});
const uses=traverse(shared,start,'Amount');
const upstream=traverse(shared,start,'',true);
function folded(...ids){
  return layoutLineage(root,upstream,uses,undefined,2,new Set(ids));
}
const has=(map,id)=>map.points.some(p=>p.node.key===id);
const one=folded('out:chart:graph');
assert.ok(has(one,'dashboard:board')&&!has(one,'deck:d/1')&&!has(one,'meeting:meeting'));
assert.deepEqual([...one.parents.get('dashboard:board')],['chart:second']);
assert.equal(one.hidden,2);
assert.equal(one.branches.get('out:chart:graph'),2);
assert.ok(!has(folded('out:chart:graph','out:chart:second'),'dashboard:board'));
assert.ok(!has(folded('in:pipeline:two'),'dataset:stage'));
assert.ok(has(folded('in:pipeline:two'),'chart:graph'));
assert.equal(folded('in:'+start,'out:'+start).points.length,1);
const bulk=buildGraph({...docs,charts:Array.from({length:16},(_,i)=>({chart_id:'g'+i,name:'Volume '+i,config,version:1}))});
const many=traverse(bulk,start,'Amount');
const summary=layoutLineage(root,upstream,many);
const foldedMany=layoutLineage(root,upstream,many,undefined,2,summary.compact);
assert.deepEqual(layoutLineage(root,upstream,many,undefined,2,'compact'),foldedMany);
assert.equal(foldedMany.groups.get('group:out:metric').count,16);
assert.equal(foldedMany.hidden,summary.points.length-foldedMany.points.length+1);
const expandGroup=new Set(summary.compact);
expandGroup.delete('group:out:metric');
const step=layoutLineage(root,upstream,many,undefined,2,expandGroup);
assert.equal(step.points.filter(p=>p.node.kind==='metric').length,16);
assert.equal(step.points.filter(p=>p.node.kind==='chart').length,0);
expandGroup.delete('out:metric:g3/0');
assert.ok(has(layoutLineage(root,upstream,many,undefined,2,expandGroup),'chart:g3'));
console.log('PASS independent upstream/downstream folds, shared consumers, summary groups and stepwise expansion');
