import { coreConfirm } from '../components/coreDialog';
import { ImpactDialog } from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
import { UniverseInspector } from '../design-system/components/universe';
import './pipeline-inspector-deck.css';
import StudioRunStatus, { useStudioRuns } from './StudioRunStatus';
import { loadDatasetCatalog } from './datasetCatalog';
import type { CatalogDataset } from './datasetCatalog';
import { activeRun, currentRun, trackStudioRun, runTime } from './studioRunState';
import { useEffect, useRef, useState } from 'react';
import { batchReadiness, nativeBatchReadiness, nativePipelineRuntime, pipelineApi, pipelineMessage, pipelineUuid } from './pipelineMetadata';
import type { PipelineDocument } from './pipelineMetadata';
import type { PipelineCatalog, PipelineProvider } from './pipelineClient';
type Summary = { pipeline_id:string; pipeline_name:string; version:number; updated_at?:string; provider?:PipelineProvider; owner_name?:string; status?:string; object_status?:string };
type Saved = Summary & { document:PipelineDocument };
function PipelineMark(){return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="3" width="9" height="8" rx="2"/><rect x="20" y="3" width="9" height="8" rx="2"/><rect x="11" y="21" width="10" height="8" rx="2"/><path d="M7.5 11v5h17v-5M16 16v5"/></svg>}
function updated(value?:string) {
  if (!value) return '—';
  const date=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value:value+'Z');
  return Number.isNaN(date.getTime()) ? '—':date.toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short'});
}
// Compare persisted editor configuration, not the graph compiled from asynchronously loaded columns.
// JSONB may reorder object keys; preserve array order (including transform and mapping order).
function pipelineEditSignature(name:string, document:PipelineDocument):string {
  return JSON.stringify({name, nodes:document.nodes, edges:document.edges}, (_key,value) => {
    if (value && typeof value==='object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
    }
    return value;
  });
}
export default function PipelinePersistence({ document, editing, onEditingChange, editMode, onEditModeChange, onBusyChange, onNew, onLoad, initialPipelineId, onSaved, previewOnly=false, previewOnlyReason, showEmbeddedRunStatus=true, onCanvasRunStatus }: {
  onCanvasRunStatus?: (run: {status: string; runId: string}) => void;
  showEmbeddedRunStatus?:boolean;previewOnly?:boolean;previewOnlyReason?:string;document:PipelineDocument;editing:boolean;onEditingChange:(value:boolean)=>void;editMode:boolean;onEditModeChange:(value:boolean)=>void;onBusyChange:(value:boolean)=>void;onNew:()=>void;onLoad:(value:PipelineDocument)=>void;initialPipelineId?:string;onSaved?:(id:string)=>void;
}) {
  const draftTrial = import.meta.env.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS === 'YES_LOCAL_ONLY';
  const [name,setName]=useState('Pipeline baru'),[id,setId]=useState(''),[version,setVersion]=useState(0),[saved,setSaved]=useState('');
  const [review,setReview]=useState(false);
  const [provider,setProvider]=useState<PipelineProvider>();
  const savedDocument=useRef<PipelineDocument|null>(null);
  const savedName=useRef('');
  const [items,setItems]=useState<Summary[]>([]),[ready,setReady]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[query,setQuery]=useState(''),[opened,setOpened]=useState(false);
  const [catalogNotice,setCatalogNotice]=useState('');
  const [runNotice,setRunNotice]=useState('');
  useEffect(()=>{if(!runNotice)return;const timer=window.setTimeout(()=>setRunNotice(''),3500);return ()=>window.clearTimeout(timer);},[runNotice]);
  const runState=useStudioRuns('pipeline', !draftTrial || nativePipelineRuntime);
  const running=activeRun(currentRun(runState.jobs,'pipeline',id));
  const displayedRun = currentRun(runState.jobs.filter(job => job.version === version),'pipeline',id);
  const canvasRunStatus = editing && !editMode && id
    ? runState.error ? 'UNAVAILABLE' : displayedRun?.status ?? '' : '';
  const canvasRunId = canvasRunStatus && displayedRun?.provider !== 'snapshot' ? displayedRun?.run_id ?? '' : '';
  useEffect(() => onCanvasRunStatus?.({ status: canvasRunStatus, runId: canvasRunId }), [canvasRunStatus, canvasRunId, onCanvasRunStatus]);
  const request=useRef<{ key:string; id:string } | null>(null);
  const loadRequest=useRef<AbortController | null>(null);
  const [loadingDocument,setLoadingDocument]=useState(Boolean(initialPipelineId));
  const [metadataError,setMetadataError]=useState('');
  const signature=pipelineEditSignature(name,document),dirty=signature!==saved,reason=previewOnly ? (previewOnlyReason || 'Input Parquet: preview tersedia, Save/Run belum diaktifkan.') : batchReadiness(!editMode && savedDocument.current ? savedDocument.current : document)||nativeBatchReadiness(!editMode && savedDocument.current ? savedDocument.current : document);
  const legacyTrial=draftTrial && (provider==='legacy' || provider==='snapshot');
  // An unchanged existing pipeline can leave edit mode without a metadata write.
  const unchangedExisting=Boolean(id && savedDocument.current && !dirty);
  const saveBlockReason=busy ? 'Sedang memproses pipeline.' : unchangedExisting ? '' : !ready ? 'Layanan metadata pipeline belum siap.' : !name.trim() ? 'Nama pipeline wajib diisi.' : legacyTrial ? 'Pipeline lama read-only. Gunakan Simpan sebagai baru.' : previewOnly ? (previewOnlyReason || 'Dataset terpilih masih Preview only; eksekusi belum didukung.') : '';

  useEffect(()=>{onBusyChange(busy || loadingDocument);},[busy,loadingDocument,onBusyChange]);
  useEffect(()=>{
    if(!editing || !editMode || !dirty) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[editing,editMode,dirty]);
  useEffect(() => {
    const controller=new AbortController();
    pipelineApi<{metadata_ready:boolean}>('/status',undefined,controller.signal).then(async status => {
      if (!status.metadata_ready) throw Error('PIPELINE_SCHEMA_REQUIRED');
      const list=await pipelineApi<PipelineCatalog<Summary>>('',undefined,controller.signal);
      if (!controller.signal.aborted) {setItems(list);setCatalogNotice((list.notices||[]).join(' '));setReady(true);setMetadataError('');}
    }).catch(error => {if (!controller.signal.aborted) {setReady(false);setMetadataError(pipelineMessage(error));}})
      .finally(()=>{if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  },[attempt]);
  useEffect(()=>{
    if(initialPipelineId) void load(initialPipelineId);
    return () => loadRequest.current?.abort();
  },[initialPipelineId]);
  function refresh() {setLoading(true);setAttempt(value=>value+1);}
  async function canReplace() {return !editMode || !dirty || await coreConfirm('Ganti perubahan yang belum disimpan?');}
  function restoreSaved() {
    if (savedDocument.current) {
      onLoad(structuredClone(savedDocument.current));setName(savedName.current);onEditModeChange(false);
    } else {
      onNew();setName('Pipeline baru');setOpened(false);setSaved('');onEditModeChange(false);onEditingChange(false);
    }
    setError('');setMessage('');
  }
  async function cancelEdit() {
    if (busy || !await canReplace()) return;
    restoreSaved();
  }
  async function back() {
    if (busy || !await canReplace()) return;
    if (editMode) restoreSaved();
    onEditingChange(false);setMessage('');refresh();
  }
  async function create() {
    if (!await canReplace()) return;
    setName('Pipeline baru');setId('');setVersion(0);setProvider(undefined);setSaved('');setMessage('');setOpened(true);request.current=null;
    savedDocument.current=null;savedName.current='';onNew();onEditModeChange(true);onEditingChange(true);
  }
  async function save(asNew=false,reviewed=false) {
    if (!editMode || busy) return;
    if (!asNew && unchangedExisting) {
      restoreSaved();setMessage('Tidak ada perubahan. Versi tetap.');return;
    }
    if (previewOnly || (!asNew && legacyTrial) || !ready || !name.trim()) return;
    if(lineageEnabled&&id&&draftTrial&&!asNew&&!reviewed&&savedDocument.current){
      const changed=(d:PipelineDocument)=>JSON.stringify([d.nodes.map(n=>[n.id,n.data]),d.edges]);
      if(changed(document)!==changed(savedDocument.current)){setReview(true);return}
    }
    setBusy(true);setError('');setMessage('');
    const copyOfImported=asNew && provider==='snapshot';
    const definition=copyOfImported ? {...document,graph:null} : document;
    const snapshot=pipelineEditSignature(name,definition);
    try {
      const result=await pipelineApi<Summary>('',{name,document:definition,pipeline_id:asNew ? null:id ? pipelineUuid(id):null,expected_version:asNew ? 0:version});
      setId(pipelineUuid(result.pipeline_id));setVersion(result.version);setProvider(result.provider);setSaved(snapshot);setMessage(`Versi ${result.version} tersimpan.`);
      savedDocument.current=structuredClone(definition);savedName.current=name;onLoad(structuredClone(definition));onEditModeChange(false);
      setItems(previous => [result,...previous.filter(item => item.pipeline_id!==result.pipeline_id)]);onSaved?.(pipelineUuid(result.pipeline_id));
    } catch (error) {setError(pipelineMessage(error));} finally {setBusy(false);}
  }
  async function load(value:string) {
    if (!value || !await canReplace()) return;
    const controller=new AbortController();
    loadRequest.current?.abort();loadRequest.current=controller;
    setLoadingDocument(true);setBusy(true);setError('');setMessage('');
    try {
      const result=await pipelineApi<Saved>('/'+pipelineUuid(value),undefined,controller.signal);
      if (controller.signal.aborted) return;
      onLoad(result.document);setName(result.pipeline_name);setId(pipelineUuid(result.pipeline_id));setVersion(result.version);setProvider(result.provider);setOpened(true);
      savedDocument.current=structuredClone(result.document);savedName.current=result.pipeline_name;setSaved(pipelineEditSignature(result.pipeline_name,result.document));onEditModeChange(false);onEditingChange(true);
    } catch (error) {if (!controller.signal.aborted) setError(pipelineMessage(error));}
    finally {if (!controller.signal.aborted) {setLoadingDocument(false);setBusy(false);}}
  }
  async function run() {
    if (editMode || previewOnly) return;
    if(running || busy || !id || !ready || !!reason || legacyTrial || (draftTrial && !nativePipelineRuntime))return;
    setBusy(true);setError('');setMessage('');
    let runId:string;
    try {runId=pipelineUuid(id);} catch(error) {setError(pipelineMessage(error));setBusy(false);return;}
    const key=runId+':'+version;
    if (request.current?.key!==key) request.current={key,id:crypto.randomUUID()};
    try {
      const accepted=await pipelineApi<{run_id:string;status:string}>('/'+runId+'/runs',{version,request_id:request.current!.id});
      trackStudioRun('pipeline',{...accepted,pipeline_id:runId,version});
      setRunNotice('Job diterima.');request.current=null;
    } catch (error) {setError(pipelineMessage(error));} finally {setBusy(false);}
  }
  const [selectedId,setSelectedId]=useState('');
  const filtered=items.filter(item=>item.pipeline_name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected=filtered.find(item=>item.pipeline_id===selectedId) ?? filtered[0];
  const [outputs,setOutputs]=useState<CatalogDataset[] | null>(null);
  const [outputNotice,setOutputNotice]=useState('');
  useEffect(()=>{
    if(editing) return;
    const controller=new AbortController();
    setOutputs(null);setOutputNotice('');
    loadDatasetCatalog(controller.signal,true).then(result=>{
      if(controller.signal.aborted)return;
      setOutputs(result.items.filter(item=>item.origin_type==='NATIVE_ETL_PIPELINE'||item.origin_type==='ETL_PIPELINE'));
      setOutputNotice(result.notices.join(' '));
    }).catch(()=>{if(!controller.signal.aborted)setOutputNotice('Metadata output belum dapat dimuat.');});
    return ()=>controller.abort();
  },[editing,attempt]);
  const visibleOutputs=outputs?.filter(item=>item.pipeline_id?.toLowerCase()===selected?.pipeline_id.toLowerCase()) ?? [];
  const outputKnown=outputs!==null&&!outputNotice;
  const rowTotal=outputKnown&&visibleOutputs.every(item=>typeof item.row_count==='number'&&Number.isFinite(item.row_count))
    ? visibleOutputs.reduce((sum,item)=>sum+(item.row_count??0),0) : null;
  const lastRun=runState.error ? undefined : runState.jobs.filter(job=>job.pipeline_id?.toLowerCase()===selected?.pipeline_id.toLowerCase()).sort((a,b)=>runTime(b.created_at)-runTime(a.created_at))[0];
  const formatRows=(value?:number|null)=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString('id-ID'):'—';

  return <section className={`pipeline-persistence ${editing ? 'is-editing':'is-catalog'}`} aria-label={editing ? 'Pengaturan pipeline':'Daftar pipeline'}>
    {review&&<ImpactDialog root={{kind:'pipeline',id,name}} onClose={()=>setReview(false)}
      onSave={()=>{setReview(false);void save(false,true)}}/>}
    {loadingDocument ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat DataFlow…</strong><span>Mengambil konfigurasi pipeline tersimpan.</span></div> : editing ? <div className="pipeline-editor-bar">
      <button type="button" className="pipeline-back" disabled={busy} onClick={back}>← Daftar pipeline</button>
      <label className="pipeline-name-field"><span className="connections-sr-only">Nama pipeline</span><input aria-label="Nama pipeline" value={name} maxLength={150} readOnly={!editMode || busy} onChange={event=>setName(event.target.value)} /></label>
      <span className="pipeline-version">{version ? `v${version}`:'Baru'}<span className={editMode && dirty ? 'is-dirty':''}>{editMode ? (dirty ? 'Edit · Belum disimpan':'Edit · Tersimpan'):'View · Tersimpan'}</span></span>
      <div className="pipeline-editor-actions">{editMode ? <><button type="button" disabled={busy} onClick={cancelEdit}>Batal</button><button type="button" className="pipeline-save" disabled={Boolean(saveBlockReason)} title={saveBlockReason || (unchangedExisting ? 'Kembali ke View Mode tanpa membuat versi baru' : 'Simpan perubahan pipeline')} onClick={()=>void save()}>Simpan</button></> : <><button type="button" disabled={busy || running || !id} onClick={()=>onEditModeChange(true)}>✎ Edit</button>
      <button type="button" className="pipeline-run" disabled={legacyTrial || (draftTrial && !nativePipelineRuntime) || !ready || busy || running || !id || !!reason} title={legacyTrial ? 'Pipeline lama hanya dapat dilihat dalam mode percobaan ini.' : draftTrial && !nativePipelineRuntime ? 'Eksekusi pipeline native belum tersedia' : reason || 'Jalankan versi tersimpan'} onClick={()=>void run()}>{running?'Proses sedang berjalan':'Jalankan'}</button></>}
      <details className="pipeline-more"><summary aria-label="Tindakan pipeline lainnya">•••</summary><div><button type="button" disabled={!editMode || previewOnly || !ready || busy || !name.trim()} onClick={()=>void save(true)}>Simpan sebagai baru</button><button type="button" disabled={!ready || busy || !id} onClick={()=>void load(id)}>Muat ulang versi tersimpan</button></div></details></div>
    </div> : <>
      <div className="pipeline-catalog-toolbar"><label className="pipeline-search"><span aria-hidden="true">⌕</span><input aria-label="Cari pipeline" placeholder="Cari pipeline…" value={query} onChange={event=>setQuery(event.target.value)} /></label><div>{opened && <button type="button" disabled={busy} onClick={()=>onEditingChange(true)}>{editMode ? 'Lanjutkan rancangan':'Buka pipeline'}</button>}<button type="button" disabled={busy || loading} onClick={refresh}>Perbarui</button><button type="button" className="pipeline-run" disabled={busy} onClick={create}>＋ Pipeline baru</button></div></div>
      <div className="pipeline-inspector-layout">      <div className="pipeline-table-wrap"><table className="pipeline-table"><thead><tr><th scope="col">Nama pipeline</th><th scope="col">Versi</th><th scope="col">Terakhir diperbarui</th><th scope="col"><span className="connections-sr-only">Tindakan</span></th></tr></thead><tbody>
        {loading ? <tr><td colSpan={4}><div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat pipeline…</strong><span>Mengambil daftar pipeline tersimpan.</span></div></td></tr>:filtered.map(item=><tr key={item.pipeline_id} className={selected?.pipeline_id===item.pipeline_id ? "pipeline-inspector-selected" : undefined} onClick={()=>setSelectedId(item.pipeline_id)}><td><button className="pipeline-table-name" disabled={busy} onClick={()=>setSelectedId(item.pipeline_id)} aria-pressed={selected?.pipeline_id===item.pipeline_id}><span className="pipeline-inspector-list-mark" aria-hidden="true"><PipelineMark /></span>{item.pipeline_name}</button></td><td><span className="pipeline-version-tag">v{item.version}</span></td><td className="pipeline-table-date">{updated(item.updated_at)}</td><td className="pipeline-table-actions"><button type="button" disabled={busy} onClick={()=>void load(item.pipeline_id)} aria-label={`Buka ${item.pipeline_name}`}>Buka ↗</button></td></tr>)}
        {!loading && !filtered.length && !error && !metadataError && <tr><td colSpan={4} className="pipeline-table-empty">{query ? 'Pipeline tidak ditemukan.':'Belum ada pipeline tersimpan.'}</td></tr>}
      </tbody></table></div>
        <UniverseInspector className="pipeline-inspector-panel" aria-label="Pipeline inspector">
          {selected && !loading ? <div className="pipeline-inspector-deck">
            <div className="pipeline-inspector-body">
              <div className="pipeline-inspector-kicker">DATA INTELLIGENCE / INSPECTOR</div>
              <div className="pipeline-inspector-heading"><div className="pipeline-inspector-name"><h2>{selected.pipeline_name}</h2><small>ETL · Data Pipeline</small></div><span className="pipeline-inspector-mark" aria-hidden="true"><PipelineMark /></span></div>
              <div className="pipeline-inspector-metrics">
                <div><span>VERSION</span><strong className="pipeline-inspector-number">v{selected.version}</strong></div>
                <div><span>LAST RUN STATUS</span><strong className={lastRun?.status==='SUCCEEDED'?'pipeline-inspector-active':undefined}>{lastRun?.status || '—'}</strong></div>
                <div><span>OUTPUT DATASETS</span><strong className="pipeline-inspector-number">{outputKnown?formatRows(visibleOutputs.length):'—'}</strong></div>
                <div><span>OUTPUT ROWS</span><strong className="pipeline-inspector-number">{formatRows(rowTotal)}</strong></div>
              </div>
              <div className="pipeline-inspector-section">PIPELINE INFORMATION</div>
              <dl><dt>Owner</dt><dd>{selected.owner_name || '—'}</dd><dt>Last run</dt><dd>{updated(lastRun?.finished_at || lastRun?.started_at || lastRun?.created_at || undefined)}</dd><dt>Status</dt><dd>{selected.object_status || selected.status || '—'}</dd><dt>Provider</dt><dd>{selected.provider || '—'}</dd><dt>Terakhir diperbarui</dt><dd>{updated(selected.updated_at)}</dd><dt>Pipeline ID</dt><dd>{selected.pipeline_id}</dd></dl>
              <div className="pipeline-inspector-section">OUTPUT DATASETS</div>
              {visibleOutputs.map(item=><div key={item.dataset_id} className="pipeline-inspector-output"><span className="pipeline-inspector-output-mark" aria-hidden="true"><PipelineMark /></span><div><strong>{item.dataset_name}</strong><small>Parquet · {formatRows(item.row_count)} rows{item.version!=null?` · v${item.version}`:''}</small></div></div>)}
              {!visibleOutputs.length&&<p className="pipeline-inspector-note">{outputKnown?'Belum ada output yang dapat diakses.':'Metadata output belum tersedia.'}</p>}
              {outputNotice&&<p className="pipeline-inspector-note" role="status">Daftar output mungkin belum lengkap.</p>}
              {runState.error&&<p className="pipeline-inspector-note">Riwayat eksekusi belum tersedia.</p>}
            </div>
            <div className="pipeline-inspector-dock"><div className="pipeline-inspector-section">PIPELINE DETAILS</div><button className="datasets-action" type="button" disabled={busy} onClick={()=>void load(selected.pipeline_id)}>Buka pipeline ↗</button></div>
          </div> : <div className="pipeline-inspector-body"><div className="pipeline-inspector-kicker">DATA INTELLIGENCE</div><h2>Explore your pipelines</h2><p>Pilih pipeline untuk melihat detail.</p></div>}

        </UniverseInspector></div>
    </>}
    {showEmbeddedRunStatus&&(!draftTrial||nativePipelineRuntime)&&!legacyTrial&&editing&&id&&<StudioRunStatus kind="pipeline" id={id}/>}
    {editing && runNotice && <div className="connection-floating-notifications"><div role="status" className="connection-floating-toast is-success"><span className="connection-toast-symbol" aria-hidden="true">✓</span><div className="connection-toast-copy"><strong>Job diterima</strong><p>Eksekusi masuk antrean. Status diperbarui otomatis.</p></div><button type="button" aria-label="Tutup notifikasi" onClick={()=>setRunNotice('')}>×</button></div></div>}
    {metadataError && <div className="pipeline-feedback is-error" role="alert">{metadataError}<button type="button" disabled={busy || loading} onClick={refresh}>Coba lagi</button></div>}
    {catalogNotice && <p className="pipeline-feedback" role="status">{catalogNotice}</p>}
    {error && <div className="pipeline-feedback is-error" role="alert">{error}<button type="button" disabled={busy || loading} onClick={() => { if (initialPipelineId && !opened) void load(initialPipelineId); else refresh(); }}>Coba lagi</button></div>}
    {message && <p className="pipeline-feedback" role="status">{message}</p>}
    {editing && editMode && saveBlockReason && <p className="pipeline-readiness" role="status">Simpan tidak tersedia: {saveBlockReason}</p>}
    {editing && legacyTrial && <p className="pipeline-readiness">Gunakan Simpan sebagai baru untuk membuat salinan native, lalu pilih ulang dataset sumber yang tersedia.</p>}
    {editing && reason && <p className="pipeline-readiness">{reason}</p>}
  </section>;
}
