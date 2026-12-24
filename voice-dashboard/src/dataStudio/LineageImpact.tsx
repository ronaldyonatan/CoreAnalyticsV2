import { coreConfirm } from '../components/coreDialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, List, Maximize2, Minimize2, ChartColumn, Database, FileChartColumn, GitFork, LayoutDashboard, ListFilter, Network, Presentation, RefreshCw, Target, X } from 'lucide-react';
import { labels, traverse, type Hit, type Kind, type Root } from './lineageGraph';
import { loadLineage, setKpi, type Lineage } from './lineageLoader';
import LineageDiagram from './LineageDiagram';
import LineageDetail from './LineageDetail';
import './lineage-impact.css';
import './lineage-diagram.css';

const icons = {chart:ChartColumn, dashboard:LayoutDashboard, deck:Presentation, kpi:Target,
  pipeline:GitFork, dataset:Database, metric:FileChartColumn};
const kinds:Kind[]=['chart','dashboard','deck','kpi','pipeline','dataset','metric','activity','meeting','briefing','analysis','policy','schedule'];
function counts(hits:Hit[]){
  return kinds.map(kind=>({kind,count:new Set(hits.filter(h=>h.node.kind===kind).map(h=>h.node.identity)).size}));
}

type Props={onChecking?:(busy:boolean)=>void;root:Root;compact?:boolean;queryEdit?:boolean;previewColumns?:string[]};
export default function LineageImpact(props:Props){
  const {root,compact,onChecking}=props;
  const [diagram,setDiagram]=useState(!compact);
  const [full,setFull]=useState(false);
  const panel=useRef<HTMLElement>(null);
  const screenButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const sync=()=>setFull(document.fullscreenElement===panel.current||panel.current?.popover==='manual');
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[]);
  async function toggleScreen(){
    const el=panel.current;
    if(!el)return;
    if(full){
      if(document.fullscreenElement===el)await document.exitFullscreen();
      else {el.hidePopover?.();el.removeAttribute('popover');setFull(false)}
      screenButton.current?.focus({preventScroll:true});
      return;
    }
    if(document.fullscreenEnabled&&!document.fullscreenElement){
      try{await el.requestFullscreen();return}catch{/* Keep the same filters in the in-app view. */}
    }
    if(!el.isConnected)return;
    if(el.showPopover){el.popover='manual';el.showPopover()}
    setFull(true);
    screenButton.current?.focus({preventScroll:true});
  }
  const [revision,refresh]=useState(0);
  const [data,setData]=useState<Lineage>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false);setData(undefined);onChecking?.(true);
    loadLineage(root,controller.signal).then(result=>{if(!controller.signal.aborted)setData(result)})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true)})
      .finally(()=>{if(!controller.signal.aborted)onChecking?.(false)});
    return ()=>controller.abort();
  },[root.id,root.kind,revision,onChecking]);
  const reload=()=>refresh(v=>v+1);
  return <section ref={panel} data-full={full} data-flow={diagram} onKeyDown={e=>{
    if(!full)return;
    if(e.key==='Escape'){
      e.stopPropagation();
      if(document.fullscreenElement!==panel.current){e.preventDefault();void toggleScreen()}
    }
    if(e.key==='Tab'){
      const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input,select,summary,[tabindex="0"]')).filter(el=>el.getClientRects().length);
      if(e.target===(e.shiftKey?buttons.at(0):buttons.at(-1))){e.preventDefault();(e.shiftKey?buttons.at(-1):buttons.at(0))?.focus()}
    }
  }} aria-label="Data Lineage & Impact Analysis" className={'impact'+(compact?' impact-compact':'')}>
    <div className="impact-row"><strong><Network size={18}/> {compact?'Dampak perubahan':'Data Lineage & Impact Analysis'}</strong>
      <div className="lf-actions">
        {!compact&&<div className="lf-mode">
          <button type="button" aria-pressed={diagram} onClick={()=>setDiagram(true)}><Network size={15}/> Diagram</button>
          <button type="button" aria-pressed={!diagram} onClick={()=>setDiagram(false)}><List size={15}/> Daftar</button>
        </div>}
        <button type="button" disabled={!failed&&!data} onClick={reload} title="Perbarui" aria-label="Perbarui"><RefreshCw size={15}/>{compact&&' Perbarui'}</button>
        {!compact&&<button type="button" ref={screenButton} className="lf-full" aria-pressed={full} onClick={toggleScreen}>
          {full?<><Minimize2 size={15}/> Keluar layar penuh</>:<><Maximize2 size={15}/> Layar penuh</>}
        </button>}
      </div></div>
    {failed?<p role="alert">Dampak belum dapat diperiksa. Periksa akses dan coba lagi sebelum melanjutkan.</p>
      :data?<Explorer {...props} diagram={diagram} data={data} reload={reload}/>:<p role="status">Menelusuri sumber dan penggunaan data…</p>}
  </section>
}

