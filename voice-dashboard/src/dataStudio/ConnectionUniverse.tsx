import { useState, useEffect, useRef, type CSSProperties } from 'react';
import { UniverseDatabaseSourceIcon } from '../design-system/components/universe';
import './connection-universe.css';

export const connectionGroups = [
  {id:'relational', label:'Relational Databases', types:['sqlserver','postgresql','mysql','mariadb','oracle'], color:'#598fdb'},
  {id:'warehouse', label:'Cloud Databases & Warehouses', types:['azure_sql','bigquery','snowflake','redshift'], color:'#35a8d5'},
  {id:'nosql', label:'NoSQL & Search', types:['mongodb','firebase','typesense'], color:'#36ad83'},
  {id:'api', label:'API & Services', types:['rest','odata'], color:'#9d7be3'},
  {id:'files', label:'Files & Spreadsheets', types:['excel','csv','google_sheets'], color:'#5ebd70'},
  {id:'storage', label:'Cloud Storage', types:['azure_blob','amazon_s3'], color:'#e6a24b'},
  {id:'transfer', label:'File Transfer', types:['sftp'], color:'#d77ca0'},
  {id:'other', label:'Other Sources', types:[], color:'#8293a7'},
];
export const sourceLabels: Record<string,string> = {sqlserver:'SQL Server',postgresql:'PostgreSQL',mysql:'MySQL',mariadb:'MariaDB',oracle:'Oracle',azure_sql:'Azure SQL',bigquery:'BigQuery',snowflake:'Snowflake',redshift:'Redshift',mongodb:'MongoDB',firebase:'Firebase',typesense:'Typesense',rest:'REST API',odata:'OData',excel:'Excel',csv:'CSV',google_sheets:'Google Sheets',azure_blob:'Azure Blob',amazon_s3:'Amazon S3',sftp:'SFTP'};
export function connectionGroup(type: string) {
  const normalized = type.trim().toLowerCase();
  const aliases: Record<string,string> = {postgres:'postgresql',mssql:'sqlserver',sql_server:'sqlserver',rest_api:'rest',s3:'amazon_s3',azure_blob_storage:'azure_blob',googlesheets:'google_sheets',xlsx:'excel'};
  return connectionGroups.find(g=>g.types.includes(aliases[normalized] || normalized))?.id || 'other';
}
// Each category has its own elliptical path in the same normalized SVG space.
const orbitSpec: Record<string, readonly [number,number,number,number,number,number]> = {
  relational:[215,120,12,1200,0.1,1], warehouse:[310,155,-12,1800,1.3,1],
  nosql:[370,160,8,2520,2.5,-1], api:[260,145,-24,1560,3.5,1],
  files:[335,170,18,2160,4.5,-1], storage:[395,120,-8,3000,5.2,1],
  transfer:[410,185,4,3600,5.9,-1], other:[285,180,22,3600,2.9,1],
};
function orbitPosition(id:string, angle:number) {
  const [rx,ry,tilt]=orbitSpec[id]; const r=tilt*Math.PI/180;
  const x=rx*Math.cos(angle), y=ry*Math.sin(angle);
  return {x:500+x*Math.cos(r)-y*Math.sin(r),y:260+x*Math.sin(r)+y*Math.cos(r),depth:Math.sin(angle)};
}
// Deterministic star dust: stable across renders and theme switches.
// Three uneven bands suggest Saturn's rings without solid outlines.
const ringDust = Object.fromEntries(Object.keys(orbitSpec).map((id, index) => {
  const [rx, ry, tilt] = orbitSpec[id];
  const rand = (n:number) => { const v = Math.sin(n * 127.1 + index * 311.7) * 43758.5453; return v - Math.floor(v); };
  return [id, Array.from({length: 210}, (_, i) => {
    const angle = (i + rand(i*5+1)) * 2*Math.PI / 210;
    const spread = (rand(i*5+2)-.5)*13;
    const x=(rx+spread)*Math.cos(angle), y=(ry+spread*.48)*Math.sin(angle);
    const r=tilt*Math.PI/180;
    return {x:500+x*Math.cos(r)-y*Math.sin(r),y:260+x*Math.sin(r)+y*Math.cos(r),radius:.42+rand(i*5+3)*.85,opacity:.22+rand(i*5+4)*.62};
  })];
}));
function CategoryObject({id}:{id:string}) {
  // Geometry only; the existing brand marks remain visible above each object.
  return <svg className="cu-category-object" viewBox="0 0 80 52" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round">
    <ellipse className="cu-object-shadow" cx="40" cy="45" rx="25" ry="4" stroke="none"/>
    {id==='relational' ? <g><path className="cu-object-face" d="M17 13v23c0 11 46 11 46 0V13Z"/><ellipse className="cu-object-top" cx="40" cy="13" rx="23" ry="8"/><path d="M17 24c0 11 46 11 46 0M17 31c0 11 46 11 46 0"/></g>
    : id==='warehouse' ? <g><path className="cu-object-face" d="M40 3 65 15 65 34 40 47 15 34 15 15Z"/><path className="cu-object-top" d="M40 3 65 15 40 27 15 15Z"/><path d="M40 27v20M27 21l13-7 13 7M25 28v6m7-3v6m21-9v6"/></g>
    : id==='nosql' ? <g><path className="cu-object-face" d="M40 5 60 16 60 36 40 47 20 36 20 16Z"/><path d="M40 5v42M20 16l20 12 20-12M20 36l20-8 20 8"/><circle className="cu-object-top" cx="40" cy="28" r="8"/><circle cx="40" cy="28" r="3"/></g>
    : id==='api' ? <g><ellipse className="cu-object-face" cx="40" cy="26" rx="25" ry="17"/><ellipse cx="40" cy="26" rx="17" ry="11"/><path d="M15 26h12m26 0h12M40 9v6m0 22v6"/><path className="cu-object-top" d="m40 17 9 9-9 9-9-9Z"/><circle cx="40" cy="26" r="3"/></g>
    : id==='files' ? <g><path className="cu-object-face" d="M19 13 49 7 65 19v19l-35 9-11-10Z"/><path className="cu-object-top" d="M14 9 48 3 61 15v21l-34 9-13-10Z"/><path d="m48 3 0 13 13-1M23 19l22-5m-22 12 29-7m-29 14 29-7m-16-9v18"/></g>
    : id==='storage' ? <g><path className="cu-object-face" d="M12 17 40 6 68 17v21L40 48 12 38Z"/><path className="cu-object-top" d="m12 17 28-11 28 11-28 11Z"/><path d="M40 28v20M26 23v10l8 3v-10m12 7 15-5m-15 11 15-5"/></g>
    : id==='transfer' ? <g><path className="cu-object-face" d="m9 25 23-15 29 7 10 9-23 15-29-7Z"/><path className="cu-object-top" d="m9 25 23-15 29 7-23 15Z"/><path d="m38 32 10 9M20 24l19-8m-4 1 7-1-3 5M47 34l14-9m-5 0 7-1-3 6"/></g>
    : <g><path className="cu-object-face" d="m40 5 25 21-25 21-25-21Z"/><path d="m15 26 25-7 25 7M40 19V5m0 14v28"/></g>}
  </svg>;
}

