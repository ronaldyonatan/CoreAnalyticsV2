import type { Edge, Hit, Node } from './lineageGraph';

export const cardWidth = 212;
const stride = cardWidth + 66;
type Point = {node:Node;x:number;y:number;height:number;possible:boolean};
type Link = {from:string;to:string;possible:boolean;path:string};
type Index = Map<string,Set<string>>;
export type Side = 'in'|'out';
export const branchKey=(side:Side,id:string)=>side+':'+id;


function add(index:Index, key:string, value:string) {
  if(!index.has(key))index.set(key,new Set());
  index.get(key)!.add(value);
}
export function connected(index:Index,key:string) {
  const found=new Set([key]);
  for(const id of found)for(const next of index.get(id)??[])found.add(next);
  return found;
}

// Use only the edges traversed for this field. A visible chart may also be
// connected by a different column that was excluded from this analysis.
export function layoutLineage(root:Node,upstream:Hit[],hits:Hit[],matches?:Set<string>,aspect=1.8,view:ReadonlySet<string>|'compact'=new Set()) {
  const all=[...upstream,...hits];
  const inputs:Index=new Map(), outputs:Index=new Map();
  const byKey=new Map(all.map(h=>[h.node.key,h]));
  const edges=new Set<Edge>();
  for(const h of all)for(const edge of h.via) {
    edges.add(edge);
    add(inputs,edge.to,edge.from);
    add(outputs,edge.from,edge.to);
  }
  const scope=new Set([root.key]);
  if(matches){
    for(const key of matches)for(const ancestor of connected(inputs,key))scope.add(ancestor);
  }else for(const key of byKey.keys())scope.add(key);

  // Parallel links share one line. Prefer the route through a metric over
  // the chart's shortcut via a dimension. Both remain in the inspector.
  const forward:Index=new Map(), backward:Index=new Map();
  for(const {from,to} of edges) {
    if(!scope.has(from)||!scope.has(to))continue;
    if(byKey.get(to)?.node.kind==='chart'&&[...(inputs.get(to)??[])].some(id=>
      byKey.get(id)?.node.kind==='metric'&&scope.has(id)&&outputs.get(from)?.has(id)))continue;
    add(forward,from,to);add(backward,to,from);
  }

  // Only walk away from the object being inspected. Folding one path never
  // removes a shared object reached through another open path.
  const children:Index=new Map(), parents:Index=new Map();
  const included=new Set([root.key]);
  const branches=new Map<string,number>(), compact=new Set<string>();
  const groups=new Map<string,{node:Node;count:number}>();
  // Compute the initial folds before positioning cards so a large graph never
  // needs a full layout (or a frame showing every branch) on first open.
  function prepare(side:Side,index:Index,sideHits:Hit[]){
    for(const {node} of sideHits){
      if(index.has(node.key))compact.add(branchKey(side,node.key));
    }
    const bundles=new Map<string,string[]>();
    for(const id of index.get(root.key)??[]){
      const group='group:'+side+':'+byKey.get(id)!.node.kind;
      if(!bundles.has(group))bundles.set(group,[]);
      bundles.get(group)!.push(id);
    }
    for(const [group,ids] of bundles)if(ids.length>=6)compact.add(group);
    return bundles;
  }
  const sources=prepare('in',backward,upstream);
  const consumers=prepare('out',forward,hits);
  if(!compact.size){
    if(backward.has(root.key))compact.add(branchKey('in',root.key));
    if(forward.has(root.key))compact.add(branchKey('out',root.key));
  }
  const folded=view==='compact'?compact:view;
  function walk(side:Side,index:Index,bundles:Map<string,string[]>){
    const branch=(id:string)=>branchKey(side,id);
    const layer=new Set([root.key]);
    for(const key of layer){
      const targets=index.get(key);
      if(!targets?.size)continue;
      branches.set(branch(key),targets.size);
      if(folded.has(branch(key)))continue;
      const next=new Set(targets);
      // Summary cards are visual controls, never persisted graph objects.
      if(key===root.key)for(const [group,ids] of bundles){
        if(!folded.has(group))continue;
        for(const id of ids)next.delete(id);
        const kind=byKey.get(ids[0])!.node.kind;
        groups.set(group,{node:{key:group,name:'',kind,description:'',identity:group},count:ids.length});
        next.add(group);
      }
      for(const id of next){
        const from=side==='in'?id:key, to=side==='in'?key:id;
        add(children,from,to);add(parents,to,from);
        included.add(id);
        layer.add(id);
      }
    }
  }
  walk('in',backward,sources);
  walk('out',forward,consumers);
  const hidden=scope.size-included.size+groups.size;

  // Longest path ranks align parallel branches. Fall back to traversal
  // depth for cyclic references, routed outside the rows below.
  const rank=new Map<string,number>();
  const indegree=new Map([...included].map(k=>[k,parents.get(k)?.size??0]));
  const queue=[...included].filter(k=>!indegree.get(k));
  for(const key of queue){
    for(const next of children.get(key)??[]){
      rank.set(next,Math.max(rank.get(next)??0,(rank.get(key)??0)+1));
      indegree.set(next,indegree.get(next)!-1);
      if(!indegree.get(next))queue.push(next);
    }
  }
  const lanes:Node[][]=[];
  for(const key of included){
    const hit=byKey.get(key);
    const i=indegree.get(key)?hit?.depth??0:rank.get(key)??0;
    (lanes[i]??=[]).push(hit?.node??groups.get(key)?.node??root);
  }
  const columns=lanes.filter(Boolean);
  // Order adjacent lanes by the average position of their neighbours.
  const order=new Map<string,number>();
  function arrange(lane:Node[],index:Index) {
    const scores=new Map(lane.map(n=>{
      const row=[...index.get(n.key)??[]].flatMap(k=>order.has(k)?[order.get(k)!]:[]);
      return [n.key,row.length?row.reduce((a,b)=>a+b,0)/row.length:2];
    }));
    lane.sort((a,b)=>scores.get(a.key)!-scores.get(b.key)!);
    lane.forEach((n,i)=>order.set(n.key,(i+.5)/lane.length));
  }
  for(let i=0;i<2;i++){
    for(const lane of columns)arrange(lane,parents);
    for(const lane of [...columns].reverse())arrange(lane,children);
  }
  // Spend spare width on readable labels. Compress only the tall lanes
  // before scaling the whole map down for a wide presentation screen.
  const width=(columns.length-1)*stride+cardWidth;
  const room=width/Math.max(.1,aspect)-32;
  const sizes=columns.map(lane=>{
    const step=Math.max(lane.length<=5?74:0,Math.floor(room/lane.length));
    if(step<57){
      const gap=step<34?5:7;
      return {height:Math.max(22,step-gap),gap};
    }
    return {height:Math.min(78,Math.max(52,step-13)),gap:Math.min(26,Math.max(5,step-78))};
  });
  const heights=columns.map((lane,i)=>lane.length*(sizes[i].height+sizes[i].gap)-sizes[i].gap);
  const height=Math.max(...heights);
  const points=new Map<string,Point>();
  columns.forEach((lane,i)=>{
    const size=sizes[i];
    const gap=lane.length>1?Math.min(size.gap+50,(height-size.height*lane.length)/(lane.length-1)):0;
    const top=(height-(size.height+gap)*lane.length+gap)/2;
    lane.forEach((node,j)=>points.set(node.key,{node,x:i*stride,y:top+j*(size.height+gap),
      height:size.height,possible:!!byKey.get(node.key)?.possible}));
  });
  let bypass=false;
  const links:Link[]=[];
  for(const [from,targets] of children)for(const to of targets){
    const a=points.get(from)!,b=points.get(to)!;
    const x=a.x+cardWidth,y=a.y+a.height/2,u=b.x-(branches.has(branchKey('in',to))?24:6),v=b.y+b.height/2;
    let path='M'+x+' '+y;
    if(b.x-a.x===stride){
      const mid=(x+u)/2;
      path+=' C'+mid+' '+y+' '+mid+' '+v+' '+u+' '+v;
    }
    else {
      bypass=true;
      const dir=u>x?1:-1;
      path+=' H'+(x+13)+' Q'+(x+24)+' '+y+' '+(x+24)+' '+(y-11)+' V-9 Q'+(x+24)+' -20 '+(x+24+11*dir)+' -20 H'+(u-35*dir)+' Q'+(u-24)+' -20 '+(u-24)+' -9 V'+(v-11)+' Q'+(u-24)+' '+v+' '+(u-13)+' '+v+' H'+u;
    }
    links.push({from,to,possible:a.possible||b.possible,path});
  }
  const pad=bypass?32:0;
  return {points:[...points.values()],links,parents,children,pad,branches,compact,groups,hidden,
    width,height:height+pad};
}