function Explorer({data,root,compact,queryEdit,previewColumns,reload,diagram}:Props & {diagram:boolean;data:Lineage;reload:()=>void}){
  const {graph,start,fields,meta}=data;
  const [chosen,choose]=useState<string>();
  const [kind,filter]=useState<Kind>();
  const [search,find]=useState('');
  const [selected,select]=useState('');
  const [open,expand]=useState(!compact);
  const missing=useMemo(()=>previewColumns?meta?.fields.filter(f=>!previewColumns.some(p=>p.toLowerCase()===f.toLowerCase()))??[]:[],[previewColumns,meta]);
  useEffect(()=>{if(missing.length){choose(undefined);filter(undefined);find('');select('');expand(true)}},[missing]);
  const field=chosen??missing[0]??'';
  const upstream=useMemo(()=>traverse(graph,start,'',true),[graph,start]);
  const hits=useMemo(()=>traverse(graph,start,field),[graph,start,field]);
  const total=useMemo(()=>counts(hits),[hits]);
  const main=total.slice(0,4).filter(t=>t.count);
  const extra=main.length?total.slice(4).reduce((sum,t)=>sum+t.count,0):0;
  const summary=(main.length?main:total.filter(t=>t.count)).map(t=>t.count+' '+labels[t.kind]).join(' · ');
  const matches=useMemo(()=>kind||search.trim()?new Set(hits.filter(h=>(!kind||h.node.kind===kind)&&
    [h.node.name,h.node.description,labels[h.node.kind]].join(' ').toLowerCase().includes(search.trim().toLowerCase())).map(h=>h.node.key)):undefined,[kind,search,hits]);
  const visible=matches?hits.filter(h=>matches.has(h.node.key)):hits;
  const active=selected?[...upstream,...hits].find(h=>h.node.key===selected):visible.find(h=>!h.possible&&h.node.kind==='dashboard')??visible.find(h=>!h.possible&&h.node.kind==='chart')??visible[0];
  const target=active?.node??graph.nodes.get(start)!;
  const reverse=active&&upstream.includes(active);
  const path=active?(reverse?[...active.path].reverse():active.path):[start];
  const origin=upstream.filter(h=>h.node.kind==='connection');
  const route=!reverse&&origin.length===1&&origin[0].path.every(key=>key===start||!path.includes(key))?[...origin[0].path.slice(1).reverse(),...path]:path;
  const go=(name:string)=>{choose(name);select('');filter(undefined);find('');expand(true)};
  const source=graph.nodes.get(start)!;
  const next=[...new Set([...upstream,...hits].flatMap(h=>h.via.filter(e=>e.from===target.key).map(e=>e.to)))];
  const searchBox=<input type="search" placeholder="Cari objek…" aria-label="Cari objek" value={search} onChange={e=>{find(e.target.value);select('')}}/>;
  const nodeButton=(key:string)=>key===start&&!diagram?<b>{source.name}</b>:<button type="button" onClick={()=>{
    if(diagram&&matches&&!matches.has(key)){filter(undefined);find('')}
    select(key)
  }}>{graph.nodes.get(key)?.name}</button>;
  function entry(hit:Hit){
    const {node}=hit;
    const Icon=icons[node.kind as keyof typeof icons]??Network;
    return <button type="button" key={node.key} className="impact-node" aria-pressed={target.key===node.key} onClick={()=>select(node.key)}>
      <Icon size={17}/><span><small>{labels[node.kind]}{node.kind==='deck'?' · '+node.description:''}</small>{node.name}</span>
      {hit.possible&&<small className="impact-warn">Periksa</small>}<ArrowRight size={14}/>
    </button>
  }
  return <>
    {queryEdit&&<div className="impact-alert" role="status">{!previewColumns?'Jalankan preview untuk mendeteksi kolom yang hilang atau berganti nama.'
      :!meta?.fields.length?'Skema lama belum tersedia.':missing.length?<><b>Kolom tidak ditemukan di preview</b> {missing.map(f=><button key={f} type="button" aria-pressed={field===f} onClick={()=>go(f)}>{f}</button>)}</>:'Nama kolom lama masih ada di preview. Periksa perubahan rumus atau tipe data secara terpisah.'}</div>}
    {(!compact||queryEdit)&&<div className="impact-row">
      <div className="impact-source"><small>{labels[source.kind]} · {source.description}</small><b>{source.name}</b></div>
      <div className="lf-actions">
      {root.kind==='dataset'&&(!compact||queryEdit)&&<label><ListFilter size={15}/> Kolom
        <select value={field} onChange={e=>go(e.target.value)} aria-label="Kolom dampak"><option value="">Semua kolom</option>{fields.map(f=><option key={f}>{f}</option>)}</select>
      </label>}
      {diagram&&<><select aria-label="Jenis objek" value={kind??''} onChange={e=>{filter(e.target.value as Kind||undefined);select('')}}>
        <option value="">Semua jenis</option>{total.filter(t=>t.count).map(t=><option key={t.kind} value={t.kind}>{labels[t.kind]} ({t.count})</option>)}
      </select>{searchBox}</>}
      </div>
    </div>}
    <div className="impact-alert" role="status"><AlertTriangle size={16}/><span>{summary?<><b>{field?'Perubahan '+field:'Perubahan ini'} berpotensi memengaruhi</b> {summary}{extra>0?' · +'+extra+' lainnya':''}</>:'Belum ada pemakai yang teridentifikasi dalam cakupan ini.'}</span>
      {compact&&<button type="button" aria-expanded={open} onClick={()=>expand(!open)}>{open?'Ringkas':'Lihat dampak'}</button>}</div>
    <small>Hanya objek yang dapat Anda akses. {data.errors.length>0&&<span className="impact-warn">Cakupan terbatas · {data.errors.join(', ')}. </span>}
      {root.kind==='dataset'&&!meta?.fields.length&&'Kolom berasal dari referensi yang ditemukan. '}
      {hits.some(h=>h.possible)&&(diagram?'Garis putus-putus dan tanda ? menunjukkan penggunaan kolom yang perlu diperiksa.':'“Periksa” berarti hubungan objek tercatat, tetapi penggunaan kolom belum pasti.')}</small>
    {open&&<>
      {!diagram&&<div className="impact-filters">
        <button type="button" aria-pressed={!kind} onClick={()=>{filter(undefined);select('')}}>Semua</button>
        {total.filter(t=>t.count).map(t=><button type="button" key={t.kind} aria-pressed={kind===t.kind} onClick={()=>{filter(t.kind);select('')}}>{labels[t.kind]} <b>{t.count}</b></button>)}
        {searchBox}
      </div>}
      <div className={diagram?'lf-main':'impact-grid'}>
        {diagram?<LineageDiagram root={source} upstream={upstream} hits={hits} matches={matches} selected={selected} onSelect={select}/>:<div className="impact-list">
          {!kind&&!search&&upstream.length>0&&<><small>SUMBER DATA</small>{upstream.map(entry)}</>}
          <small>PEMAKAI DATA</small>{visible.map(entry)}
          {!visible.length&&<p>Tidak ada objek yang cocok.</p>}
        </div>}
        {(!diagram||selected)&&<LineageDetail nodeKey={target.key} onClose={diagram?()=>select(''):undefined}
          label={labels[target.kind]+' · '+(reverse?'Sumber':active?.possible?'Perlu diperiksa':'Detail')}>
          <h3>{target.name}</h3><p>{target.description}</p>
          <small>JALUR DATA</small>
          <div className="impact-path">{route.map((key,i)=><span key={key}>{i>0&&<ArrowRight size={14}/>}{nodeButton(key)}</span>)}</div>
          {active?.possible&&<p>Periksa transformasi, versi output atau pemetaan kolom sebelum melakukan perubahan.</p>}
          {active?.via.map((e,i)=><div key={i} className="impact-edge">{nodeButton(reverse?e.to:e.from)} <span>{e.reason}</span>
            {!!e.fields?.length&&<small>{e.fields.map(f=>field&&f.toLowerCase()===field.toLowerCase()?'['+f+']':f).join(' · ')}</small>}</div>)}
          {target.key===start&&upstream.length>0&&<><small>SUMBER DATA</small>
            <div className="impact-path">{upstream.filter(h=>h.depth===1).map(h=><span key={h.node.key}>{nodeButton(h.node.key)}</span>)}</div></>}
          {!!next.length&&<><small>DITERUSKAN KE</small>
            <div className="impact-path">{next.map(k=><span key={k}>{nodeButton(k)}</span>)}</div></>}
        </LineageDetail>}
      </div>
      {!compact&&meta?.manage&&data.item&&<KpiEditor data={data} field={field} reload={reload}/>}
    </>}
  </>
}

