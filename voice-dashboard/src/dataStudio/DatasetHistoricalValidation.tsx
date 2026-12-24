import { coreConfirm } from '../components/coreDialog';
import {checkKeyDraft, type KeyDraft} from './DatasetQuality';
import { useEffect, useRef, useState } from 'react';
import './historical-validation.css';
import ForensicWindows from './ForensicWindows';

type Counts = { added?: number; removed?: number; changed?: number };
type Event = { event_id: number; action: string; created_at: string; counts: Counts; audit_id: string | null };
type Policy = { state: 'ready'|'checking'|'pending'|'error'|'setup_queued'|'setup_checking'|'setup_error'; candidate_output_id: string | null; generation: number; can_decide: boolean; keys: string[]; date_column: string; events: Event[] };
type Person = { id:string; name:string };
type Row = { row_index:number; kind: string; old: Record<string,string|null>|null; new: Record<string,string|null>|null; changed_columns: string[] };
type Page = { items: Row[]; offset: number; limit: number; total: number };
type HistoryPage = { items: Event[]; next_before: number | null };
const MAX_IDENTITY_COLUMNS = 8;

function AuditDialog({page, event, busy, onPage, onClose, url, canReview, origin}: {
  page: Page; event?: Event; busy: boolean; onPage: (offset:number,kind?:string)=>void; onClose:()=>void;
  url:string; canReview:boolean; origin:DOMRect|null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reviewed,setReviewed] = useState<number[]>([]);
  const [reviewCount,setReviewCount] = useState(0);
  const [reviewError,setReviewError] = useState('');
  const [saving,setSaving] = useState(false);
  const [filter,setFilter] = useState('all');
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    const to=element.getBoundingClientRect();
    const from=origin && to.width && to.height ? `translate(${origin.left-to.left}px,${origin.top-to.top}px) scale(${origin.width/to.width},${origin.height/to.height})` : 'scale(.96)';
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const timing={duration:467,easing:'cubic-bezier(.22,.72,.2,1)',fill:'both' as const};
      element.animate([{opacity:.55,transformOrigin:'0 0',transform:from},{opacity:1,transformOrigin:'0 0',transform:'translate(0,0) scale(1)'}],timing);
      element.animate([{backgroundColor:'transparent'},{backgroundColor:'rgba(2,12,24,.72)'}],{...timing,pseudoElement:'::backdrop'});
    }
    return () => element.close();
  }, [origin]);
  useEffect(()=>{
    let cancelled=false;
    setReviewError('');
    const offsets=[...new Set(page.items.map(row=>Math.floor(row.row_index/100)*100))];
    if (!offsets.length) offsets.push(0);
    void Promise.all(offsets.map(offset=>request(`${url}/review?offset=${offset}`))).then(results=>{
      if(!cancelled){setReviewed(results.flatMap(data=>data.items));setReviewCount(results[0].total);}
    }).catch(()=>{if(!cancelled)setReviewError('Status review belum dapat dimuat.');});
    return ()=>{cancelled=true;};
  },[url,page]);
  async function mark(index:number,checked:boolean) {
    setSaving(true);setReviewError('');
    try {
      await request(`${url}/review`,{row_index:index,reviewed:checked});
      const data=await request(`${url}/review?offset=${Math.floor(index/100)*100}`);
      setReviewed(current=>checked?[...new Set([...current,index])]:current.filter(item=>item!==index));
      setReviewCount(data.total);
    } catch(e) {setReviewError(e instanceof Error && e.message==='VALIDATION_DECISION_CONFLICT'
      ? 'Kandidat telah berubah. Buka pemeriksaan terbaru untuk melanjutkan.' : `Status review belum dapat disimpan (${e instanceof Error ? e.message : 'UNKNOWN_ERROR'}).`);}
    finally {setSaving(false);}
  }
  function close() {
    const element=dialog.current;
    if(!element || !origin || matchMedia('(prefers-reduced-motion: reduce)').matches){onClose();return;}
    const to=element.getBoundingClientRect();
    const end=`translate(${origin.left-to.left}px,${origin.top-to.top}px) scale(${origin.width/to.width},${origin.height/to.height})`;
    const timing={duration:320,easing:'cubic-bezier(.4,0,.78,.28)',fill:'both' as const};
    const moving=element.animate([{transformOrigin:'0 0',transform:'translate(0,0) scale(1)',opacity:1},{transformOrigin:'0 0',transform:end,opacity:.55}],timing);
    element.animate([{backgroundColor:'rgba(2,12,24,.72)'},{backgroundColor:'transparent'}],{...timing,pseudoElement:'::backdrop'});
    void moving.finished.then(onClose,onClose);
  }
  const counts = event?.counts;
  return <dialog ref={dialog} className="forensics-audit-dialog" aria-label="Rincian perubahan" onCancel={e=>{e.preventDefault();}}>
    <header className="forensics-folder-header"><div className="forensics-folder-tab">
      <span className="forensics-folder-icon" aria-hidden="true">◇</span>
      <h2>Rincian perubahan</h2>
      <button type="button" className="forensics-folder-close" aria-label="Tutup rincian" onClick={close}>×</button>
    </div></header>
    <div className="forensics-audit-body">
      {busy && <div className="studio-loading studio-loading--compact studio-loading--overlay" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat rincian…</strong></div>}
      <div className="forensics-audit-metrics">
        {([
          ['all','Total baris',(counts?.added ?? 0)+(counts?.changed ?? 0)+(counts?.removed ?? 0)],
          ['added','Baru',counts?.added],['changed','Berubah',counts?.changed],['removed','Hilang',counts?.removed],
        ] as const).map(([kind,label,count])=><button type="button" key={kind} data-kind={kind}
          aria-pressed={filter===kind} onClick={()=>{setFilter(kind);onPage(0,kind);}}>
          <span>{label}</span><strong>{count?.toLocaleString('id-ID') ?? '—'}</strong>
        </button>)}
      </div>
      <p>Pilih baris untuk melihat nilai sebelumnya dan terbaru.</p>
      <p>{reviewCount.toLocaleString('id-ID')} dari {((counts?.added ?? 0)+(counts?.changed ?? 0)+(counts?.removed ?? 0)).toLocaleString('id-ID')} baris sudah diperiksa. Tanda review terpisah dari keputusan persetujuan.</p>
      {saving && <span className="forensics-save-status" role="status">Menyimpan review…</span>}
      {reviewError && <p role="alert">{reviewError}</p>}
      {page.items.map(row=><div className="forensics-audit-row" data-reviewed={reviewed.includes(row.row_index) || undefined} key={row.row_index}>
        <details><summary><span className="forensics-row-kind" data-kind={row.kind}>
          {row.kind==='added'?'Ditambahkan':row.kind==='removed'?'Dihapus':'Diubah'}</span>
          {row.changed_columns.length ? ' · '+row.changed_columns.join(', ') : ''}</summary>
        <div className="forensics-compare">{(['old','new'] as const).map(side=><div key={side} data-side={side}><strong>{side==='old'?'Sebelumnya':'Terbaru'}</strong>
          <dl>{row[side] ? Object.entries(row[side]!).map(([key,value])=><div key={key} data-changed={row.changed_columns.includes(key) || undefined}><dt>{key}</dt><dd>{value??'—'}</dd></div>) : <dd>—</dd>}</dl></div>)}</div>
        </details>
        <label className="forensics-review-check" title={reviewed.includes(row.row_index)?'Batalkan tanda review':'Tandai sudah direview'}>
          <input type="checkbox" checked={reviewed.includes(row.row_index)} disabled={!canReview||saving}
            aria-label={`Sudah direview, baris ${row.row_index+1}`} onChange={e=>void mark(row.row_index,e.target.checked)} />
          <span>{reviewed.includes(row.row_index)?'Sudah direview':'Belum direview'}</span>
        </label>
      </div>)}
      {!page.items.length && <p>Tidak ada perubahan untuk kategori ini.</p>}
      <footer><span>{page.total ? page.offset+1 : 0}–{Math.min(page.offset+page.items.length,page.total)} / {page.total}</span>
        <button type="button" className="datasets-action" disabled={busy||page.offset===0} onClick={()=>onPage(Math.max(0,page.offset-page.limit),filter)}>Sebelumnya</button>
        <button type="button" className="datasets-action" disabled={busy||page.offset+page.limit>=page.total} onClick={()=>onPage(page.offset+page.limit,filter)}>Berikutnya</button></footer>
    </div>
  </dialog>;
}

