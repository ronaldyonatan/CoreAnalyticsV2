import {defaults,score,invalid,parts,type Layout,type Section} from './executiveModel'
import {Activity,ArrowUpRight,Clock3,MonitorSmartphone,Target,Eye,Orbit,ChevronDown} from 'lucide-react';
import {useState,useEffect,useRef} from 'react';
import type {ChartConfig,ChartResult,ChartResultRow} from './visualization/chartTypes';
import {requestAnalysis,type Meta,type Sheet} from './datasetAnalysis';
import {nativeConnectionsBase} from './datasetCatalog';
import './executive-kpi.css';

const stars=Array.from({length:145},(_,i)=><circle key={i} cx={(i*719+13)%1201} cy={(i*i*23+37*i+15)%357} r={i%17===0?1.5:0.75} opacity={0.18+(i%8)*0.075}/>);
function legacyIconFor(label:string){
  if(/journey|time/i.test(label))return Clock3;
  if(/digital/i.test(label))return MonitorSmartphone;
  if(/conversion/i.test(label))return Target;
  if(/cataract/i.test(label))return Eye;
  return Activity;
}
const legacyFields=['HealthcareName','KPI','YTDAcv','Baseline','FairSt','GoodSt','OutstandingSt','ExceptionalSt','Category','KPIAch','KPIScore'];
const legacyPercent=(n:number)=>n.toLocaleString('id-ID',{style:'percent',maximumFractionDigits:2});
const key=(a:string,b:string)=>JSON.stringify([a,b]);
export const supportsExecutive=(c:ChartConfig)=>c.chart_type==='table'&&c.dataset_kind==='PARQUET'&&c.dimension==='HealthcareName'&&c.series==='KPI'&&c.measure==='KPIScore';

function useDetails(config:ChartConfig,result:ChartResult,enabled:boolean){
  const [detail,setDetail]=useState<Map<string,Sheet['rows'][number]>>();
  useEffect(()=>{
    setDetail(undefined);
    if(!enabled||!result.rows.length||result.truncated||result.is_sample)return;
    const rules=config.properties?.intelligence
    if(rules&&(rules.mode!=='score'||!rules.detail[0]||config.dataset_kind!=='PARQUET'))return
    const mapped=rules?[config.dimension,config.series,...rules.detail,config.measure]:legacyFields
    const fields=[...new Set(mapped.filter(Boolean))]
    const controller=new AbortController(),signal=controller.signal;
    const url=nativeConnectionsBase+'/analyze/etl/'+encodeURIComponent(config.dataset_id);
    async function load(){
      const meta=await requestAnalysis<Meta>(url,signal);
      if(meta.total>250||!fields.every(n=>meta.fields.some(f=>f.name===n)))return;
      const map=new Map<string,Sheet['rows'][number]>();
      for(let page=1;page<=5;page++){
        const sheet=await requestAnalysis<Sheet>(url,signal,{version:meta.version,spec:{mode:'sheet',fields,page,sort:null,filters:[],scope:[]}});
        for(const row of sheet.rows){
          const id=key(String(row[0]),String(row[1]));
          if(map.has(id))return;
          map.set(id,mapped.map(f=>f?row[fields.indexOf(f)]:null));
        }
        if(page>=sheet.pages)break;
      }
      if(!signal.aborted&&map.size===meta.total)setDetail(map);
    }
    void load().catch(()=>{}); // Aggregate access need not include Analyze permission.
    return ()=>controller.abort();
  },[config,result,enabled]);
  return detail;
}