function KpiEditor({data,field,reload}:{data:Lineage;field:string;reload:()=>void}){
  const meta=data.meta!;
  const [id,setId]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  async function update(action:'link'|'unlink',column:string,kpi:string){
    if(busy||action==='unlink'&&!await coreConfirm('Lepaskan tautan ini? KPI tetap tersimpan.'))return;
    setBusy(true);setError(false);
    try{await setKpi(data.item!,action,column,kpi);reload()}
    catch{setBusy(false);setError(true)}
  }
  return <details><summary>Tautkan KPI · Annual RKAT ({meta.links.length})</summary>
    <p>Pemetaan ini mendokumentasikan penggunaan data. Rumus KPI dan hak akses tidak berubah.</p>
    {meta.choices.length?<div className="impact-row"><b>{field||'Seluruh dataset'}</b>
      <select aria-label="Pilih KPI" value={id} onChange={e=>setId(e.target.value)}><option value="">Pilih KPI</option>{meta.choices.map(k=><option key={k.id} value={k.id}>{k.name} · {k.year}</option>)}</select>
      <button type="button" disabled={busy||!id||!!field&&!meta.fields.includes(field)||meta.links.some(l=>l.field===field&&l.id===id)} onClick={()=>update('link',field,id)}>Tautkan</button></div>:<p>Belum ada Corporate KPI yang tersedia.</p>}
    {meta.links.map(k=><div className="impact-row" key={k.id+'/'+k.field}>{k.field||'Seluruh dataset'} → {k.name} · {k.year}
      <button type="button" disabled={busy} onClick={()=>update('unlink',k.field,k.id)}>Lepaskan</button></div>)}
    {error&&<p role="alert">Tautan gagal diperbarui. Periksa akses, kolom dan KPI.</p>}
  </details>
}