function csrf() { return decodeURIComponent(document.cookie.split('; ').find(v=>v.startsWith('core_csrf='))?.slice('core_csrf='.length) || ''); }
async function request(url:string, body?:unknown) {
  const response=await fetch(url,{method:body?'POST':'GET',credentials:'include',cache:'no-store',
    headers:body?{'Content-Type':'application/json','X-CSRF-Token':csrf()}:{},body:body?JSON.stringify(body):undefined});
  const result=await response.json().catch(()=>({}));
  if(!response.ok || result.success!==true) throw new Error(result.code || 'VALIDATION_SERVICE_UNAVAILABLE');
  return result.data;
}

export default function DatasetHistoricalValidation({datasetId,canConfigure,onChanged,keyDraft}:{keyDraft?:KeyDraft;datasetId:string;canConfigure:boolean;onChanged?:()=>void}) {
  const [policy,setPolicy]=useState<Policy|null>(null), [loading,setLoading]=useState(true), [busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[audit,setAudit]=useState<string|null>(null),[page,setPage]=useState<Page|null>(null);
  const [origin,setOrigin]=useState<DOMRect|null>(null);
  const [configure,setConfigure]=useState(false),[columns,setColumns]=useState<{name:string;type:string}[]>([]),[keys,setKeys]=useState<string[]>([]),[dateColumn,setDateColumn]=useState('');
  const [search,setSearch]=useState(''),[people,setPeople]=useState<Person[]>([]),[reviewer,setReviewer]=useState<Person|null>(null),[grace,setGrace]=useState(0),[searchError,setSearchError]=useState('');
  const [size,setSize]=useState(10),[cursors,setCursors]=useState([0]);
  const [start,setStart]=useState(''),[end,setEnd]=useState('');
  const [range,setRange]=useState({start:'',end:''});
  const invalidRange=!!start&&!!end&&start>end;
  const [history,setHistory]=useState<Event[]>([]),[nextBefore,setNextBefore]=useState<number|null>(null),[historyBusy,setHistoryBusy]=useState(false),[historyError,setHistoryError]=useState('');
  const [prefill,setPrefill]=useState<'waiting'|'applied'|'stale'|'off'>(keyDraft?'waiting':'off');
  const canSetup=canConfigure&&(!policy||policy.state==='setup_error');
  const [refreshing,setRefreshing]=useState(false);
  const refreshInFlight=useRef(false);
  const url=`/voice-api/api/studio/historical-validation/${encodeURIComponent(datasetId)}`;
  async function reload(manual=false) {
    if(refreshInFlight.current)return;
    refreshInFlight.current=true;
    if(manual)setRefreshing(true);
    try {setPolicy(await request(url));if(manual)setError('');} catch(e) {setError(e instanceof Error?e.message:'VALIDATION_SERVICE_UNAVAILABLE');}
    finally {refreshInFlight.current=false;setLoading(false);if(manual)setRefreshing(false);}
  }
  useEffect(()=>{void reload();},[url]);
  useEffect(()=>{
    const active=policy?.state==='setup_queued'||policy?.state==='setup_checking'||policy?.state==='checking';
    const timer=window.setInterval(()=>{if(document.visibilityState==='visible') void reload();},active?5000:60000);
    return ()=>window.clearInterval(timer);
  },[url,policy?.state]);
  useEffect(()=>{
    if(!policy || policy.state.startsWith('setup_')) return;
    let cancelled=false;
    const params=new URLSearchParams({size:String(size),before:String(cursors[cursors.length-1])});
    if(range.start)params.set('start',range.start);
    if(range.end)params.set('end',range.end);
    setHistoryBusy(true);setHistoryError('');setHistory([]);setNextBefore(null);
    void request(`${url}/history?${params}`).then((data:HistoryPage)=>{
      if(!cancelled){setHistory(data.items);setNextBefore(data.next_before);}
    }).catch(()=>{if(!cancelled)setHistoryError('Riwayat belum dapat dimuat.');})
      .finally(()=>{if(!cancelled)setHistoryBusy(false);});
    return ()=>{cancelled=true;};
  },[url,policy?.generation,policy?.state,size,range,cursors]);
  useEffect(()=>{
    if(prefill!=='waiting'||!keyDraft||keyDraft.id!==datasetId||loading||error||!canSetup)return;
    let cancelled=false;
    void checkKeyDraft(keyDraft).then(fields=>{
      if(cancelled)return;
      setColumns(fields);
      setKeys(keyDraft.keys);
      setDateColumn(keyDraft.date);
      setPrefill('applied');
      setConfigure(true);
    }).catch(()=>{if(!cancelled)setPrefill('stale')});
    return ()=>{cancelled=true};
  },[keyDraft,datasetId,prefill,loading,error,canSetup]);
  useEffect(()=>{
    if(!configure||prefill==='applied')return;
    void request(`/voice-api/api/studio/native-connections/stored-datasets/${encodeURIComponent(datasetId)}/preview?page=1`).then(data=>setColumns(Array.isArray(data?.columns)?data.columns:[])).catch(()=>setError('VALIDATION_BASELINE_UNAVAILABLE'));
  },[configure,datasetId,prefill]);
  useEffect(()=>{
    if(!configure||search.trim().length<2){setPeople([]);return;}
    const timer=window.setTimeout(()=>{setSearchError('');void request(`/voice-api/api/studio/native-connections/sharing/DATASET/${encodeURIComponent(datasetId)}?principal_type=USER&search=${encodeURIComponent(search.trim())}`).then(data=>setPeople(Array.isArray(data)?data:[])).catch(()=>{setPeople([]);setSearchError('Pencarian PIC lain belum tersedia.');});},250);
    return ()=>window.clearTimeout(timer);
  },[configure,datasetId,search]);
  async function prepare() {
    if(!canSetup||!keys.length||keys.length>MAX_IDENTITY_COLUMNS||!dateColumn||!reviewer||busy)return;
    setBusy(true);setError('');
    try {
      if(prefill==='applied'&&keyDraft){
        try {await checkKeyDraft(keyDraft)}
        catch {setConfigure(false);setPrefill('stale');setKeys([]);setDateColumn('');return}
        if(keyDraft.incremental&&(JSON.stringify(keys)!==JSON.stringify(keyDraft.keys)||dateColumn!==keyDraft.date))return;
      }
      await request(`${url}/prepare`,{keys,date_column:dateColumn,grace_days:grace,reviewer_user_id:reviewer.id});setConfigure(false);await reload();onChanged?.();}
    catch(e){setError(e instanceof Error?e.message:'VALIDATION_SERVICE_UNAVAILABLE');}
    finally{setBusy(false);}
  }
  async function detail(id:string,offset=0,kind='all') {if (!audit && document.activeElement instanceof HTMLElement) setOrigin(document.activeElement.getBoundingClientRect());setBusy(true);setError('');try {setPage(await request(`${url}/audit/${id}?offset=${offset}&limit=20${kind==='all'?'':`&kind=${kind}`}`));setAudit(id);} catch(e){setError(e instanceof Error?e.message:'VALIDATION_AUDIT_UNAVAILABLE');}finally{setBusy(false);}}
  async function decide(approve:boolean) {
    if(!policy?.candidate_output_id || busy || !await coreConfirm(approve?'Setujui perubahan historis ini untuk digunakan?':'Tolak perubahan historis ini?')) return;
    setBusy(true);setError('');
    try {await request(`${url}/decision`,{candidate_output_id:policy.candidate_output_id,generation:policy.generation,approve});setPage(null);setAudit(null);await reload();onChanged?.();}
    catch(e) {await reload();setError(e instanceof Error?e.message:'VALIDATION_SERVICE_UNAVAILABLE');}
    finally {setBusy(false);}
  }
  const status={ready:'Data disetujui',checking:'Sedang diperiksa',pending:'Menunggu persetujuan PIC',error:'Pemeriksaan gagal',setup_queued:'Pemeriksaan awal dalam antrean',setup_checking:'Memeriksa identitas seluruh baris',setup_error:'Pemeriksaan awal gagal'};
  const labels:Record<string,string>={CHECKING:'Pemeriksaan dimulai',PENDING:'Menunggu persetujuan',AUTO_APPROVED:'Tidak ada perubahan historis',APPROVED:'Disetujui',REJECTED:'Ditolak',ERROR:'Pemeriksaan gagal'};
  const pendingEvent = policy?.state === 'pending' ? policy.events.find(event => event.action === 'PENDING') : undefined;
  const stateTone = policy?.state === 'pending' ? 'attention' : policy?.state === 'error' || policy?.state === 'setup_error' ? 'error' : policy?.state === 'ready' ? 'ready' : 'checking';
  const activelyChecking = policy?.state === 'setup_queued' || policy?.state === 'setup_checking' || policy?.state === 'checking';
  const stateDescription:Record<Policy['state'],string> = {
    ready:'Dataset yang siap digunakan sudah melewati pemeriksaan terakhir.',
    checking:'Data terbaru sedang dibandingkan. Dataset aktif tetap tersedia selama pemeriksaan.',
    pending:'Perubahan historis belum masuk ke data yang digunakan ETL dan chart. PIC perlu memeriksanya.',
    error:'Pemeriksaan belum berhasil. Dataset aktif tetap digunakan; periksa kembali sebelum melanjutkan.',
    setup_queued:'Pemeriksaan identitas baris menunggu giliran. Perlindungan belum aktif.',
    setup_checking:'Identitas baris sedang diperiksa. Perlindungan belum aktif hingga pemeriksaan selesai.',
    setup_error:'Pengaturan belum aktif. Perbaiki identitas atau tanggal dan jalankan pemeriksaan awal kembali.'
  };
  return <section className="dataset-overview-panel historical-validation" aria-label="Data Forensics">
    <h2>Data Forensics</h2><p>Telusuri hasil pemeriksaan dan perubahan data historis.</p>
    {loading && <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat status forensik…</strong></div>}
    {error && <p role="alert">{error==='VALIDATION_DECISION_CONFLICT'?'Data terbaru sudah berubah. Periksa kembali sebelum mengambil keputusan.':error==='VALIDATION_INPUT_INVALID'?'Pengaturan belum valid. Pilih 1–8 kolom identitas, tanggal, dan PIC yang sesuai.':`Validasi belum dapat dibuka (${error}).`}</p>}
    {prefill==='stale'&&canSetup&&<p role="alert">Rekomendasi belum dapat dikonfirmasi untuk data terbaru. Buka kembali Data Health atau atur identitas secara manual.</p>}
    {!loading && !error && !policy && <><p>Validasi historis belum diaktifkan untuk dataset ini.</p>{canConfigure && !configure && <button type="button" className="datasets-action" onClick={()=>{setPrefill('off');setConfigure(true)}}>Atur validasi</button>}</>}
    {busy && !audit && <div className="studio-loading studio-loading--compact studio-loading--overlay" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memproses permintaan…</strong></div>}
    {policy?.state==='setup_error' && canConfigure && !configure && <button type="button" className="datasets-action" onClick={()=>{setPrefill('off');setConfigure(true)}}>Perbaiki pengaturan</button>}
    {configure && canSetup && <div className="historical-setup">
      {prefill==='applied'&&keyDraft&&<p className="historical-policy-meta" role="status">
        <strong>Rekomendasi Data Health · {keyDraft.keys.join(' + ')}</strong><br/>
        {keyDraft.incremental?'Kunci dan tanggal mengikuti refresh bertahap. ':'Pastikan kunci tetap sama saat data dikoreksi. '}
        Konfirmasi kolom tanggal dan pilih PIC. Forensics belum aktif.
      </p>}<h3>Pengaturan pemeriksaan</h3><p>Pilih 1–8 kolom yang bersama-sama mengenali satu baris secara unik dan tetap sama saat data diperbarui, serta tanggal transaksi dan PIC yang memiliki akses. Identitas diperiksa pada seluruh data sebelum validasi aktif.</p>
      <div className="historical-setup-grid"><fieldset className="historical-keys"><legend>Identitas baris <small>{keys.length} / {MAX_IDENTITY_COLUMNS} dipilih</small></legend><div className="historical-key-list">{columns.map(column=><label key={column.name}><input type="checkbox" checked={keys.includes(column.name)} disabled={busy||(prefill==='applied'&&keyDraft?.incremental)||(!keys.includes(column.name)&&keys.length>=MAX_IDENTITY_COLUMNS)} onChange={event=>setKeys(current=>event.target.checked?(current.length<MAX_IDENTITY_COLUMNS?[...current,column.name]:current):current.filter(key=>key!==column.name))}/><span>{column.name}</span></label>)}</div></fieldset>
      <div className="historical-setup-fields"><label>Kolom tanggal <select disabled={busy||(prefill==='applied'&&keyDraft?.incremental)} value={dateColumn} onChange={event=>setDateColumn(event.target.value)}><option value="">Pilih kolom tanggal</option>{columns.filter(column=>/date|timestamp/i.test(column.type)).map(column=><option key={column.name} value={column.name}>{column.name}</option>)}</select></label>
      <label>Jeda hari sebelum menjadi historis <input type="number" min={0} max={3650} value={grace} onChange={event=>setGrace(Number(event.target.value))}/></label>
      <div className="historical-reviewer"><span>PIC pemeriksa</span><button type="button" className="datasets-action" aria-pressed={reviewer?.id==='SELF'} onClick={()=>{setReviewer({id:'SELF',name:'Saya (pemilik dataset)'});setSearch('');}}>Saya (pemilik dataset)</button>
      <label>Cari PIC lain <input value={search} onChange={event=>{setSearch(event.target.value);setReviewer(null);}} placeholder="Cari nama user"/></label>
      {reviewer ? <p className="historical-selected">PIC: {reviewer.name}</p> : people.map(person=><button key={person.id} type="button" className="datasets-action" onClick={()=>{setReviewer(person);setSearch(person.name);}}>{person.name}</button>)}{searchError && <small role="status">{searchError}</small>}</div></div></div>
      <div className="ea-actions"><button type="button" className="datasets-action" onClick={()=>{setConfigure(false);if(prefill==='applied'){setPrefill('off');setKeys([]);setDateColumn('')}}} disabled={busy}>Batal</button><button type="button" className="datasets-action" onClick={()=>void prepare()} disabled={busy||!keys.length||keys.length>MAX_IDENTITY_COLUMNS||!dateColumn||!reviewer||!Number.isInteger(grace)||grace<0||grace>3650}>Periksa dan aktifkan</button></div>
    </div>}
     {policy && <><details className="fh-fold" key={policy.state} open={policy.state==='pending'||stateTone==='error'}>
      <summary>Status dataset <span data-tone={stateTone}>{status[policy.state]}</span></summary>
      <div className={`historical-status historical-status--${stateTone}`} role={policy.state==='pending'||policy.state==='error'?'alert':'status'}>
      <div className="historical-status-icon" aria-hidden="true">{activelyChecking?<span className="historical-status-spinner"/>:stateTone==='ready'?'✓':'!'}</div>
      <div><span className="historical-eyebrow">STATUS DATASET</span><h3>{status[policy.state]}</h3><p>{stateDescription[policy.state]}</p>
        {activelyChecking && <div className="historical-progress"><div className="historical-progress-track" role="progressbar" aria-label={status[policy.state]}><span/></div><small>Status diperbarui otomatis setiap 5 detik saat halaman terbuka.</small></div>}
      </div>
      <button type="button" className="datasets-action" disabled={busy||refreshing} onClick={()=>void reload(true)}>{refreshing?'Memuat…':'Muat ulang'}</button>
    </div>
    {pendingEvent && <div className="historical-impact" aria-label="Perubahan historis yang ditahan">
      <div><span>BARIS BARU</span><strong>{(pendingEvent.counts?.added||0).toLocaleString('id-ID')}</strong><small>pada periode historis</small></div>
      <div><span>BERUBAH</span><strong>{(pendingEvent.counts?.changed||0).toLocaleString('id-ID')}</strong><small>menunggu pemeriksaan</small></div>
      <div><span>HILANG</span><strong>{(pendingEvent.counts?.removed||0).toLocaleString('id-ID')}</strong><small>dari sumber terbaru</small></div>
      <div className="historical-impact-action"><span>DATA AKTIF</span><strong>Historis terlindungi</strong><small>Perubahan di atas belum diterapkan</small>{pendingEvent.audit_id && <button type="button" className="datasets-action" disabled={busy} onClick={()=>void detail(pendingEvent.audit_id!)}>Periksa rincian</button>}</div>
    </div>}
    <div className="forensics-decision"><p className="historical-policy-meta">Tanggal historis: <strong>{policy.date_column}</strong> <span>·</span> Identitas baris: <strong>{policy.keys.join(', ')}</strong></p>
    {policy.state==='pending' && <p className="historical-note">Data terbaru di luar periode historis dapat digunakan setelah pemeriksaan. Kandidat berikutnya dibandingkan lagi dengan data yang aktif, sehingga perubahan yang belum disetujui tidak menumpuk sebagai antrean keputusan.</p>}
      {policy.state==='pending' && policy.can_decide && <div className="ea-actions"><button type="button" className="datasets-action" disabled={busy} onClick={()=>void decide(false)}>Tolak perubahan</button><button type="button" className="datasets-action" disabled={busy} onClick={()=>void decide(true)}>Setujui perubahan</button></div>}
      {policy.state==='pending' && !policy.can_decide && <p className="historical-note">Keputusan tersedia bagi PIC pemeriksa yang ditunjuk.</p>}
    </div></details>
      {import.meta.env.VITE_STUDIO_FORENSIC_WINDOWS==='YES_LOCAL_ONLY' && !policy.state.startsWith('setup_') &&
        <ForensicWindows url={url+'/windows'} generation={policy.generation} load={request} refresh={()=>{void reload();onChanged?.();}}/>}
      <div className="forensics-history-heading"><h3>Riwayat pemeriksaan</h3>
        <p>{range.start||range.end?`Periode aktivitas · ${range.start||'Awal'} – ${range.end||'Terakhir'} · WIB`:'Aktivitas terbaru · WIB'}</p>
      </div>
      <div className="fh-tools">
        <label>Baris per halaman<select value={size} onChange={e=>{setSize(Number(e.target.value));setCursors([0])}}>
          {[10,25,50].map(n=><option key={n}>{n}</option>)}</select></label>
        <label>Dari tanggal<input type="date" value={start} onChange={e=>setStart(e.target.value)}/></label>
        <label>Sampai tanggal<input type="date" value={end} onChange={e=>setEnd(e.target.value)}/></label>
        <button type="button" className="datasets-action" disabled={invalidRange||historyBusy} onClick={()=>{setRange({start,end});setCursors([0])}}>Cari periode</button>
        <button type="button" className="datasets-action" onClick={()=>{setStart('');setEnd('');setRange({start:'',end:''});setCursors([0])}}>Terbaru</button>
      </div>
      {invalidRange&&<p role="alert">Tanggal akhir harus sama atau setelah tanggal awal.</p>}
      {historyError && <p role="alert">{historyError}</p>}
      {!historyBusy && !history.length && !historyError && <p>Belum ada riwayat pemeriksaan.</p>}
      {!!history.length && <div className="forensics-history-table"><table><thead><tr><th>Waktu · WIB</th><th>Status</th><th>Baru</th><th>Berubah</th><th>Hilang</th><th>Aksi</th></tr></thead><tbody>
        {history.map(event=><tr key={event.event_id}><td><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'medium'})}</time></td>
          <td><span className="forensics-event-status" data-action={event.action}>{labels[event.action]||event.action}</span></td>
          {(['added','changed','removed'] as const).map(key=><td key={key}>{event.counts?.[key]?.toLocaleString('id-ID') ?? '—'}</td>)}
          <td>{event.audit_id && <button type="button" className="datasets-action" disabled={busy} onClick={()=>void detail(event.audit_id!)}>Lihat rincian</button>}</td></tr>)}
      </tbody></table></div>}
      {historyBusy && <div className="studio-loading studio-loading--compact" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat riwayat…</strong></div>}
      <nav className="fh-pages" aria-label="Halaman riwayat">
        <button type="button" className="datasets-action" disabled={historyBusy||cursors.length===1} onClick={()=>setCursors(cursors.slice(0,-1))}>← Sebelumnya</button>
        <span aria-live="polite">Halaman {cursors.length}</span>
        <button type="button" className="datasets-action" disabled={historyBusy||nextBefore===null} onClick={()=>nextBefore!==null&&setCursors([...cursors,nextBefore])}>Berikutnya →</button>
      </nav>
      {page && audit && <AuditDialog page={page} event={history.find(item=>item.audit_id===audit) ?? policy.events.find(item=>item.audit_id===audit)}
        busy={busy} origin={origin} url={`${url}/audit/${audit}`} canReview={!!policy.can_decide && policy.state==='pending' && pendingEvent?.audit_id===audit} onPage={(offset,kind)=>void detail(audit,offset,kind)} onClose={()=>{setPage(null);setAudit(null);}} />}
    </>}
  </section>;
}
