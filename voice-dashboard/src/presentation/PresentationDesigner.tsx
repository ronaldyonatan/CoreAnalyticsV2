import { coreConfirm } from '../components/coreDialog';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ArrowDown,ArrowLeft,ArrowUp,ChartColumn,ChevronLeft,ChevronRight,Copy,ImagePlus,Maximize,Play,Plus,Presentation,Save,Trash2,Type,X} from 'lucide-react';
import type {SavedChart} from '../dataStudio/visualization/chartTypes';
import {dashboardApi} from '../dataStudio/dashboardPersistence';
import {blank,fit,heading,listDecks,loadDeck,newDeck,readImage,saveDeck,type ChartView,type Deck,type DeckRef,type Entry,type Item,type Slide} from './decks';
import {Stage} from './Stage';
import {FilterEditor,SessionFilters} from './FilterControls';
import {caption,renderText} from './filters';
import './presentation.css';

function Modal({title,close,children,step,tools,toggle}:{tools?:ReactNode;toggle?:()=>void;title:string;close:()=>void;children:ReactNode;step?:(direction:number)=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [shown,setShown]=useState(false);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    // Let the slide measure its available space after the dialog is visible.
    setShown(true);
    return ()=>{dialog.close()};
  },[]);
  return createPortal(<dialog ref={ref} aria-label={title} className={'pd-modal'+(step?' pd-show':'')}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close()}} onKeyDown={e=>{
      e.stopPropagation();
      if(!step||e.altKey||e.ctrlKey||e.metaKey)return;
      if((e.target as HTMLElement).closest('select,input,textarea,[contenteditable=true]'))return;
      if(toggle&&e.key.toLowerCase()==='f'){e.preventDefault();toggle();return}
      if(['ArrowRight','PageDown','ArrowLeft','PageUp'].includes(e.key)){
        e.preventDefault();step(['ArrowRight','PageDown'].includes(e.key)?1:-1);
      }
    }}>
    <div className="pd-top"><Presentation/><strong>{title}</strong>{tools}
      {step&&document.fullscreenEnabled&&<button type="button" onClick={()=>void (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>{})}><Maximize/> Layar penuh</button>}
      <button type="button" onClick={close} aria-label="Tutup presentasi"><X/></button>
    </div>
    {shown&&children}
  </dialog>,document.body);
}

function Player({deck,close,start=0}:{deck:Deck;close:()=>void;start?:number}){
  const [page,setPage]=useState(start);
  const [filters,setFilters]=useState(deck.filters);
  const [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const dismiss=()=>{setOpen(false);trigger.current?.focus()};
  const toggle=()=>setOpen(v=>!v);
  const wasFullscreen=useRef(!!document.fullscreenElement);
  function exit(){
    if(!wasFullscreen.current&&document.fullscreenElement)void document.exitFullscreen().catch(()=>{});
    close();
  }
  return <Modal title={renderText(deck.name,filters)} close={open?dismiss:exit}
    toggle={filters?toggle:undefined} tools={filters&&<button ref={trigger} type="button" aria-expanded={open}
      className="pd-scope" onClick={toggle} title="Filter sesi (F)">Filter · {caption(filters)} ▾</button>}
    step={n=>{if(open)dismiss();setPage(i=>Math.min(deck.slides.length-1,Math.max(0,i+n)))}}>
    {filters&&open&&<SessionFilters initial={filters} close={dismiss} apply={f=>{setFilters(f);dismiss()}}
      quarterly={deck.slides.some(s=>s.items.some(i=>i.kind==='chart'&&(i.view==='summary'||i.view==='trend')))}/>}
    <Stage key={page} filters={filters} slide={deck.slides[page]}/>
    <div className="pd-foot">
      <button type="button" disabled={!page} onClick={()=>setPage(page-1)}><ChevronLeft/> Sebelumnya</button>
      <span aria-live="polite">{page+1} / {deck.slides.length}　{renderText(deck.slides[page].name,filters)}</span>
      <button type="button" disabled={page===deck.slides.length-1} onClick={()=>setPage(page+1)}>Berikutnya <ChevronRight/></button>
    </div>
  </Modal>;
}

export function LinkedPresentation({link,meeting,close}:{link:DeckRef;meeting:string;close:()=>void}){
  const [deck,setDeck]=useState<Deck>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    loadDeck(link,controller.signal,meeting).then(setDeck).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[link,meeting]);
  return deck?<Player deck={deck} close={close}/>:<Modal title={link.name} close={close}><p role="status" className="pd-status">{error||'Memuat slide…'}</p></Modal>;
}