export function ImpactDialog({root,onClose,onDelete,onSave}:{root:Root;onClose:()=>void;onDelete?:()=>void;onSave?:()=>void}){
  const [checking,setChecking]=useState(true);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const current=dialog.current;
    current?.showModal();
    return ()=>current?.close();
  },[]);
  return <dialog className="impact-dialog" ref={dialog} aria-label={'Lineage · '+root.name}
    onCancel={e=>{e.preventDefault();onClose()}} onKeyDown={e=>e.stopPropagation()}>
    <header className="impact-folder-tab">
      <Network size={16} aria-hidden="true"/>
      <strong title={root.name}>{onDelete?'Hapus grafik dari Chart Library?':onSave?'Periksa dampak perubahan pipeline':root.name}</strong>
      <button type="button" aria-label={onDelete||onSave?'Batal':'Tutup'} title={onDelete||onSave?'Batal':'Tutup'} onClick={onClose}><X size={16}/></button>
    </header>
    <div className="impact-folder-body">
    {onSave&&<p className="impact-dialog-bar">Jalur berdasarkan versi tersimpan. Periksa pemakai output sebelum menjalankan versi baru.</p>}
    <LineageImpact root={root} onChecking={setChecking}/>
    {(onDelete||onSave)&&<div className="impact-dialog-bar"><strong>{root.name}</strong>
      <button type="button" className="u-dataset-action" disabled={checking} onClick={onDelete||onSave}>{onDelete?'Hapus grafik':'Simpan perubahan'}</button></div>}
    </div>
  </dialog>
}