type Item = {connection_type:string; is_active:boolean};
export default function ConnectionUniverse({items, unavailable, onSelect}: {items:Item[]; unavailable:boolean; onSelect:(id:string)=>void}) {
  const [hover,setHover] = useState<string|null>(null);
  const [paused,setPaused]=useState(false);
  const [coreHover,setCoreHover]=useState(false);
  const stage=useRef<HTMLDivElement>(null);
  const nodes=useRef<Record<string,HTMLButtonElement|null>>({});
  const angles=useRef<Record<string,number>>({});
  const stopped=useRef(false);
  stopped.current=paused||hover!==null||coreHover;
  useEffect(()=>{
    let frame=0, last=0, visible=true;
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
    const mobile=window.matchMedia('(max-width:700px)');
    const observer=typeof IntersectionObserver!=='undefined' ? new IntersectionObserver(entries=>{visible=entries[0]?.isIntersecting??true;}) : null;
    if(stage.current) observer?.observe(stage.current);
    const tick=(now:number)=>{
      // Sample every display frame; cap elapsed time to avoid jumps after stalls.
      const dt=last?Math.min((now-last)/1000,.05):0; last=now;
      const freeze=stopped.current||reduced.matches||mobile.matches||document.hidden||!visible||document.documentElement.dataset.performance==='static';
      const width=stage.current?.clientWidth??0, height=stage.current?.clientHeight??0;
      for(const [id,el] of Object.entries(nodes.current)) {
        if(!el) continue;
        const spec=orbitSpec[id]; const angle=angles.current[id]??spec[4];
        angles.current[id]=freeze?angle:angle+dt*2*Math.PI/spec[3]*spec[5];
        const pos=orbitPosition(id,angles.current[id]);
        // Keep layout anchors fixed; move only the composited transform.
        const origin=orbitPosition(id,spec[4]);
        el.style.setProperty('--cu-drift-x', `${(pos.x-origin.x)*width/1000}px`);
        el.style.setProperty('--cu-drift-y', `${(pos.y-origin.y)*height/520}px`);
        el.style.setProperty('--cu-depth',String(.94+.06*(pos.depth+1)/2));
        el.style.zIndex=el.matches(':hover,:focus')?'6':pos.depth<0?'1':'3';
      }
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);observer?.disconnect();};
  },[]);
  const groups=connectionGroups.filter(g=>g.id!=='other'||items.some(i=>connectionGroup(i.connection_type)==='other'));
  const stats=groups.map(g=>{const rows=items.filter(i=>connectionGroup(i.connection_type)===g.id); return {...g,total:rows.length,active:rows.filter(i=>i.is_active).length};});
  const total=items.length, active=items.filter(i=>i.is_active).length;
  return <div className="cu-overview">
    <div className="cu-heading"><div><span>DATA INTELLIGENCE / CONNECTION UNIVERSE</span><h2>Your connected data ecosystem</h2><p>Explore data sources by category. Select a group to open its connections.</p></div><div className="cu-summary"><strong>{unavailable?'—':total}</strong> Connections <strong>{unavailable?'—':active}</strong> Active</div></div>
    <div className="cu-motion-controls"><button type="button" aria-pressed={paused} onClick={()=>setPaused(v=>!v)}>{paused?'Resume orbit':'Pause orbit'}</button></div>
    <div className="cu-orbit cu-slow-orbit" ref={stage}>
      <div className="cu-atmosphere" aria-hidden="true"/>
      <svg className="cu-rings" viewBox="0 0 1000 520" preserveAspectRatio="none" aria-hidden="true">
        <g fill="currentColor">
          {stats.map(g=><g key={g.id} className={'cu-star-ring'+(hover===g.id?' is-focused':'')}>{ringDust[g.id].map((p,i)=><circle key={i} cx={p.x} cy={p.y} r={p.radius} opacity={p.opacity}/>)}</g>)}
        </g>
      </svg>
      <div className="cu-core" tabIndex={0} onMouseEnter={()=>setCoreHover(true)} onMouseLeave={()=>setCoreHover(false)} onFocus={()=>setCoreHover(true)} onBlur={()=>setCoreHover(false)} aria-label={`${unavailable?'Count unavailable':total+' connections, '+active+' active'}`}><div className="cu-orb-halo" aria-hidden="true"/><div className="cu-orb"><span>CORE</span><strong>ANALYTICS</strong></div><small>Connection Universe</small>{coreHover&&<span className="cu-core-tip">{unavailable?'Data unavailable':`${total} connections · ${active} active · ${total-active} inactive`}</span>}</div>
      {stats.map(g=>{const pos=orbitPosition(g.id,orbitSpec[g.id][4]);return <button type="button" key={g.id} ref={el=>{nodes.current[g.id]=el;}} className={'cu-node'+(hover===g.id?' is-focused':'')} style={{left:`${pos.x/10}%`,top:`${pos.y/5.2}%`,'--cu-node-color':g.color} as CSSProperties} onMouseEnter={()=>setHover(g.id)} onMouseLeave={()=>setHover(null)} onFocus={()=>setHover(g.id)} onBlur={()=>setHover(null)} onClick={()=>onSelect(g.id)} aria-label={`${g.label}: ${unavailable?'count unavailable':`${g.total} connections, ${g.active} active`}`}>
        <span className="cu-node-visual"><span className="cu-node-icons">{g.types.slice(0,4).map(t=><UniverseDatabaseSourceIcon key={t} type={t}/>)}{!g.types.length&&<UniverseDatabaseSourceIcon type="other"/>}</span><CategoryObject id={g.id}/></span><strong>{g.label}</strong>
        <span className="cu-node-tip" role="tooltip"><b>{unavailable?'—':g.total} connections</b><span>{unavailable?'Data unavailable':`${g.active} active · ${g.total-g.active} inactive`}</span><small>{g.types.map(t=>sourceLabels[t]||t).join(' · ')}</small></span>
      </button>;})}
    </div>
    <div className="cu-footnote">Counts reflect saved connections visible to your account. Catalog previews and file uploads are not counted unless registered as connections.</div>
  </div>;
}
