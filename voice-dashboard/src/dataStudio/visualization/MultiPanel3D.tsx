import {useChartRotation} from '../../components/ChartRotation';
import {useMemo, useState} from 'react';
import {Canvas} from '@react-three/fiber';
import {Html, Line, OrbitControls} from '@react-three/drei';
import * as THREE from 'three';
import {calendarAxes, pieCategoryColors, pieShareAxisMax} from './panelConfig';
import type {CalendarConfig, PieConfig} from './panelConfig';
import type {ChartResultRow} from './chartTypes';

type Point={day:string;bar0:number;bar1:number;line:number};
const fmt=(n:number)=>n.toLocaleString('id-ID',{maximumFractionDigits:2});

function CalendarScene({points,panel,rotate}:{points:Point[];panel:CalendarConfig;rotate:boolean}) {
  const [hover,setHover]=useState<Point|null>(null);
  const axes=calendarAxes(points), maxQty=axes.left.domain[1], maxLine=axes.right.domain[1];
  const step=10/Math.max(points.length,1), start=-5;
  const line=points.map((p,i)=>[start+step*(i+.5),.15+4*p.line/maxLine,.15] as [number,number,number]);
  return <>
    <ambientLight intensity={1.2}/><directionalLight position={[4,9,6]} intensity={2}/><gridHelper args={[18,24,'#23577a','#143147']} position={[0,0,0]}/>
    {axes.left.ticks.map(t=><group key={'l'+t}><Line points={[[-5.3,4*t/maxQty,0],[5.2,4*t/maxQty,0]]} color="#176384" transparent opacity={.35}/><Html position={[-5.6,4*t/maxQty,0]} center><span className="cl-three-tick">{fmt(t)}</span></Html></group>)}
    {axes.right.ticks.map(t=><Html key={'r'+t} position={[5.55,4*t/maxLine,0]} center><span className="cl-three-tick" style={{color:panel.line.color}}>{fmt(t)}</span></Html>)}
    {points.map((p,i)=>{const x=start+step*(i+.5),h0=4*p.bar0/maxQty,h1=4*p.bar1/maxQty;return <group key={p.day}>
      {h0>0 && <mesh position={[x,h0/2,0]} onPointerOver={e=>{e.stopPropagation();setHover(p)}} onPointerOut={()=>setHover(null)}><boxGeometry args={[Math.min(step*.56,.48),h0,.42]}/><meshStandardMaterial color={panel.bars[0].color} emissive={panel.bars[0].color} emissiveIntensity={.18}/></mesh>}
      {h1>0 && <mesh position={[x,h0+h1/2,0]} onPointerOver={e=>{e.stopPropagation();setHover(p)}} onPointerOut={()=>setHover(null)}><boxGeometry args={[Math.min(step*.56,.48),h1,.42]}/><meshStandardMaterial color={panel.bars[1].color} emissive={panel.bars[1].color} emissiveIntensity={.18}/></mesh>}
      <Html position={[x,-.23,.3]} center><span className="cl-three-tick">{p.day}</span></Html>
    </group>})}
    {line.length>1 && <Line points={line} color={panel.line.color} lineWidth={3}/>} {line.map((v,i)=><mesh key={'p'+i} position={v} onPointerOver={e=>{e.stopPropagation();setHover(points[i])}} onPointerOut={()=>setHover(null)}><sphereGeometry args={[.09,12,12]}/><meshStandardMaterial color={panel.line.color} emissive={panel.line.color} emissiveIntensity={.5}/></mesh>)}
    {hover && <Html position={[0,5,0]} center><span className="cl-three-tooltip">{hover.day} · {panel.bars[0].label} {fmt(hover.bar0)} · {panel.bars[1].label} {fmt(hover.bar1)} · {panel.line.label} {fmt(hover.line)} {panel.unit}</span></Html>}
    <OrbitControls enablePan={false} enableDamping autoRotate={rotate} autoRotateSpeed={.5} target={[0,2,0]} minDistance={8} maxDistance={28} maxPolarAngle={Math.PI/2}/>
  </>;
}
function Ring({values,x,title,donut}:{values:{name:string;value:number;color:string}[];x:number;title:string;donut:boolean}) {
  const [hover,setHover]=useState<{name:string;value:number}|null>(null);
  const total=values.reduce((n,v)=>n+v.value,0);
  const slices=values.filter(v=>v.value>0).map((v,i,positive)=>{const a=Math.PI/2-positive.slice(0,i).reduce((n,item)=>n+item.value,0)/total*Math.PI*2;const end=a-v.value/total*Math.PI*2;const shape=new THREE.Shape(); const outer=1.15,inner=donut?.68:0;
    shape.moveTo(Math.cos(a)*outer,Math.sin(a)*outer);shape.absarc(0,0,outer,a,end,true);
    if(inner){shape.lineTo(Math.cos(end)*inner,Math.sin(end)*inner);shape.absarc(0,0,inner,end,a,false);} else shape.lineTo(0,0);
    shape.closePath();return {...v,shape};});
  return <group position={[x,1.6,0]}>
    <Html position={[0,1.55,0]} center><strong className="cl-three-label">{title}</strong></Html>
    {slices.map(v=><mesh key={v.name} onPointerOver={e=>{e.stopPropagation();setHover(v)}} onPointerOut={()=>setHover(null)}><extrudeGeometry args={[v.shape,{depth:.3,bevelEnabled:true,bevelThickness:.05,bevelSize:.05,bevelSegments:2,curveSegments:48}]}/><meshStandardMaterial color={v.color} metalness={.25} roughness={.35}/></mesh>)}
    {donut && <Html position={[0,0,.4]} center><span className="cl-three-label">{hover ? hover.name+' '+fmt(hover.value)+' ('+(100*hover.value/total).toFixed(1)+'%)' : fmt(total)}</span></Html>}
    {!donut && hover && <Html position={[0,-1.5,.4]} center><span className="cl-three-tooltip">{hover.name} · {fmt(hover.value)} ({(100*hover.value/total).toFixed(1)}%)</span></Html>}
    {!total && <Html position={[0,0,0]} center><span className="cl-three-label">No data</span></Html>}
  </group>;
}
function PieScene({panel,rows,rotate}:{panel:PieConfig;rows:ChartResultRow[];rotate:boolean}) {
 const colors=pieCategoryColors(panel,rows);
 const cats=Array.from(colors,([name,color])=>({name,color}));
 const cols=Math.min(4,panel.metrics.length), pitch=3.1;
 return <><ambientLight intensity={1.3}/><directionalLight position={[4,8,8]} intensity={2}/><gridHelper args={[22,22,'#23577a','#143147']} position={[0,-1,0]}/>
 {panel.metrics.map((metric,i)=>{const values=cats.map(c=>({...c,value:rows.find(r=>r.dimension===c.name && r.series==='m'+i)?.value ?? 0}));return <group key={i} position={[0,-Math.floor(i/cols)*3.5,0]}><Ring values={values} x={(i%cols-(Math.min(cols,panel.metrics.length-Math.floor(i/cols)*cols)-1)/2)*pitch} title={metric.label} donut={panel.type==='donut'}/></group>})}
 <OrbitControls enablePan enableDamping autoRotate={rotate} autoRotateSpeed={.4} target={[0,panel.metrics.length>4 ? -.5 : 1.2,0]} minDistance={6} maxDistance={30}/></>;
}
function PieBars({panel,rows,rotate}:{panel:PieConfig;rows:ChartResultRow[];rotate:boolean}) {
 const [hover,setHover]=useState<{metric:string;category:string;value:number;percent:number}|null>(null);
 const colors=Array.from(pieCategoryColors(panel,rows),([name,color])=>({name,color}));
 const metrics=panel.metrics.map((m,i)=>{
  const values=colors.map(c=>({...c,value:rows.find(r=>r.series==='m'+i&&r.dimension===c.name)?.value ?? 0}));
  return {label:m.label,values,total:values.reduce((sum,v)=>sum+v.value,0)};
 });
 const spacing=3.6, count=metrics.length;
 const maxShare=pieShareAxisMax(metrics.flatMap(m=>m.values.map(v=>m.total ? 100*v.value/m.total : 0)));
 return <><ambientLight intensity={1.1}/><directionalLight position={[4,9,6]} intensity={1.8}/><gridHelper args={[Math.max(20,count*spacing+5),24,'#23577a','#143147']} position={[0,0,0]}/>
 {[0,1,2,3,4].map(i=><group key={i}>
  <Line points={[[(-count*spacing/2)-.3,i,0],[(count*spacing/2)+.3,i,0]]} color="#176384" transparent opacity={.25}/>
  <Html position={[(-count*spacing/2)-.6,i,0]} center style={{pointerEvents:'none'}}><span className="cl-three-tick">{fmt(maxShare*i/4)}%</span></Html>
 </group>)}
 {metrics.map((m,i)=>{const x=(i-(count-1)/2)*spacing;const width=Math.min(.65,2.35/Math.max(1,m.values.length));return <group key={i} position={[x,0,0]}>
  <Html position={[0,5.1,0]} center><strong className="cl-three-label">{m.label}</strong></Html>
  <Html position={[0,-.5,0]} center><span className="cl-three-tick">Total {fmt(m.total)}</span></Html>
  {m.values.map((v,j)=>{const pct=m.total ? 100*v.value/m.total : 0;const h=4*pct/maxShare;return <group key={v.name} position={[(j-(m.values.length-1)/2)*width,0,0]}>
   {h>0 && <mesh position={[0,h/2,0]} onPointerOver={e=>{e.stopPropagation();setHover({metric:m.label,category:v.name,value:v.value,percent:pct})}} onPointerOut={()=>setHover(null)}><boxGeometry args={[width*.78,h,.55]}/><meshStandardMaterial color={v.color} emissive={v.color} emissiveIntensity={.2} metalness={.2} roughness={.35}/></mesh>}
   {h>0 && <Html position={[0,h+.17,0]} center><span className="cl-three-tick" style={{color:v.color}}>{pct.toFixed(1)}%</span></Html>}
  </group>})}
 </group>})}
 {hover && <Html position={[0,6,0]} center><span className="cl-three-tooltip">{hover.metric} · {hover.category} {fmt(hover.value)} ({hover.percent.toFixed(1)}%)</span></Html>}
 <OrbitControls enablePan enableDamping autoRotate={rotate} autoRotateSpeed={.4} target={[0,2,0]} minDistance={8} maxDistance={45}/></>;
}
export function MultiPanel3D({panel,rows,points,title,controls,close,pieStyle='bars'}:{panel:CalendarConfig|PieConfig;rows:ChartResultRow[];points?:Point[];title:string;controls?:React.ReactNode;close:()=>void;pieStyle?:'bars'|'pie'}) {
 const [rotate,setRotate]=useChartRotation(()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 const negative=useMemo(()=>panel.type==='calendar_combo' ? (points??[]).some(p=>p.bar0<0 || p.bar1<0 || p.line<0) : rows.some(r=>(r.value??0)<0),[panel,points,rows]);
 if(negative)return <div role="status" className="cl-three-error">Nilai negatif belum didukung dalam tampilan 3D. Pilih 2D. {controls}<button type="button" data-folder-close="" onClick={close}>Tutup</button></div>;
 const labels=panel.type==='calendar_combo'?[...panel.bars,panel.line].map(m=>({label:m.label,color:m.color})):Array.from(pieCategoryColors(panel,rows),([label,color])=>({label,color}));
 return <div className="cl-three-wrap"><div className="cl-three-header"><strong>{title}</strong><div><button type="button" onClick={()=>setRotate(!rotate)}>Auto Rotate {rotate?'ON':'OFF'}</button>{controls}<button type="button" data-folder-close="" onClick={close} aria-label="Tutup 3D">×</button></div></div>
 <div className="cl-three-body"><Canvas camera={{position:[0,6,panel.type!=='calendar_combo' && (panel.metrics.length>4 || (pieStyle==='bars' && panel.metrics.length>3)) ? 24 : 15],fov:42}} dpr={[1,1.5]}><color attach="background" args={['#071426']}/>{panel.type==='calendar_combo'?<CalendarScene points={points??[]} panel={panel} rotate={rotate}/>:pieStyle==='bars'?<PieBars panel={panel} rows={rows} rotate={rotate}/>:<PieScene panel={panel} rows={rows} rotate={rotate}/>}</Canvas></div>
 <div className="cl-three-legend">{labels.map((l,i)=><span key={i}><i style={{background:l.color}}/>{'label' in l?l.label:''}</span>)}{panel.type!=='calendar_combo' && pieStyle==='bars' && <small>Skala persentase sama untuk semua metrik</small>}<small>Geser untuk memutar · scroll untuk zoom</small></div></div>;
}

import {profileSeries,type ProfileConfig} from './panelConfig';

export function Profile3D({panel,rows,tab,setTab,title,controls}:{panel:ProfileConfig;rows:ChartResultRow[];tab:number;setTab:(n:number)=>void;title:string;controls:React.ReactNode}){
 const [rotate,setRotate]=useChartRotation(()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 const {bands,slices,total}=profileSeries(rows,panel,tab);
 const scale=4/Math.max(1,...bands.map(b=>b.count));
 return <div className="cl-three-wrap" style={{display:'flex',flexDirection:'column'}}>
  <div className="cl-three-header"><strong>{title}</strong><div><button type="button" onClick={()=>setRotate(!rotate)}>Auto Rotate {rotate?'ON':'OFF'}</button>{controls}</div></div>
  <div className="cl-segments" style={{alignSelf:'center'}}>{panel.groups.map((g,i)=><button type="button" key={i} aria-pressed={i===tab} onClick={()=>setTab(i)}>{g.label}</button>)}</div>
  <div className="cl-three-body" style={{flex:1,minHeight:0}}>
    {total?<Canvas camera={{position:[0,4,12],fov:40}} dpr={[1,1.5]}>
      <ambientLight intensity={1.2}/><directionalLight position={[4,9,6]} intensity={2}/>
      <Ring values={slices} x={-2.5} title={panel.groups[tab].label} donut/>
      <Html position={[2,3.9,0]} center><span className="cl-three-tick">{panel.distribution}</span></Html>
      {bands.map((b,i)=><group key={i} position={[.5,3.1-i*.88,0]}>
        <Html position={[-.5,0,0]} center><span className="cl-three-tick">{b.label}</span></Html>
        {b.values.map((n,j)=>n>0?<mesh key={j} position={[(b.values.slice(0,j).reduce((a,v)=>a+v,0)+n/2)*scale,0,0]}>
          <boxGeometry args={[n*scale,.4,.42]}/><meshStandardMaterial color={slices[j].color}/></mesh>:null)}
        <Html position={[b.count*scale+.55,0,0]} center><span className="cl-three-tick">{fmt(b.count)}</span></Html>
      </group>)}
      <OrbitControls enableDamping autoRotate={rotate} autoRotateSpeed={.4} target={[0,2,0]} minDistance={6} maxDistance={30}/>
    </Canvas>:<span>Tidak ada data</span>}
  </div>
  <div className="cl-three-legend">{slices.map((s,i)=><span key={i}><i style={{background:s.color}}/>{s.name} · {fmt(s.value)}</span>)}</div>
 </div>;
}
