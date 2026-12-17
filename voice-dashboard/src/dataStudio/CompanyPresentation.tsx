import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Columns2, LayoutGrid, Lock, LockOpen, RefreshCw, RotateCcw, Undo2 } from 'lucide-react';
import { DashboardRestoreButton } from '../design-system';
import { VoiceControlContext } from '../components/VoiceCommandToggle';
import FilterHealthcare from '../components/PanelFilterHealthcare';
import type { PresentationPage } from './dashboardPersistence';
import { plotList, targets, type PresentationCard } from './presentationCommands';
import { CompanySourceContext, useCompanyReports } from './companySource';
import { CompanyReport, type RevenueMode } from './CompanyReport';
import { companyCommand } from './companyCommands';
import type { Report } from './companyPanels';
import './company-designer.css';

type Card=PresentationCard & {report?:Report;w:number;h:number;background:string;backgroundMode?:string};
type State={ids:string[];left:string;right?:string;mode:RevenueMode};
type Props={cards:Card[];page:PresentationPage;initialSite:string;revision:number;name:string};
type Focus={id:string;right:boolean};

function Preview({close,children}:{close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className="company-theme-root company-preview-fullscreen dd-cp-preview" aria-label="Company Performance"
    onCancel={e=>{e.preventDefault();close();}} onKeyDown={e=>e.stopPropagation()}>
    <DashboardRestoreButton size="lg" onClick={close} label="Restore display" className="absolute right-3 top-3 z-[10050]"/>
    <div className="company-preview-fullscreen-body min-h-0 flex-1 overflow-hidden">{children}</div>
  </dialog>;
}

export function CompanyPresentation({cards,page,initialSite,revision,name}:Props){
  const source=useContext(CompanySourceContext);
  const voice=useContext(VoiceControlContext);
  const root=useRef<HTMLDivElement>(null);
  const last=useRef({text:'',time:0});
  const [state,setState]=useState<State>({ids:[],left:initialSite,mode:'BAR'});
  const [previous,setPrevious]=useState<State>();
  const [focus,setFocus]=useState<Focus>();
  const [target,setTarget]=useState<{slug:string}>();
  const [locked,setLocked]=useState(true);
  const [picker,setPicker]=useState<string[]>();
  const [note,setNote]=useState('');
  const [mobile,setMobile]=useState(false);
  const [retry,setRetry]=useState(0);
  const sites=source?.sites??[];
  const filter=cards.find(c=>c.report==='healthcare');
  const canCompare=!!filter && page.compare_id===filter.id;
  const plots=plotList(page,cards).map(plot=>{
    const card=cards.find(c=>c.id===plot.id)!;
    return {...plot,card,report:card.report!,linked:!!filter && targets(filter,plot.id)};
  });
  const enabled=plots.filter(p=>p.enabled);
  const compare=state.right!==undefined;
  const rows=page.direction==='rows';
  const overview=!state.ids.length;
  const displayed=plots.filter(p=>(overview || state.ids.includes(p.id)) && (!compare || p.linked && p.enabled));
  const linked=plots.filter(p=>p.linked).map(p=>p.report);
  const rest=plots.filter(p=>!p.linked).map(p=>p.report);
  const left=useCompanyReports(linked,state.left,revision+retry);
  const right=useCompanyReports(linked,state.right??null,revision+retry);
  const all=useCompanyReports(rest,compare?null:'',revision+retry);
  const full=focus??(!compare && state.ids.length===1?{id:state.ids[0],right:false}:undefined);
  const fullPlot=displayed.find(p=>p.id===full?.id);
  const title=(id:string)=>sites.find(s=>s.healthcareID===id)?.healthcareName || id || 'ALL HEALTHCARE NODES';
  const commit=(next:State,slug?:string)=>{
    if(next.right!==undefined){
      if(!canCompare){setNote('Pilih Healthcare sebagai filter pembanding di Voice & Presentation.');return;}
      if(next.right===next.left){setNote('Pilih dua fasilitas yang berbeda.');return;}
      if(!enabled.some(p=>p.linked) || next.ids.some(id=>!enabled.some(p=>p.id===id && p.linked))){
        setNote('Pilih grafik yang terhubung ke Healthcare.');return;
      }
    }
    if(JSON.stringify(state)!==JSON.stringify(next)){setPrevious(state);setState(next);}
    setTarget(slug?{slug}:undefined);setNote('');setPicker(undefined);setFocus(undefined);
  };
  const reset=()=>commit({...state,ids:[]});
  const close=()=>focus?setFocus(undefined):reset();
  const toggleCompare=()=>{
    const next=sites.find(s=>s.healthcareID!==state.left);
    if(!compare && !next){setNote('Daftar fasilitas belum tersedia. Muat ulang Healthcare.');return;}
    commit({...state,right:compare?undefined:next!.healthcareID});
  };
  const handle=(command:NonNullable<ReturnType<typeof companyCommand>>)=>{
    const {action,sites:codes=[],ids,mode,target:slug,error}=command;
    if(error){setNote(error);return;}
    if(action==='previous'){if(previous)commit(previous);else reset();return;}
    if(action==='reset'){reset();return;}
    if(action==='start'){if(!compare)toggleCompare();return;}
    if(action==='exit'){commit({...state,right:undefined});return;}
    if(action==='help'){setPicker(state.ids);setFocus(undefined);return;}
    if(action==='all'){commit({...state,left:'',right:undefined});return;}
    if(ids && !page.layout){setNote('Layout dinamis belum aktif.');return;}
    const next={...state,ids:ids??state.ids,mode:mode??state.mode};
    if(action==='compare'){
      if(codes.length===2){next.left=codes[0];next.right=codes[1];}
      else if(codes.length===1 && !ids){next.right=codes[0];}
      else {setNote('Sebutkan dua nama fasilitas yang berbeda atau gunakan tombol Bandingkan.');return;}
    }
    if(action==='left' || action==='right'){
      if(!filter || codes.length!==1){setNote('Nama fasilitas belum dikenali. Pilih melalui Healthcare.');return;}
      if(action==='right' && !compare){setNote('Aktifkan mode perbandingan lebih dahulu.');return;}
      next[action]=codes[0];
    }
    commit(next,slug);
  };
  useEffect(()=>{
    if(!page.voice || !voice?.isEnabled || !source)return;
    const listen=(event:Event)=>{
      const node=root.current;
      if(!node || document.hidden || !node.getClientRects().length || node.closest('[hidden],[inert]') ||
        document.querySelector('dialog[open]:not(.dd-cp-preview),.dd-settings-backdrop,.dd-filter-dialog-backdrop') ||
        (document.fullscreenElement && !document.fullscreenElement.contains(node)))return;
      const text=String((event as CustomEvent).detail??'');
      const command=companyCommand(text,enabled,sites);
      if(!command)return;
      event.stopImmediatePropagation();
      if(text===last.current.text && Date.now()-last.current.time<1100)return;
      last.current={text,time:Date.now()};
      handle(command);
    };
    window.addEventListener('coa-voice-command',listen,true);
    return ()=>window.removeEventListener('coa-voice-command',listen,true);
  });

  // Wait for both reports before jumping to an account, even with a slow connection.
  useEffect(()=>{
    if(!target || !left || (compare && !right))return;
    {
      const scope=root.current?.querySelector('.dd-cp-preview')??root.current;
      scope?.querySelectorAll<HTMLElement>('.company-pnl-scroll').forEach(container=>{
        const selector='[data-pnl-slug'+(target.slug==='revenue'?'*':'')+'="'+target.slug+'"]';
        const row=container.querySelector<HTMLElement>('tr[data-pnl-total="true"]'+selector)??container.querySelector<HTMLElement>(selector);
        if(row)container.scrollTo({top:row.getBoundingClientRect().top-container.getBoundingClientRect().top+container.scrollTop-(container.querySelector('thead')?.offsetHeight??38),behavior:'instant'});
      });
    }
  },[target,left,right,compare]);

  // A report can have its own table and legend in addition to the outer scroll.
  // Match within the same report so a missing table cannot move another panel.
  const aligning=useRef(new WeakSet<HTMLElement>());
  const scrollers='.company-main-scroll,.company-pnl-scroll,.overflow-auto,.overflow-y-auto,.overflow-x-auto';
  const sync=(el:HTMLElement)=>{
    if(!locked || !compare || !el.matches(scrollers) || aligning.current.has(el))return;
    const side=el.closest<HTMLElement>('[data-cp-side]');
    if(!side)return;
    const other=root.current?.querySelector<HTMLElement>(side.dataset.cpSide==='left'?'[data-cp-side="right"]':'[data-cp-side="left"]');
    const report=el.closest<HTMLElement>('[data-cp-report]');
    const scope=report?other?.querySelector<HTMLElement>('[data-cp-report="'+report.dataset.cpReport+'"]'):other;
    const selector=el.matches('.company-main-scroll')?'.company-main-scroll':el.matches('.company-pnl-scroll')?'.company-pnl-scroll':scrollers;
    const index=Array.from((report??side).querySelectorAll(selector)).indexOf(el);
    const peer=scope?.querySelectorAll<HTMLElement>(selector)[index];
    if(!peer || (peer.scrollTop===el.scrollTop && peer.scrollLeft===el.scrollLeft))return;
    aligning.current.add(peer);
    peer.scrollTop=el.scrollTop;peer.scrollLeft=el.scrollLeft;
    requestAnimationFrame(()=>aligning.current.delete(peer));
  };
  if(!source)return <p role="alert">Akses Company Performance diperlukan untuk membuka laporan ini.</p>;
  const report=(item:typeof plots[number],isRight:boolean,max=false)=><CompanyReport report={item.report}
    batch={!item.linked?all:isRight?right:left} peer={isRight?left:right} right={isRight} compare={compare}
    mode={state.mode} changeMode={mode=>setState(s=>({...s,mode}))} full={max}
    expand={max?close:()=>setFocus({id:item.id,right:isRight})}/>;
  const side=(isRight:boolean)=>{
    const id=isRight?state.right!:state.left;
    const reports=displayed.filter(p=>p.report!=='pnl');
    const details=plots.find(p=>p.report==='pnl');
    const pnl=displayed.find(p=>p.report==='pnl')??(reports.length===4 && details?.enabled && (!compare || details.linked)?details:undefined);
    const count=reports.length;
    const onlyPnl=!count && !!pnl;
    const starts=[...new Set(reports.map(p=>p.card.y))].sort((a,b)=>a-b);
    const columns=count<4?count:2;
    return <div data-cp-side={isRight?'right':'left'} className={'company-view-shell flex-1 h-full min-w-0 flex flex-col rounded-lg overflow-hidden'+(isRight?' company-view-shell--compare':'')}>
      <div className="company-node-view flex flex-col h-full w-full relative overflow-hidden space-y-2">
        <div className="company-node-header flex justify-between items-center py-1 px-3 border-b rounded-t-lg shrink-0">
          <span className="company-title text-[10px] font-bold tracking-widest uppercase">{title(id)}</span>
          <span className="company-muted text-[9px] uppercase tracking-wider">{onlyPnl?'Detail PNL':count+' grafik '+(pnl?'utama & Detail PNL':'aktif')}</span>
        </div>
        <div className="company-main-scroll flex-1 min-h-0 flex flex-col relative overflow-y-auto pr-1 space-y-4 custom-scrollbar">
          {count>0 && <div key={reports.map(p=>p.id).join()} className={'company-top-grid company-top-grid--'+['','one','two','three','four'][count]+' w-full relative grid gap-3 shrink-0'+(page.fade?' dd-cp-fade':'')}
            style={{gridTemplateColumns:'repeat('+(overview?12:columns)+',minmax(0,1fr))'}}>
            {reports.map(item=><div key={item.id} data-cp-report={item.report} aria-label={item.title}
              style={overview?{gridColumn:(item.card.x+1)+' / span '+item.card.w,gridRow:1+starts.indexOf(item.card.y)}:{}}
              className="company-panel-frame relative w-full h-full rounded-lg p-0 overflow-hidden flex flex-col">
              {report(item,isRight)}
            </div>)}
          </div>}
          {pnl && <div data-cp-report="pnl" className={'company-pnl-section w-full flex flex-col pb-4 '+(onlyPnl?'h-full flex-1':'min-h-[78vh]')}>
            {report(pnl,isRight,onlyPnl)}
          </div>}
        </div>
      </div>
    </div>;
  };

  const clinic=(isRight:boolean)=><div className="company-healthcare-filter-wrap relative min-w-0 flex items-center gap-2">
    {compare && <span className="company-compare-side-label text-[10px] font-bold uppercase">
      {rows?(isRight?'Bawah':'Atas'):(isRight?'Kanan':'Kiri')}
    </span>}
    <FilterHealthcare healthcareList={sites} selectedId={isRight?state.right!:state.left}
      onSelect={id=>commit({...state,[isRight?'right':'left']:id})}/>
  </div>;
  return <div ref={root} className="dd-company company-theme-root company-performance-shell relative flex-1 min-w-0 min-h-0 flex flex-col h-full p-3 overflow-hidden"
    onScrollCapture={e=>sync(e.target as HTMLElement)}>
    <div className="company-page-header company-control-bar relative z-[200] mb-2 flex shrink-0 flex-wrap gap-2 items-center justify-between overflow-visible rounded-xl border px-3 py-2.5 backdrop-blur-md">
      <div className="company-page-title-row flex min-w-0 items-center gap-3">
        <span className="company-page-status-dot rounded-full h-2.5 w-2.5 bg-cyan-400"/>
        <span className="company-page-title company-title text-lg font-extrabold uppercase tracking-widest sm:text-xl">{name}</span>
      </div>
      <button type="button" className="dd-cp-mobile" aria-expanded={mobile} onClick={()=>setMobile(!mobile)}>Filter</button>
      <div className={'company-page-controls flex min-w-0 flex-wrap items-center justify-end gap-2'+(mobile?' company-page-controls--mobile-open':'')}>
        {page.layout && <button className="company-icon-button" title="Pilih grafik" aria-label="Pilih grafik" aria-expanded={!!picker} onClick={()=>setPicker(picker?undefined:state.ids)}><LayoutGrid size={15}/></button>}
        {previous && <button className="company-icon-button" title="Sebelumnya" aria-label="Sebelumnya" onClick={()=>commit(previous)}><Undo2 size={15}/></button>}
        {!overview && <button className="company-icon-button" title="Tampilan awal" aria-label="Tampilan awal" onClick={reset}><RotateCcw size={15}/></button>}
        {compare && <button className="company-control-surface" aria-pressed={locked} onClick={()=>setLocked(!locked)}>
          {locked?<><Lock size={13}/>SYNC LOCKED</>:<><LockOpen size={13}/>MANUAL ALIGN</>}
        </button>}
        {compare && !locked && <button className="company-icon-button" onClick={()=>{
          for(const selector of ['.company-main-scroll','.company-pnl-scroll']){
            const [a,b]=root.current!.querySelectorAll<HTMLElement>(selector);
            if(a && b){b.scrollTop=a.scrollTop;b.scrollLeft=a.scrollLeft;}
          }
          setLocked(true);
        }}>Reset</button>}
        {filter && clinic(false)}
        <button className="company-icon-button company-healthcare-refresh" title="Refresh healthcare" aria-label="Refresh healthcare"
          disabled={source.loading} onClick={()=>{setRetry(v=>v+1);void source.refresh();}}><RefreshCw size={15} className={source.loading?'animate-spin':''}/></button>
        {compare && clinic(true)}
        {canCompare && <button title={compare?'Keluar dari perbandingan':'Bandingkan'} aria-label={compare?'Keluar dari perbandingan':'Bandingkan'}
          aria-pressed={compare} onClick={toggleCompare} className={'company-compare-toggle company-compare-toggle--'+(compare?'active':'idle')}><Columns2 size={16}/></button>}
      </div>
    </div>
    {(note||source.error) && <small role="status">{note||'Daftar fasilitas gagal dimuat dari BEAM. Gunakan Refresh healthcare untuk mencoba lagi.'}</small>}
    {picker && <div className="dd-cp-picker company-control-surface">
      {enabled.map(plot=><button key={plot.id} aria-pressed={picker.includes(plot.id)} disabled={compare&&!plot.linked}
        onClick={()=>setPicker(picker.includes(plot.id)?picker.filter(id=>id!==plot.id):[...picker,plot.id])}>{plot.number} · {plot.alias||plot.title}</button>)}
      <button disabled={!picker.length} onClick={()=>commit({...state,ids:picker})}>Tampilkan</button>
      <button onClick={reset}>Semua grafik</button>
    </div>}
    <div className={'dd-cp-sides flex-1 flex gap-3 h-full min-h-0 min-w-0 overflow-hidden'+(rows?' flex-col':'')}>
      {side(false)}{compare&&side(true)}
    </div>
    {fullPlot && full && <Preview close={close}>
      {note && <small role="status">{note}</small>}
      {report(fullPlot,full.right,true)}
    </Preview>}
  </div>;
}