export type MatrixLink={metric:string;status:number;choose:(metric:string,status:number)=>void}
export default function ExecutiveKpi({config,result,details,layout,onMetric,link}:{link?:MatrixLink;onMetric?:(value:string)=>void;layout?:Layout;config:ChartConfig;result:ChartResult;details:boolean}){
  const [site,setSite]=useState(''),[localMetric,setMetric]=useState(''),[localStatus,setStatus]=useState(0),[focus,setFocus]=useState('');
  const panel=useRef<HTMLDivElement|null>(null);
  const rules=config.properties?.intelligence
  const base=defaults(),r=rules??base, v=layout??r.layout, names=r.labels, colors=r.palette.map((c,i)=>c===base.palette[i]?'var(--ek'+i+')':c)
  const matrix=v.sections.length===1&&v.sections[0].kind==='matrix'
  const metric=link?.metric??localMetric,status=link?.status??localStatus
  useEffect(()=>{
    if(matrix&&link&&(metric||status)&&panel.current){
      const el=panel.current.querySelector('details')
      if(el)el.open=true
      panel.current.scrollIntoView({block:'nearest',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
    }
  },[matrix,metric,status])
  const threshold=names[r.minimum-1], unit=r.unit
  const percent=rules?(x:number)=>x.toLocaleString('id-ID',{style:'percent',maximumFractionDigits:r.digits}):legacyPercent
  const detail=useDetails(config,result,details&&v.sections.some(x=>['matrix','cards','single'].includes(x.kind)))
  const actual=(x:number)=>!rules?legacyPercent(x):x.toLocaleString('id-ID',{style:r.format==='percent'?'percent':'decimal',maximumFractionDigits:r.digits})
  const values=new Map(result.rows.map(x=>[key(x.dimension,String(x.series)),x.value]))
  const raw=(a:string,b:string)=>actual(Number(values.get(key(a,b))))
  const root=useRef<HTMLElement>(null)
  useEffect(()=>{if(focus)panel.current?.querySelector('.ek-focus')?.scrollIntoView({block:'nearest'})},[focus]);
  if(invalid(r))return <p>{invalid(r)}</p>
  const rows=result.rows.map(x=>({...x,value:score(x.value,r)})),sites=[...new Set(rows.map(r=>r.dimension))],metrics=[...new Set(rows.map(r=>String(r.series)))];
  if(result.truncated||result.is_sample||rows.some(r=>!r.series||!Number.isInteger(r.value)||!names[Number(r.value)-1]))return <p>Hasil tidak lengkap atau skor di luar 1–5. Periksa sumber KPI.</p>;
  if(!rows.length)return <p>Tidak ada penilaian untuk pilihan ini.</p>;
  const active=v.filter&&sites.includes(site)?site:'',selected=metrics.includes(metric)?metric:'';
  const current=rows.filter(r=>!active||r.dimension===active);
  const rMinimum=r.minimum;
  const good=(a:ChartResultRow[])=>a.filter(r=>Number(r.value)>=rMinimum).length;
  const n=current.length,g=good(current),ratio=g/n;
  const groups=metrics.map(m=>({m,list:current.filter(r=>r.series===m)}));
  const weak=groups.filter(x=>x.list.length).sort((a,b)=>good(a.list)/a.list.length-good(b.list)/b.list.length||b.list.length-a.list.length)[0];
  const subset=current.filter(r=>!selected||r.series===selected);
  const visible=subset.filter(r=>!status||r.value===status);
  const point=visible.find(r=>key(r.dimension,String(r.series))===focus);
  function lookup(r:ChartResultRow){
    const d=detail?.get(key(r.dimension,String(r.series)));
    return d&&Number(d[10])===r.value?d:undefined;
  }
  const d=point&&lookup(point);
  const counts=names.map((_,i)=>current.filter(r=>r.value===i+1).length);
  const high=Math.max(1,...groups.flatMap(x=>names.map((_,i)=>x.list.filter(r=>r.value===i+1).length)));
  const priority=groups.filter(x=>x.list.length&&good(x.list)===0);
  const problem=priority.length===1&& !active?priority[0]:undefined;
  const arc=ratio*2*Math.PI;
  const show=(m:string,filter=0)=>{
    const next=selected===m?'':m;
    setFocus('')
    if(link){link.choose(next,filter);return}
    setMetric(next);setStatus(filter);
    root.current?.querySelectorAll<HTMLDetailsElement>('details[data-matrix]').forEach(el=>{el.open=true});panel.current?.scrollIntoView({block:'nearest'})
  };
  const tokens:Record<string,string>={BelowTarget:String(n-g),TotalAssessment:String(n),MinimumStatus:threshold,LowestKPI:weak.m,LowestAchievement:percent(good(weak.list)/weak.list.length),Achievement:percent(ratio)}
  const narrative=r.story.replace(/\{(\w+)\}/g,(all,t)=>Object.prototype.hasOwnProperty.call(tokens,t)?tokens[t]:all)
  function component(s:Section){
    switch(s.kind){
    case 'story':return (
      <div className="ek-story" aria-live="polite">
        <span className="ek-kicker">{g===n?'Target terpenuhi':'Prioritas direksi'}</span>
        <h2>{g===n?'Semua KPI terukur mencapai '+threshold+'+':<><em>{n-g} dari {n}</em><br/>penilaian di bawah {threshold}</>}</h2>
        <p>{narrative||(rules?(g===n?'Seluruh indikator yang dilaporkan memenuhi ambang '+threshold+'.':weak.m+' · '+good(weak.list)+' dari '+weak.list.length+' '+unit+' mencapai '+threshold+' atau lebih.'):g===n?'Seluruh indikator yang dilaporkan memenuhi ambang Good.':active?'Perlu perhatian: '+current.filter(r=>Number(r.value)<3).map(r=>r.series).join(', ')+'.':problem?'Belum ada dari '+problem.list.length+' fasilitas pelapor yang mencapai Good untuk '+problem.m+'.':'Untuk '+weak.m+', '+good(weak.list)+' dari '+weak.list.length+' fasilitas mencapai Good atau lebih.')}</p>
      </div>
    )
    case 'orb':return (
      <div className="ek-orb">
        <svg viewBox="0 0 300 300" aria-hidden="true">
          <g fill="none" stroke="currentColor">
            <circle cx="150" cy="150" r="143" opacity=".45" strokeDasharray="1 6" strokeWidth="4"/>
            <circle cx="150" cy="150" r="136" opacity=".32"/>
            <circle cx="150" cy="150" r="111" opacity=".45" strokeDasharray="28 3"/>
            <circle cx="150" cy="150" r="124" opacity=".17" strokeWidth="8"/>
            <circle className="ek-arc" cx="150" cy="150" r="124" transform="rotate(-90 150 150)" strokeWidth="8" pathLength="100" strokeDasharray={ratio*100+' 100'}/>
            <g className="ek-spin"><circle cx="150" cy="150" r="149" opacity=".7" strokeDasharray="115 353"/><circle cx="299" cy="150" r="2" fill="currentColor"/></g>
          </g>
          <circle className="ek-flare" cx={150+124*Math.sin(arc)} cy={150-124*Math.cos(arc)} r="5" fill="currentColor"/>
        </svg>
        <span>{threshold.toUpperCase()} ATAU LEBIH</span><strong>{ratio.toLocaleString('id-ID',{style:'percent',maximumFractionDigits:r.digits})}</strong>{g} dari {n} penilaian
      </div>
    )
    case 'dist':return (
      <div className="ek-dist">
        {!s.title&&<span className="ek-kicker">Distribusi penilaian</span>}
        {names.map((l,i)=>{
          const index=names.length-i-1;
          return <button type="button" key={l} aria-pressed={status===index+1&&!selected} onClick={()=>{show('',status===index+1?0:index+1)}}>
            <span>{names[index]}</span><span className="ek-track"><i style={{width:counts[index]/n*100+'%',background:colors[index]}}/></span><b style={{color:colors[index]}}>{counts[index]}</b>
          </button>
        })}
      </div>
    )
    case 'single':
    case 'cards':return (<>
    <div className="ek-groups" style={v.columns&&s.kind==="cards"?{gridTemplateColumns:"repeat("+v.columns+",minmax(0,1fr))"}:undefined}>{groups.filter(x=>s.kind==="cards"||x.m===(s.metric||metrics[0])).map(({m,list})=>{
      const total=list.length, reached=good(list), Icon=rules?Activity:legacyIconFor(m);
      const single=active&&total===1?lookup(list[0]):undefined;
      return <button type="button" key={m} disabled={!total} aria-pressed={selected===m} onClick={()=>{show(m);if(!link&&!v.sections.some(x=>x.kind==="matrix"))onMetric?.(m)}}>
        <span className="ek-label">{v.icons&&<Icon size={21}/>}{m}<ArrowUpRight size={16}/></span>
        <span className="ek-reading">
          <strong>{active&&total&&r.mode!=='score'?raw(active,m):single&&single[2]!=null?actual(Number(single[2])):total?percent(reached/total):'—'}</strong>
          <span>{active&&total&&r.mode!=='score'?names[Number(list[0].value)-1]:single?(rules?r.detail[0]:'YTD'):total?threshold+'+':''}</span>
        </span>
        <span className="ek-caption">{single?names[Number(single[10])-1]+(single[rMinimum+2]!=null&&rMinimum>1?' · '+threshold+' '+(single[8]==='LOWER'?'≤ ':'≥ ')+actual(Number(single[rMinimum+2])):''):total?reached+' dari '+total+' '+unit:'Tidak dilaporkan'}</span>
        {v.bars&&<span className="ek-columns" aria-label={'Jumlah '+unit+' per status'}>
          {names.map((name,i)=>{
            const count=list.filter(r=>r.value===i+1).length;
            return <span className="ek-col" key={name} style={{color:colors[i]}} aria-label={name+' '+count}>
              <b>{count}</b><i style={{height:count?Math.max(4,76*count/high):1,opacity:status&&status!==i+1?0.2:count?1:0.3}}/>
              <span>{name.length>5?name.slice(0,3)+'.':name}</span>
            </span>
          })}
        </span>}
      </button>
    })}</div>
    {s.kind==='single'&&s.metric&&!metrics.includes(s.metric)&&<p>{s.metric} · Tidak dilaporkan</p>}</>)
    case 'matrix':return (<>
    <div className="ek-status">{['Semua',...names].map((l,i)=><button type="button" key={l} aria-pressed={status===i} onClick={()=>{if(link)link.choose(selected,i);else setStatus(i);setFocus('')}} style={{color:colors[i-1]??'#fff'}}>{l} · {i?subset.filter(r=>r.value===i).length:subset.length}</button>)}</div>
    {point&&<div className="ek-focus"><button type="button" onClick={()=>setFocus('')}>Tutup ×</button><b>{point.dimension} · {point.series} · {names[Number(point.value)-1]}</b>
    {d?<p>{[rules?r.detail[0]:'YTD','Baseline',...names.slice(1)].map((l,i)=>d[i+2]==null?'':l+(i<2?' ':d[8]==='LOWER'?' ≤ ':' ≥ ')+actual(Number(d[i+2]))).filter(Boolean).join('　·　')}</p>:<p>Skor {point.value}/5 {r.mode!=='score'&&' · '+raw(point.dimension,String(point.series))}</p>}</div>}
    <div className="ek-table"><table><thead><tr><th>{unit}</th>{metrics.filter(m=>!selected||selected===m).map(m=><th key={m}>{m}</th>)}</tr></thead>
    <tbody>{[...new Set(visible.map(r=>r.dimension))].map(s=><tr key={s}><td>{s}</td>{metrics.filter(m=>!selected||selected===m).map(m=>{
      const r=current.find(item=>item.dimension===s&&item.series===m),data=r&&lookup(r);
      return <td key={m}>{!r?'—':visible.includes(r)&&<button type="button" style={{color:colors[Number(r.value)-1]}} aria-expanded={point===r} onClick={()=>setFocus(point===r?'':key(s,m))}>{rules&&rules.mode!=='score'?raw(s,m)+' · ':data&&data[2]!=null?actual(Number(data[2]))+' · ':''}{names[Number(r.value)-1]}</button>}</td>
    })}</tr>)}</tbody></table>{!visible.length&&<p>Tidak ada penilaian untuk status ini.</p>}</div>
    </>)
    }
  }
  const bands:Section[][]=[]
  for(const s of v.sections){
    const last=bands[bands.length-1]
    if(!last||last.reduce((a,x)=>a+x.width,0)+s.width>12)bands.push([s])
    else last.push(s)
  }
  return <section ref={root} className="ekpi" data-component={v.sections.length===1?v.sections[0].kind:undefined} data-transparent={v.transparent||undefined} style={v.transparent?{background:'transparent'}:undefined} onPointerDown={e=>e.stopPropagation()}>
    {(v.heading||v.filter)&&<div className="ek-top"><span>{v.heading&&<Orbit size={20}/>}{v.heading}{!rules&&!layout?' · YTD':''}</span>
    {v.filter&&<select aria-label={unit+' KPI'} value={active} onChange={e=>{setSite(e.target.value);setStatus(0);setMetric('');setFocus('')}}><option value="">Semua {unit} ({sites.length})</option>{sites.map(s=><option key={s}>{s}</option>)}</select>}</div>}
    {(!link||matrix)&&(selected||status>0)&&<button type="button" className="ek-reset" onClick={()=>{link?.choose('',0);setMetric('');setStatus(0);setFocus('')}}>{selected||names[status-1]} · Hapus filter ×</button>}
    {bands.map((band,i)=>{
      const sky=v.sky&&i===0
      return <div key={i} className={'ek-band'+(sky?' ek-hero':'')}>
        {sky&&<svg className="ek-sky" viewBox="0 0 1200 360" preserveAspectRatio="none" aria-hidden="true">{stars}</svg>}
        {band.map((s,j)=>{
          const matrix=s.kind==='matrix'
          const title=s.title||parts[s.kind]
          const note=matrix?visible.length+' penilaian':s.kind==='cards'?'Jumlah '+unit+' per status':''
          return <div key={j+s.kind} style={{gridColumn:'span '+s.width}} ref={el=>{if(matrix&&el)panel.current=el}}>
            {s.fold?<details className="ek-details" data-matrix={matrix?true:undefined} onToggle={event=>{if(matrix&&!event.currentTarget.open){link?.choose('',0);setMetric('');setStatus(0);setFocus('')}}}>
              <summary><ChevronDown size={18}/>{title} <span>{note}</span></summary>{component(s)}
            </details>:<>{s.title&&<div className="ek-strip"><span className="ek-kicker">{title}</span><span>{note}</span></div>}{component(s)}</>}
          </div>
        })}
      </div>
    })}
    {v.sections.some(s=>s.kind==='matrix')&&<small>{threshold}+ = skor {r.minimum}–5. Bobot sama per penilaian. — Tidak dilaporkan.</small>}
  </section>
}