function ChartPicker({choose,close}:{choose:(chart:SavedChart)=>void;close:()=>void}){
  const [charts,setCharts]=useState<SavedChart[]>();
  const [error,setError]=useState(false);
  const [term,setTerm]=useState('');
  useEffect(()=>{
    let active=true;
    dashboardApi<SavedChart[]>('/native-charts').then(rows=>{
      if(active)setCharts(rows.filter(c=>!c.config.chart_type.startsWith('filter_')));
    }).catch(()=>{if(active)setError(true)});
    return ()=>{active=false};
  },[]);
  const matches=charts?.filter(c=>c.name.toLowerCase().includes(term.trim().toLowerCase()));
  return <div className="pd-picker">
    <div className="pd-row"><strong>Chart Library</strong><button type="button" onClick={close} aria-label="Tutup pilihan grafik"><X/></button></div>
    <input autoFocus placeholder="Cari grafik…" value={term} onChange={e=>setTerm(e.target.value)}/>
    <small>Data mengikuti akses akun yang membuka slide.</small>
    {error?<p role="alert">Chart Library tidak dapat dimuat.</p>:!matches?<p>Memuat grafik…</p>:!matches.length?<p>Tidak ada grafik yang cocok.</p>:
      matches.map(chart=><button key={chart.chart_id} type="button" onClick={()=>choose(chart)}><ChartColumn/><span>{chart.name}<small>{chart.config.chart_type} · v{chart.version}</small></span></button>)}
  </div>;
}

