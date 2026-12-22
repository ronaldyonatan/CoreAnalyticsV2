import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Layers, CalendarClock, ChartColumn, Database, FileChartColumn, GitFork, LayoutDashboard, Minus, MonitorPlay, Plus, Presentation, Server, ShieldCheck, Table2, Target, Users, Workflow } from 'lucide-react';
import LineageCanvas from './LineageCanvas';
import { labels, type Node, type Hit } from './lineageGraph';
import { branchKey, type Side, cardWidth, connected, layoutLineage } from './lineageLayout';

const icons={connection:Server,dataset:Database,chart:ChartColumn,metric:FileChartColumn,pipeline:GitFork,
  dashboard:LayoutDashboard,deck:Presentation,meeting:Users,kpi:Target,activity:Workflow,analysis:Table2,
  briefing:MonitorPlay,schedule:CalendarClock,policy:ShieldCheck};
type Props={root:Node;upstream:Hit[];hits:Hit[];matches?:Set<string>;selected:string;onSelect:(id:string)=>void};
type View={folds:Set<string>|'compact';anchor?:string};

export default function LineageDiagram({root,upstream,hits,matches,selected,onSelect}:Props){
  const [size,resize]=useState({width:0,height:0});
  const aspect=Math.max(1,size.width-44)/Math.max(1,size.height-38);
  const [{folds:view,anchor},setView]=useState<View>(()=>({folds:matches||selected?new Set():'compact'}));
  const scene=useMemo(()=>layoutLineage(root,upstream,hits,matches,aspect,view),[root,upstream,hits,matches,aspect,view]);
  const folded=view==='compact'?scene.compact:view;
  // Only explicit filter changes reveal all matching paths, not initial mount or resize.
  const scope=useRef({hits,matches});
  useLayoutEffect(()=>{
    if(scope.current.hits===hits&&scope.current.matches===matches)return;
    scope.current={hits,matches};
    setView({folds:new Set()});
  },[hits,matches]);
  const previous=useRef(selected);
  useLayoutEffect(()=>{
    if(selected&&!scene.points.some(p=>p.node.key===selected)){
      // Close a hidden inspector, or reveal the object chosen via an inspector link.
      if(previous.current===selected)onSelect('');
      else if(folded.size)setView({folds:new Set(),anchor:previous.current||root.key});
    }
    previous.current=selected;
  },[scene,selected,onSelect,folded]);
  function toggle(key:string,anchor:string){
    setView(({folds})=>{
      const next=new Set(folds==='compact'?scene.compact:folds);
      if(next.has(key))next.delete(key);else next.add(key);
      return {folds:next,anchor};
    });
  }
  const [hover,highlight]=useState('');
  const id=useId().replace(/:/g,'');
  useLayoutEffect(()=>highlight(''),[scene]);
  // When an outer branch is folded its badge extends beyond the last card.
  const inset=folded.size?88:0;
  const fit=Math.max(.001,Math.min(1.4,(size.width-44)/(scene.width+inset),(size.height-38)/scene.height));
  const focus=selected||hover;
  const active=selected?scene.points.find(p=>p.node.key===selected):undefined;
  const ancestors=connected(scene.parents,focus),descendants=connected(scene.children,focus);
  const related=(key:string)=>!focus||ancestors.has(key)||descendants.has(key);

  function branch(node:Node,side:Side,x:number,y:number,height:number){
    const key=branchKey(side,node.key);
    const count=scene.branches.get(key);
    if(!count)return null;
    const closed=folded.has(key);
    const text=(closed?'Buka ':'Tutup ')+count+(side==='in'?' sumber':' cabang')+' · '+node.name;
    const width=closed?(count>=100?55:42):24;
    const offset=width/2-7;
    return <button type="button" className="lf-branch" data-side={side} data-kind={node.kind}
      data-root={node.key===root.key} aria-expanded={!closed} title={text} aria-label={text}
      style={{top:y+height/2,left:side==='in'?x-offset:x+cardWidth+offset,width}}
      onClick={()=>toggle(key,node.key)}>
      {closed?<><Plus size={14}/>{count}</>:<Minus size={15}/>}
    </button>
  }

  return <LineageCanvas scene={scene} anchor={anchor} size={size} resize={resize} fit={fit} empty={matches?.size===0}
    selection={active&&{x:active.x+cardWidth/2,y:active.y+active.height/2}}
    disclosure={
      <div className="lf-disclosure">
        <button type="button" className="lf-compact" disabled={!scene.compact.size||view==='compact'}
          onClick={()=>setView({folds:'compact',anchor:root.key})}>Ringkas</button>
        <button type="button" className="lf-expand" disabled={!folded.size} onClick={()=>setView({folds:new Set(),anchor:root.key})}>Buka semua</button>
        {scene.hidden>0&&<small role="status">{scene.hidden} objek tersembunyi</small>}
      </div>
    }>
    <svg className="lf-lines" aria-hidden="true" width={scene.width} height={scene.height-scene.pad}>
      <defs>{['normal','active','possible'].map(state=><marker key={state} id={id+state} markerWidth="8" markerHeight="8" refX="1" refY="4" orient="auto" markerUnits="userSpaceOnUse">
        <path className={'lf-tip '+state} d="M0,0 L7,4 L0,8 Z"/>
      </marker>)}</defs>
      {scene.links.map(link=>{
        const lit=focus&&(ancestors.has(link.from)&&ancestors.has(link.to)||descendants.has(link.from)&&descendants.has(link.to));
        const state=link.possible?'possible':lit?'active':'normal';
        return <path key={link.from+'>'+link.to} d={link.path} className={'lf-line '+state}
          opacity={focus&&!lit ? .16 : 1} markerEnd={'url(#'+id+state+')'}/>;
      })}
    </svg>
    {scene.points.map(({node,x,y,height,possible})=>{
      const group=scene.groups.get(node.key);
      if(group)return <button key={node.key} type="button" className="lf-node lf-group" data-kind={node.kind} data-slim={height<60} data-tight={height<30}
        style={{left:x,top:y,height,width:cardWidth}} aria-expanded="false"
        aria-label={'Buka '+group.count+' '+labels[node.kind]} onClick={()=>toggle(node.key,root.key)}>
        <i><Layers size={18}/></i><span><b>{group.count} {labels[node.kind]}</b></span><Plus size={18}/>
      </button>;
      const Icon=icons[node.kind];
      const title=labels[node.kind]+(node.kind==='deck'?' · '+node.description.split(' · ')[0]:'');
      return <Fragment key={node.key}>
      <button type="button" className="lf-node impact-node" data-kind={node.kind}
        data-root={node.key===root.key} data-slim={height<60} data-tight={height<30} data-muted={!related(node.key)}
        style={{left:x,top:y,height,width:cardWidth}} aria-pressed={selected===node.key}
        title={title+' · '+node.name+' — '+node.description} aria-label={title+' · '+node.name+(possible?' · Periksa':'')}
        onPointerEnter={e=>{if(e.pointerType==='mouse')highlight(node.key)}} onPointerLeave={()=>highlight('')}
        onClick={()=>{highlight('');onSelect(selected===node.key?'':node.key)}}>
        <i><Icon size={height<60?16:20}/></i>
        <span>{height>=60&&<small>{title}</small>}<b style={{fontSize:height<60?15:Math.min(17,Math.max(14,13/fit))}}>{node.name}</b></span>
        {possible&&<em title="Penggunaan kolom perlu diperiksa">?</em>}
      </button>
      {branch(node,'in',x,y,height)}
      {branch(node,'out',x,y,height)}
      </Fragment>
    })}
  </LineageCanvas>
}
