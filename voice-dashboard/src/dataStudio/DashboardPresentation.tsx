import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, AudioLines, BookOpen, ChevronDown, Columns2, LayoutGrid, RotateCcw, Undo2 } from 'lucide-react';
import VoiceCommandToggle, { VoiceControlContext } from '../components/VoiceCommandToggle';
import type { PresentationPage } from './dashboardPersistence';
import type { Selection } from './dashboardInteractions';
import {
  aliasIssue, availableFilters, forSide, isDate, original, plotList, presentationCommand, reconcilePage,
  resolveValues, spokenPeriods, targets, titleOf, type Pair, type PresentationCard, type View,
} from './presentationCommands';

function Toggle({label,checked,change}:{label:string;checked:boolean;change:(value:boolean)=>void}){
  return <label className="ddp-toggle"><input type="checkbox" role="switch" checked={checked} onChange={e=>change(e.target.checked)}/>{label}</label>;
}

export function PresentationSettings({pages,cards,initialPage,configs,update}:{
  pages:{id:string;name:string}[];cards:PresentationCard[];initialPage:string;configs:PresentationPage[];update:(configs:PresentationPage[])=>void;
}){
  const [id,setId]=useState(initialPage);
  const here=cards.filter(c=>c.pageId===id);
  const stored=configs.find(c=>c.page_id===id);
  const page=stored??{...reconcilePage(id,here),voice:false,layout:false};
  const write=(changes:Partial<PresentationPage>)=>update([...configs.filter(c=>c.page_id!==id),{...page,...changes}]);
  const plots=plotList(page,here);
  const filters=availableFilters(here);
  const filter=filters.find(c=>c.id===page.compare_id);
  const unmapped=plots.filter(p=>filter && p.enabled && !targets(filter,p.id));
  const issue=aliasIssue(plots);
  const move=(i:number,j:number)=>{
    const charts=page.charts.slice();
    [charts[i],charts[j]]=[charts[j],charts[i]];
    write({charts});
  };
  return <div className="ddp-settings">
    <div className="ddp-line">
      <h3><AudioLines size={18}/> Presentasi dashboard</h3>
      {pages.length>1 && <select aria-label="Halaman presentasi" value={id} onChange={e=>setId(e.target.value)}>
        {pages.map(p=><option value={p.id} key={p.id}>{p.name}</option>)}
      </select>}
    </div>
    <p>Atur halaman ini untuk presentasi di mode Lihat. Susunan asli tetap tersimpan.</p>
    <div className="ddp-switches">
      <Toggle label="Perintah suara" checked={page.voice} change={voice=>write({voice,layout:page.layout || (voice && !page.compare_id)})}/>
      <Toggle label="Layout dinamis" checked={page.layout} change={layout=>write({layout,voice:page.compare_id || layout?page.voice:false})}/>
      <Toggle label="Transisi lembut" checked={page.fade} change={fade=>write({fade})}/>
    </div>
    <h4>Mode perbandingan</h4>
    <div className="ddp-settings-compare">
      <label>Filter pembanding<select value={page.compare_id??''} onChange={e=>write({compare_id:e.target.value||null,voice:page.voice && (!!e.target.value || page.layout)})}>
        <option value="">Nonaktif</option>{filters.map(c=><option value={c.id} key={c.id}>{titleOf(c)} · {c.chart.config.dimension}</option>)}
      </select></label>
      {filter && <label>Posisi<select value={page.direction} onChange={e=>write({direction:e.target.value as PresentationPage['direction']})}>
        <option value="columns">Berdampingan</option><option value="rows">Atas dan bawah</option>
      </select></label>}
    </div>
    {!filter && <p>Hubungkan filter pilihan atau tanggal ke grafik melalui Pengaturan komponen, lalu pilih filternya di sini.</p>}
    {filter && !isDate(filter) && <Toggle label="Samakan periode kedua sisi" checked={page.sync_period} change={sync_period=>write({sync_period})}/>}
    {unmapped.length>0 && <p className="ddp-warning">Belum terhubung dan tidak ikut dibandingkan — {unmapped.map(p=>p.title).join(', ')}.</p>}
    <div className="ddp-line"><h4>Urutan dan alias grafik</h4><small>{plots.filter(p=>p.enabled).length} dari {plots.length} aktif</small></div>
    <p>Contoh “Tampilkan grafik satu dan dua”. Judul juga bisa diucapkan. Isi alias untuk nama pendek.</p>
    {!plots.length ? <p className="ddp-empty">Tambahkan grafik ke halaman ini. Filter dan teks tidak diberi nomor.</p>:
      <div className="ddp-mapping">
        <div className="ddp-row ddp-head"><span>No.</span><span>Grafik</span><span>Alias suara</span><span>Urutan</span><span>Aktif</span></div>
        {plots.map((plot,i)=>{
          const patch=(v:{alias?:string;enabled?:boolean})=>write({charts:page.charts.map((c,j)=>j===i?{...c,...v}:c)});
          return <div key={plot.id} className="ddp-row">
            <b>{String(plot.number).padStart(2,'0')}</b>
            <span title={plot.title}>{plot.title}</span>
            <input aria-label={'Alias grafik '+plot.number} value={plot.alias} maxLength={80} placeholder="Opsional" onChange={e=>patch({alias:e.target.value})}/>
            <div><button type="button" aria-label={'Naikkan '+plot.title} disabled={!i} onClick={()=>move(i,i-1)}><ArrowUp size={14}/></button>
              <button type="button" aria-label={'Turunkan '+plot.title} disabled={i===plots.length-1} onClick={()=>move(i,i+1)}><ArrowDown size={14}/></button></div>
            <input type="checkbox" aria-label={'Aktifkan grafik '+plot.number} checked={plot.enabled} onChange={e=>patch({enabled:e.target.checked})}/>
          </div>;
        })}
      </div>}
    {issue && <p className="ddp-warning" role="alert">{issue}</p>}
    <p>Simpan dashboard untuk menerapkan pengaturan. Perintah suara memerlukan mikrofon aktif.</p>
  </div>;
}