type Options={attach?:(ref:DeckRef)=>void;dirty?:(value:boolean)=>void};
function Editor({initial,back,attach,dirty}:{initial:Deck;back:()=>void}&Options){
  const [deck,setDeck]=useState(initial);
  const [changed,setChanged]=useState(!initial.id);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState(initial.id?-1:0);
  const [charts,setCharts]=useState(false);
  const [filterOpen,setFilterOpen]=useState(false);
  const [playing,setPlaying]=useState(false);
  const image=useRef<HTMLInputElement>(null);
  const slide=deck.slides[page],item=slide.items[selected];
  useEffect(()=>{
    dirty?.(changed);
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true};
    if(changed)window.addEventListener('beforeunload',warn);
    return ()=>{dirty?.(false);window.removeEventListener('beforeunload',warn)};
  },[changed,dirty]);
  function update(patch:Partial<Deck>){
    setDeck(prev=>({...prev,...patch}));setChanged(true);setError('');
  }
  function editSlide(patch:Partial<Slide>){
    update({slides:deck.slides.map((s,i)=>i===page?{...s,...patch}:s)});
  }
  function change(index:number,value:Item){
    editSlide({items:slide.items.map((v,i)=>index===i?value:v)});
  }
  function go(index:number){
    setPage(index);setSelected(-1);setCharts(false);setFilterOpen(false);
  }
  function insert(copy=false){
    const slides=[...deck.slides];
    slides.splice(page+1,0,copy?structuredClone(slide):blank(slides.length+1));
    update({slides});go(page+1);
  }
  function reorder(offset:number){
    const slides=[...deck.slides];slides.splice(page,1);slides.splice(page+offset,0,slide);
    update({slides});go(page+offset);
  }
  function add(value:Item){
    const count=slide.items.length;
    if(count>=24){setError('Maksimal 24 komponen per slide.');return;}
    const offset=slide.items.filter(i=>i.kind===value.kind).length*24;
    const added=fit(value,{x:value.x+offset,y:value.y+offset});
    setDeck(prev=>({...prev,slides:prev.slides.map((s,i)=>i===page?{...s,items:[...s.items,added]}:s)}));
    setChanged(true);setError('');
    setCharts(false);setFilterOpen(false);setSelected(count);
  }
  async function save(link=false){
    setBusy(true);setError('');
    try{
      const ref=changed?await saveDeck(deck):{id:deck.id,name:deck.name,version:deck.version};
      setDeck({...deck,...ref});setChanged(false);
      if(link)attach?.(ref);
    } catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const noMore=deck.slides.length>=60;
  return <div className="pd-editor">
    <div className="pd-top">
      <button type="button" disabled={busy} onClick={async ()=>{if(!changed||await coreConfirm('Kembali dan buang perubahan yang belum tersimpan?'))back()}} aria-label="Daftar presentasi"><ArrowLeft/></button>
      <input value={deck.name} maxLength={120} disabled={busy} aria-label="Nama presentasi" onChange={e=>update({name:e.target.value})}/>
      <small role="status">{changed?'Belum disimpan':'Tersimpan · v'+deck.version}</small>
      <button type="button" disabled={busy||!changed} onClick={()=>void save()}><Save/> Simpan</button>
      <button type="button" className="pd-primary" onClick={()=>setPlaying(true)}><Play/> Presentasikan</button>
      {attach&&<button type="button" disabled={busy} onClick={()=>void save(true)}>{changed?'Simpan & gunakan':'Gunakan di meeting'}</button>}
    </div>
    {error&&<div role="alert" className="pd-error">{error}</div>}
    <div className="pd-layout" inert={busy}>
      <aside className="pd-pages">
        <button className="pd-wide" type="button" disabled={noMore} onClick={()=>insert()}><Plus/> Slide baru</button>
        {deck.slides.map((s,index)=><button className="pd-thumb" type="button" key={index} aria-pressed={page===index} onClick={()=>go(index)}>
          <Stage slide={s} mini filters={deck.filters}/><span>{index+1} · {renderText(s.name,deck.filters)}</span></button>)}
      </aside>
      <div className="pd-center">
        <nav aria-label="Tambah komponen">
          <button type="button" onClick={()=>add(heading('Judul slide'))}><Type/> Judul</button>
          <button type="button" onClick={()=>add({...heading('Tulis penjelasan di sini'),y:176,h:132,w:732,size:30,bold:false})}><Type/> Teks</button>
          <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={image} onChange={async e=>{
            const file=e.target.files?.[0];e.target.value='';if(!file)return;
            setBusy(true);
            try{add(await readImage(file))}catch(err){setError((err as Error).message)}finally{setBusy(false)}
          }}/>
          <button type="button" onClick={()=>image.current?.click()}><ImagePlus/> Gambar</button>
          <button type="button" aria-pressed={charts} onClick={()=>{setFilterOpen(false);setCharts(!charts)}}><ChartColumn/> Chart Library</button>
          <button type="button" aria-pressed={filterOpen} onClick={()=>{setCharts(false);setFilterOpen(!filterOpen)}}
            className="pd-scope">Filter{deck.filters?' · '+caption(deck.filters):''} ▾</button>
        </nav>
        <Stage key={page} filters={deck.filters} slide={slide} edit={{selected,select:i=>{setSelected(i);setCharts(false);setFilterOpen(false)},change}}/>
        <div className="pd-foot"><small>Slide {page+1} / {deck.slides.length}　·　16∶9</small><small>Geser komponen atau tarik sudutnya untuk mengatur ukuran.</small></div>
      </div>
      <aside className="pd-inspector">
        {filterOpen?<FilterEditor deck={deck} apply={filters=>{update({filters});setFilterOpen(false)}} close={()=>setFilterOpen(false)}/>:charts?<ChartPicker close={()=>setCharts(false)} choose={c=>add({kind:'chart',chartId:c.chart_id,x:64,y:162,w:1152,h:502})}/>:<>
          <label>Nama slide<input maxLength={120} value={slide.name} onChange={e=>editSlide({name:e.target.value})}/></label>
          <div className="pd-row">
            <button type="button" title="Naikkan slide" disabled={!page} onClick={()=>reorder(-1)}><ArrowUp/></button>
            <button type="button" title="Turunkan slide" disabled={page===deck.slides.length-1} onClick={()=>reorder(1)}><ArrowDown/></button>
            <button type="button" title="Duplikasi slide" disabled={noMore} onClick={()=>insert(true)}><Copy/></button>
            <button type="button" title="Hapus slide" disabled={deck.slides.length===1} onClick={async ()=>{
              if(await coreConfirm('Hapus slide ini?')){update({slides:deck.slides.filter((_,i)=>i!==page)});go(Math.max(0,page-1))}
            }}><Trash2/></button>
          </div>
          <hr/>
          <strong>Komponen</strong>
          {!slide.items.length?<small>Tambahkan judul, gambar, atau grafik lewat bilah di atas kanvas.</small>:<select aria-label="Komponen slide" value={selected} onChange={e=>setSelected(Number(e.target.value))}>
            <option value={-1}>Pilih komponen</option>
            {slide.items.map((value,i)=><option key={i} value={i}>{i+1} · {value.kind==='text'?value.text.slice(0,32):value.kind==='chart'?'Grafik':'Gambar'}</option>)}
          </select>}
          {item?.kind==='chart'&&<label>Tampilan grafik<select value={item.view??'original'}
            onChange={e=>change(selected,{...item,view:e.target.value as ChartView})}>
            <option value="original">Sesuai Chart Library</option>
            <option value="summary">Ringkasan kuartal</option>
            <option value="trend">Tren tiga bulan</option>
            <option value="ranking">Peringkat nilai transaksi</option>
            <option value="branches">Perbandingan antar cabang</option>
          </select>{item.view&&item.view!=='original'&&<small>{item.view==='summary'||item.view==='trend'?
            'Gunakan grafik bulanan Daily Tracking dan pilih satu kuartal.':'Gunakan grafik jumlah Amount per kategori.'}</small>}</label>}
          {item?.kind==='text'&&<>
            <textarea aria-label="Isi teks" value={item.text} maxLength={3000} rows={5} onChange={e=>change(selected,{...item,text:e.target.value})}/>
            {deck.filters&&<div className="pd-tokens"><small>Sisipkan nilai dinamis</small>
              {(['cabang','tahun','kuartal','periode'] as const).map(token=>(token==='cabang'?deck.filters?.branchField:deck.filters?.dateField)&&
                <button type="button" key={token} disabled={item.text.length>2988} onClick={()=>{
                  const prefix=['Judul slide','Tulis penjelasan di sini','Presentasi baru',''].includes(item.text)?'':item.text+' ';
                  change(selected,{...item,text:prefix+'{{'+token+'}}'});
                }}>+ {token}</button>)}
            </div>}
            <div className="pd-row"><input type="color"  aria-label="Warna teks" value={item.color} onChange={e=>change(selected,{...item,color:e.target.value})}/>
              <button type="button" aria-pressed={item.bold} onClick={()=>change(selected,{...item,bold:!item.bold})}><b>B</b></button>
              <select aria-label="Perataan" value={item.align} onChange={e=>change(selected,{...item,align:e.target.value as typeof item.align})}><option value="left">Kiri</option><option value="center">Tengah</option><option value="right">Kanan</option></select>
            </div>
            <label>Ukuran teks · {item.size} px<input type="range" min={14} max={100} value={item.size} onChange={e=>change(selected,{...item,size:Number(e.target.value)})}/></label>
          </>}
          {item&&<>
            <div className="pd-fields">{(['x','y','w','h'] as const).map((field,i)=><label key={field}>{['Kiri','Atas','Lebar','Tinggi'][i]}
              <input type="number" key={item[field]} defaultValue={item[field]} onBlur={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n)&&n!==item[field])change(selected,fit(item,{[field]:n}));else e.target.value=String(item[field])}}/></label>)}</div>
            <button type="button" onClick={()=>{editSlide({items:slide.items.filter((_,i)=>i!==selected)});setSelected(-1)}}><Trash2/> Hapus komponen</button>
          </>}
        </>}
      </aside>
    </div>
    {playing&&<Player deck={deck} close={()=>setPlaying(false)} start={page}/>}
  </div>;
}

export default function PresentationDesigner({attach,dirty}:Options){
  const [entries,setEntries]=useState<Entry[]>();
  const [term,setTerm]=useState('');
  const [error,setError]=useState('');
  const [target,setTarget]=useState<{ref:DeckRef;play:boolean}>();
  const [deck,setDeck]=useState<Deck>();
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    setError('');
    if(target)loadDeck(target.ref,c.signal).then(setDeck).catch(e=>{if(!c.signal.aborted)setError(e.message)});
    else listDecks(c.signal).then(setEntries).catch(e=>{if(!c.signal.aborted)setError(e.message)});
    return ()=>c.abort();
  },[target,reload]);
  function back(){setTarget(undefined);setDeck(undefined);setEntries(undefined);setReload(n=>n+1)}
  if(deck&&!target?.play)return <div className="pd-root"><Editor initial={deck} back={back} attach={attach} dirty={dirty}/></div>;
  const filtered=entries?.filter(e=>e.name.toLowerCase().includes(term.trim().toLowerCase()));
  return <div className="pd-root pd-catalog">
    <div className="pd-catalog-head"><div><small>WORKSPACE　 /　16∶9</small><h2>Presentation Designer</h2>
      <p>{attach?'Pilih versi tersimpan atau buat materi baru untuk meeting ini.':'Susun slide dengan teks, gambar, dan grafik dari Chart Library.'}</p></div>
      <button type="button" className="pd-primary" disabled={!entries||!!target} onClick={()=>setDeck(newDeck())}><Plus/> Presentasi baru</button></div>
    {error?<div role="alert" className="pd-error">{error} <button type="button" onClick={back}>Coba lagi</button></div>:!entries||target&&!deck?<p role="status">Memuat presentasi…</p>:<>
      {!!entries.length&&<input placeholder="Cari presentasi…" value={term} onChange={e=>setTerm(e.target.value)}/>}
      {!filtered?.length&&<div className="pd-status"><Presentation size={46}/><strong>{entries.length?'Presentasi tidak ditemukan':'Belum ada presentasi'}</strong>
        {!entries.length&&<p>Pilih “Presentasi baru” untuk membuat slide pertama.</p>}</div>}
      <div className="pd-list">{filtered?.map(entry=><article key={entry.id}>
        <Presentation/><div><strong>{entry.name}</strong><small>{entry.count} slide · v{entry.version} · {new Date(entry.updated).toLocaleString('id-ID')}</small></div>
        <button type="button" onClick={()=>setTarget({ref:entry,play:false})}>Edit</button>
        <button type="button" onClick={()=>setTarget({ref:entry,play:true})}><Play/> Presentasikan</button>
        {attach&&<button type="button" className="pd-primary" onClick={()=>attach({id:entry.id,name:entry.name,version:entry.version})}>Gunakan</button>}
      </article>)}</div>
    </>}
    {deck&&target?.play&&<Player deck={deck} close={back}/>}
  </div>;
}

export function DeckLink({value,change}:{value?:DeckRef;change:(v?:DeckRef)=>void}){
  const [open,setOpen]=useState(false);
  const [dirty,setDirty]=useState(false);
  return <div className="pd-link"><strong>Presentation Designer</strong>
    <p>{value?value.name+' · v'+value.version:'Pilih presentasi dari Workspace atau buat slide baru.'}</p>
    <small>Setelah meeting disimpan, anggota Project Management dapat melihat versi slide ini. Grafik mengikuti akses masing-masing.</small>
    <div className="pd-row"><button type="button" onClick={()=>setOpen(true)}><Presentation/>{value?'Ganti presentasi':'Pilih atau buat presentasi'}</button>
      {value&&<button type="button" onClick={()=>change()}>Lepas</button>}</div>
    {open&&<Modal title="Materi meeting" close={async ()=>{if(!dirty||await coreConfirm('Buang perubahan yang belum tersimpan?'))setOpen(false)}}>
      <PresentationDesigner dirty={setDirty} attach={ref=>{change(ref);setOpen(false)}}/>
    </Modal>}
  </div>;
}