type Props={
  name:string;config?:PresentationPage;cards:PresentationCard[];selections:Selection[];children:ReactNode;
  load:(id:string,signal:AbortSignal)=>Promise<{values:string[];truncated:boolean}>;
  renderChart:(id:string,selections:Selection[],height:number,side:number)=>ReactNode;
};

export function DashboardPresentation(props:Props) {
  const page=props.config;
  if(!page || (!page.layout && !page.compare_id) || !page.charts.some(c=>c.enabled))return props.children;
  return <Player {...props} key={page.page_id} page={page}/>;
}

function PlotArea({render}:{render:(height:number)=>ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  const [height,setHeight]=useState(300);
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>setHeight(Math.max(200,Math.floor(entry.contentRect.height))));
    observer.observe(ref.current!);
    return ()=>observer.disconnect();
  },[]);
  return <div ref={ref} className="ddp-plot">{render(height)}</div>;
}

// A modal keeps presentation controls usable above both the Designer folder and
// the Lobby viewer, including when the dashboard already owns browser fullscreen.
function PresentationScreen({name,close,children}:{name:string;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog className="ddp-focus" aria-label={'Presentasi '+name} ref={ref}
    onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>e.stopPropagation()}>{children}</dialog>;
}

function Player({name,page,cards,selections,children,load,renderChart}:Props & {page:PresentationPage}){
  const root=useRef<HTMLDivElement>(null);
  const voice=useContext(VoiceControlContext);
  const [view,setView]=useState<View>(original);
  const [previous,setPrevious]=useState<View>();
  const [panel,setPanel]=useState<'charts'|'compare'|'help'>();
  const [collapsed,setCollapsed]=useState(false);
  const [note,setNote]=useState('');
  const [draft,setDraft]=useState<string[]>([]);
  const [pair,setPair]=useState<Pair>(['','']);
  const [options,setOptions]=useState<{values:string[];truncated:boolean}>();
  const [loading,setLoading]=useState(false);
  const request=useRef<AbortController|null>(null);
  const last=useRef({text:'',at:0});
  const plots=plotList(page,cards).filter(p=>p.enabled);
  const filter=cards.find(c=>c.id===page.compare_id);
  const eligible=plots.filter(p=>filter && targets(filter,p.id));
  const calendar=isDate(filter);
  const year=filter?.control==='year';
  const dates=availableFilters(cards).filter(c=>isDate(c) && plots.some(p=>targets(c,p.id)));
  const date=calendar?undefined:dates.find(c=>c.control!=='year')??dates[0];
  const related=dates.filter(d=>d.chart.chart_id===(calendar?filter:date)?.chart.chart_id);
  const years=date?.control==='year';
  const baseDate=selections.find(s=>s.sourceCardId===date?.id);
  const current=baseDate && 'from' in baseDate?baseDate.from?.slice(0,years?4:7):'';
  const selected=view.ids.length?plots.filter(p=>view.ids.includes(p.id)):view.pair?eligible:[];
  const focused=!!selected.length;
  const cancel=()=>{request.current?.abort();request.current=null;setLoading(false);};
  useEffect(()=>()=>request.current?.abort(),[]);
  const commit=(next:View)=>{
    cancel();
    if(JSON.stringify(next)!==JSON.stringify(view)){setPrevious(view);setView(next);}
    setNote('');setPanel(undefined);
  };
  const getOptions=async()=>{
    if(!filter || calendar)return [];
    cancel();
    const controller=new AbortController();
    request.current=controller;
    setLoading(true);
    try{
      const data=await load(filter.id,controller.signal);
      if(controller.signal.aborted)return;
      setOptions(data);
      return data.values;
    }catch{
      if(!controller.signal.aborted)setNote('Pilihan pembanding gagal dimuat. Buka Bandingkan untuk mencoba lagi.');
    }finally{if(!controller.signal.aborted)setLoading(false);}
  };
  const open=(next:typeof panel)=>{
    cancel();setNote('');setCollapsed(false);
    setPanel(panel===next?undefined:next);
    if(next==='charts' || next==='compare')setDraft(view.ids);
    if(next==='compare' && panel!==next){
      setPair(view.pair??['','']);setOptions(undefined);
      void getOptions();
    }
  };
  const show=(ids:string[],comparison=view.pair)=>{
    if(ids.length && !page.layout){setNote('Layout dinamis belum aktif.');return;}
    if(comparison){
      if(!eligible.length){setNote('Belum ada grafik aktif yang terhubung ke filter ini.');return;}
      if(ids.some(id=>!eligible.some(p=>p.id===id))){setNote('Pilih grafik yang terhubung ke filter pembanding.');return;}
      if(!comparison[0] || !comparison[1] || comparison[0]===comparison[1]){setNote('Pilih dua nilai yang berbeda.');return;}
    }
    commit({...view,ids,pair:comparison});
  };
  const leaveCompare=()=>commit({ids:view.ids,periods:view.periods?[view.periods[0],view.periods[0]]:undefined});
  const setPeriod=(value:string,side?:0|1)=>{
    if(!date || !focused || !selected.some(p=>related.some(d=>targets(d,p.id)))){setNote('Pilih grafik yang terhubung ke filter tanggal terlebih dahulu.');return;}
    if(!value || !/^(?!0000)\d{4}(-(?:0[1-9]|1[0-2]))?$/.test(value) || value.startsWith('9999')){setNote('Pilih periode yang valid.');return;}
    const next:Pair=[value,value];
    if(view.pair && !page.sync_period && side!==undefined){
      const other=side===0?1:0;
      next[other]=view.periods?.[other]??current??'';
    }
    commit({...view,periods:next});
  };
  const handle=async(command:NonNullable<ReturnType<typeof presentationCommand>>)=>{
    cancel();setCollapsed(false);setNote('');
    const {action,ids,text,error}=command;
    if(error){setNote(error);return;}
    if(action==='previous'){if(previous)commit(previous);else setNote('Belum ada tampilan sebelumnya.');return;}
    if(action==='reset'){commit(original);return;}
    if(action==='help'){open('help');return;}
    if(action==='exit'){if(view.pair)leaveCompare();return;}
    if(action==='show'){show(ids!);return;}
    if(action==='period'){
      const value=spokenPeriods(text,years)[0];
      if(value)setPeriod(value,/\b(kanan|right|bawah|bottom)\b/.test(text)?1:/\b(kiri|left|atas|top)\b/.test(text)?0:undefined);
      else setNote(years?'Sebutkan tahun.':'Sebutkan bulan dan tahun.');
      return;
    }
    if(!filter){setNote('Pilih filter pembanding di Dashboard Properties.');return;}
    if(action!=='compare' && !view.pair){setNote('Aktifkan mode perbandingan terlebih dahulu.');return;}
    const values=await getOptions();
    if(!values)return;
    const matches=calendar?spokenPeriods(text,year):resolveValues(text,values);
    if(action==='compare' && matches.length===2)show(ids??view.ids,[matches[0],matches[1]]);
    else if(action!=='compare' && matches.length===1 && view.pair){
      const next:Pair=[...view.pair]; next[action==='left'?0:1]=matches[0];show(view.ids,next);
    }else{
      setDraft(ids??view.ids);setPair(view.pair??['','']);setPanel('compare');
      setNote('Nilai belum dikenali dengan pasti. Pilih kedua nilai di bawah.');
    }
  };

  useEffect(()=>{
    if(!page.voice || !voice?.isEnabled)return;
    const listen=(event:Event)=>{
      const node=root.current;
      if(!node || document.hidden || !node.getClientRects().length || node.closest('[inert],[hidden]') ||
        document.querySelector('dialog[open]:not(.ddp-focus),.dd-settings-backdrop,.dd-filter-dialog-backdrop') ||
        (document.fullscreenElement && !document.fullscreenElement.contains(node)))return;
      const raw=String((event as CustomEvent).detail??'');
      const command=presentationCommand(raw,plots);
      if(!command)return;
      event.stopImmediatePropagation();
      const now=Date.now();
      if(last.current.text===raw && now-last.current.at<1100)return;
      last.current={text:raw,at:now};
      void handle(command);
    };
    window.addEventListener('coa-voice-command',listen,true);
    return ()=>window.removeEventListener('coa-voice-command',listen,true);
  });
  const sides=page.direction==='rows'?['Atas','Bawah']:['Kiri','Kanan'];
  const activePeriod=(side:0|1)=>view.periods?.[side]??current??'';
  const periodInput=(side:0|1)=><label>Periode {view.pair && !page.sync_period?sides[side]:''}
    <input type={years?'number':'month'} min={years?'1':'0001-01'} max={years?'9998':'9998-12'}
      key={activePeriod(side)} defaultValue={activePeriod(side)} onChange={e=>{
        if(e.target.value.length===(years?4:7))setPeriod(e.target.value,side);
      }} onBlur={e=>{e.target.value=activePeriod(side);}}/>
  </label>;
  const n=selected.length;
  const columns=n<=3?n:n===4?2:3;
  const grid=(side:0|1)=>{
    const filtered=forSide(selections,view,side,filter,related);
    return <section className="ddp-side" key={side}>
      {view.pair && <h3><small>{sides[side]}</small>{view.pair[side]}</h3>}
      <div className="ddp-grid" style={{'--ddp-cols':view.pair&&page.direction==='columns'?1:columns,
        '--ddp-rows':(view.pair&&page.direction==='columns'?n:Math.ceil(n/columns))*(view.pair&&page.direction==='rows'?2:1)} as React.CSSProperties}>
        {selected.map(plot=><article key={plot.id}>
          <header><b>{String(plot.number).padStart(2,'0')}</b>{plot.title}</header>
          <PlotArea render={height=>renderChart(plot.id,filtered,height,side)}/>
        </article>)}
      </div>
    </section>;
  };
  const controls=<div className="ddp" ref={root} onKeyDown={e=>{
      if(e.key==='Escape' && (panel || focused)){
        e.stopPropagation();e.preventDefault();
        if(panel)open(undefined);else commit(original);
      }
    }}>
      {focused && !collapsed && <div className="ddp-line ddp-caption"><strong>{name}</strong>
        {page.voice && <VoiceCommandToggle/>}
      </div>}
      <div className="ddp-bar">
        <button type="button" className="ddp-open" aria-expanded={!collapsed} onClick={()=>{setCollapsed(!collapsed);cancel();setPanel(undefined);setNote('');}}>
          <AudioLines size={16}/> Presentasi <ChevronDown size={14}/></button>
        {!collapsed && <>
          {page.layout && <button type="button" aria-expanded={panel==='charts'} onClick={()=>open('charts')}><LayoutGrid size={15}/> Pilih grafik</button>}
          {filter && <button type="button" aria-expanded={panel==='compare'} onClick={()=>open('compare')}><Columns2 size={15}/> Bandingkan</button>}
          {view.pair && <button type="button" onClick={leaveCompare}>Keluar perbandingan</button>}
          {focused && date && selected.some(p=>related.some(d=>targets(d,p.id))) && <>{periodInput(0)}{view.pair&&!page.sync_period&&periodInput(1)}</>}
          <button type="button" disabled={!previous} onClick={()=>previous && commit(previous)}><Undo2 size={15}/> Sebelumnya</button>
          <button type="button" disabled={!focused} onClick={()=>commit(original)}><RotateCcw size={15}/> Tampilan awal</button>
          <button type="button" aria-expanded={panel==='help'} onClick={()=>open('help')}><BookOpen size={15}/> Panduan</button>
        </>}
        {collapsed && focused && <button type="button" onClick={()=>commit(original)}>Tampilan awal</button>}
        {page.voice && !focused && <small className="ddp-voice" data-live={!!voice?.isListening}>{voice?.isListening?'Mendengarkan':voice?.isEnabled?'Suara siaga':'Suara nonaktif'}</small>}
      </div>
      {(note||loading) && <p role="status" className="ddp-warning">{loading?'Memuat pilihan pembanding…':note}</p>}
      {panel==='charts' && <div className="ddp-pane">
        <div className="ddp-line"><h4>Pilih grafik untuk ditampilkan</h4><button type="button" onClick={()=>setDraft([])}>Kosongkan</button></div>
        <div className="ddp-picks">{plots.map(p=><button type="button" key={p.id} aria-pressed={draft.includes(p.id)}
          disabled={!!view.pair&&!eligible.some(item=>item.id===p.id)}
          onClick={()=>setDraft(old=>old.includes(p.id)?old.filter(item=>item!==p.id):[...old,p.id])}>
          <b>{String(p.number).padStart(2,'0')}</b>{p.title}</button>)}</div>
        <button type="button" className="ddp-primary" disabled={!draft.length} onClick={()=>show(draft)}>Tampilkan {draft.length} grafik</button>
      </div>}
      {panel==='compare' && filter && <div className="ddp-pane">
        <h4>{titleOf(filter)} · {filter.chart.config.dimension}</h4>
        <div className="ddp-compare">
          {([0,1] as const).map(i=>{
            const change=(v:string)=>setPair(old=>i===0?[v,old[1]]:[old[0],v]);
            return <label key={i}>{sides[i]}
              {calendar?<input type={year?'number':'month'} min={year?'1':'0001-01'} max={year?'9998':'9998-12'} value={pair[i]} onChange={e=>change(e.target.value)}/>:
                <select disabled={loading} value={pair[i]} onChange={e=>change(e.target.value)}>
                  <option value="">Pilih nilai</option>
                  {options?.values.map(value=><option key={value} value={value}>{value}</option>)}
                </select>}
            </label>;
          })}
          <button type="button" className="ddp-primary" disabled={loading||pair[0]===pair[1]||pair.some(v=>calendar?!/^(?!0000|9999)\d{4}(-(?:0[1-9]|1[0-2]))?$/.test(v):!options?.values.includes(v))}
            onClick={()=>show(draft,pair)}>Terapkan perbandingan</button>
        </div>
        <small>{draft.length?'Pilihan grafik '+plots.filter(p=>draft.includes(p.id)).map(p=>p.number).join(', ')+'. ':''}{eligible.length} dari {plots.length} grafik terhubung. {options?.truncated?'Daftar dibatasi oleh filter. ':''}
          {!calendar && !loading && options?.values.length===0?'Belum ada pilihan tersedia.':''}</small>
      </div>}
      {panel==='help' && <div className="ddp-pane">
        <h4>{page.voice?'Perintah suara halaman ini':'Presentasi manual'}</h4>
        <p>{page.voice?'Aktifkan mikrofon, lalu ucapkan salah satu contoh berikut.':'Gunakan tombol di atas atau aktifkan perintah suara di Dashboard Properties.'}</p>
        <div className="ddp-help">
          {page.layout && plots.map(p=><span key={p.id}><b>{p.number}</b> {p.title} {p.alias && <em>· {p.alias}</em>}</span>)}
        </div>
        {page.voice && <ul>
          {page.layout && <li>“Tampilkan grafik {plots.slice(0,3).map(p=>p.number).join(' dan ')}” atau “Tampilkan {plots[0].alias||plots[0].title}”</li>}
          {filter && <li>“Bandingkan {calendar?year?'2025 dan 2026':'Januari 2026 dan Februari 2026':options?.values.slice(0,2).join(' dan ')||'nilai pertama dan nilai kedua'}” · Gunakan dua nilai dari {titleOf(filter)}.</li>}
          {filter && <li>“Ganti sebelah {sides[1].toLowerCase()} menjadi …” · “Keluar dari perbandingan”</li>}
          {date && <li>“Ubah periode menjadi {years?'2026':'November 2026'}”</li>}
          <li>“Kembali ke tampilan sebelumnya” · “Tampilkan semua grafik”</li>
        </ul>}
      </div>}
    </div>;
  if(!focused)return <>{controls}{children}</>;
  return <PresentationScreen name={name} close={()=>commit(original)}>
    {controls}
    <div className={'ddp-stage'+(page.fade?' ddp-fade':'')} data-mode={view.pair?page.direction:'single'}>
      {grid(0)}{view.pair && grid(1)}
    </div>
  </PresentationScreen>;
}
