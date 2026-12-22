import { useStudioTabTransition } from './useStudioTabTransition';
import StudioRunStatus, { useStudioRuns } from './StudioRunStatus';
import { activeRun, currentRun, trackStudioRun } from './studioRunState';
import OwnershipGrid from './OwnershipGrid';
import './ownership-all-modules.css';
import OwnershipPicker from './OwnershipPicker';
import NativeObjectSharing from './NativeObjectSharing';
import './datasets-ownership-compact.css';
import { UniverseHeader, UniverseTabs, UniverseCatalogHeader, UniverseCatalogSplit, UniverseCatalogEntry, UniverseCatalogInspector } from '../design-system/components/universe';
import { useEffect, useMemo, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import LineageImpact from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
import ArchiveConfirmation from './ArchiveConfirmation';
import Pipelines from './Pipelines';
import JobMonitor from './JobMonitor';
import { nativePipelineRuntime, pipelineApi, pipelineMessage, pipelineUuid } from './pipelineMetadata';
import type { PipelineDocument } from './pipelineMetadata';
import { pipelineLifecycleCatalog, setPipelineArchived } from './pipelineClient';
import type { PipelineCatalog, PipelineProvider } from './pipelineClient';
import './Etl-Workspace.css';
import './etl-workspace-inspector-deck.css';
import { loadDatasetCatalog } from './datasetCatalog';
import type { CatalogDataset } from './datasetCatalog';
import Scheduler from './Scheduler';
import type { ScheduleTarget } from './Scheduler';
import SchedulerClockMenu, {useScheduleIndex} from './SchedulerClockMenu';
import { nativeSchedulerTrial } from './schedulerClient';
import CompactCatalogFilters from './CompactCatalogFilters';
import './datasets-scheduler.css';
import './etl-catalog-minimal-actions.css';
import './etl-inspector-compact-footer.css';

type Section = 'overview' | 'canvas' | 'history' | 'lineage';
type SavedPipeline = {pipeline_id:string;pipeline_name:string;version:number;updated_at?:string;provider?:PipelineProvider;owner_name?:string;archived?:boolean;can_archive?:boolean};
type Job = {run_id:string;pipeline_id:string;version:number;status:string;created_at:string;started_at?:string|null;finished_at?:string|null;output_count?:number};
type PipelineDetail = SavedPipeline & {document:PipelineDocument};
const date = (v?:string|null) => v ? new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(v)?v:v+'Z').toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short'}) : '—';
const statuses:Record<string,string> = {SUCCEEDED:'Sukses',FAILED:'Gagal',RUNNING:'Berjalan',QUEUED:'Antrean',CANCELLED:'Dibatalkan'};
function WorkspacePipelineMark(){return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="3" width="9" height="8" rx="2"/><rect x="20" y="3" width="9" height="8" rx="2"/><rect x="11" y="21" width="10" height="8" rx="2"/><path d="M7.5 11v5h17v-5M16 16v5"/></svg>}
const accessDenied=(error:unknown)=>error instanceof Error&&['AUTH_REQUIRED','DATA_STUDIO_FORBIDDEN','PIPELINE_ACCESS_DENIED'].includes(error.message);
const formatRows=(value?:number|null)=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString('id-ID'):'—';
export default function ETLWorkspace({onExplore,onExploreSource,initialSection='overview',onSchedulerDetails,userId}:{onExplore?:(id:string)=>void;onExploreSource?:(id:string,isParquet:boolean)=>void;initialSection?:'overview'|'history'|'lineage'|'pipeline';onSchedulerDetails?:(target:ScheduleTarget)=>void;userId?:string}) {
 const navKey = `studio-etl:${initialSection}`;
 const [restored] = useState(() => readNavigation<{ section?:Section; selectedId?:string; previewId?:string; newCanvas?:boolean }>(navKey,userId));
 const draftTrial = import.meta.env.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS === 'YES_LOCAL_ONLY';
 const [section,setSection] = useState<Section>(() => restored?.section && ['overview','canvas','history','lineage'].includes(restored.section) ? restored.section : initialSection==='pipeline'?'overview':initialSection);
 const { contentRef: tabContentRef, transition: transitionTab } = useStudioTabTransition();
 const changeSection = (next: Section) => { if (next === section) return; const order: Section[] = ['overview','canvas','history','lineage']; transitionTab(() => setSection(next), order.indexOf(next) < order.indexOf(section) ? 'back' : 'forward'); };
 const [items,setItems] = useState<SavedPipeline[]>([]);
 const liveRuns=useStudioRuns('pipeline', !draftTrial || nativePipelineRuntime);
 const jobs=liveRuns.jobs.filter(job=>job.pipeline_id) as Job[];
 const jobsLoaded=liveRuns.checkedAt>0;
 const [selectedId,setSelectedId] = useState(() => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(restored?.selectedId ?? '') ? restored!.selectedId! : '');
 const [previewId,setPreviewId] = useState(restored?.previewId ?? '');
 const [loadedDetail,setDetail] = useState<PipelineDetail|null>(null);
 const detail=loadedDetail?.pipeline_id.toLowerCase()===selectedId.toLowerCase()?loadedDetail:null;
 const [filter,setFilter] = useState('');
 const [statusFilter,setStatusFilter]=useState('');
 const [versionFilter,setVersionFilter]=useState('');
 const [updatedFilter,setUpdatedFilter]=useState('');
 const [lastFilter,setLastFilter]=useState('');
 const [scheduleTarget,setScheduleTarget]=useState<ScheduleTarget|null>(null);
 const [scheduleRevision,setScheduleRevision]=useState(0);
 const {items:schedules}=useScheduleIndex(scheduleRevision, !!onSchedulerDetails);
 const [runBusy,setRunBusy]=useState(false);
 const [runNotice,setRunNotice]=useState('');
 const [archivingId,setArchivingId]=useState('');
 const [archiveTarget,setArchiveTarget]=useState<SavedPipeline|null>(null);
 const [showArchive,setShowArchive]=useState(false);

 const [error,setError] = useState('');
 const [detailError,setDetailError] = useState('');
 const [catalogLoading,setCatalogLoading] = useState(true);
 const [catalogLoaded,setCatalogLoaded] = useState(false);
 const [detailLoading,setDetailLoading] = useState(false);
 const [attempt,setAttempt] = useState(0);
 const [newCanvas,setNewCanvas] = useState(!!restored?.newCanvas);
 useEffect(()=>{writeNavigation(navKey,userId,{section,selectedId,previewId,newCanvas});},[navKey,userId,section,selectedId,previewId,newCanvas]);
 const [canvasOpened,setCanvasOpened] = useState(false);
 useEffect(()=>{ if(section==='canvas') setCanvasOpened(true); },[section]);
 useEffect(()=>{
   const controller = new AbortController();
   setCatalogLoading(true);
   const catalog=draftTrial ? pipelineLifecycleCatalog<SavedPipeline>(controller.signal)
     : pipelineApi<PipelineCatalog<SavedPipeline>>('',undefined,controller.signal);
   catalog.then(pipelines=>{if(!controller.signal.aborted){setItems(pipelines);setCatalogLoaded(true);setError((pipelines.notices||[]).join(' '));}}).catch(error=>{
      if(controller.signal.aborted)return;
      if(accessDenied(error)){setItems([]);setInspectorOutputs(null);}
      setError(pipelineMessage(error));
    })
    .finally(()=>{if(!controller.signal.aborted)setCatalogLoading(false);});
   return ()=>controller.abort();
 },[attempt,draftTrial]);
 useEffect(()=>{
   if (!selectedId) {setDetail(null);setDetailError('');setDetailLoading(false);return;}
   const controller = new AbortController();
   setDetailLoading(true);
   pipelineApi<PipelineDetail>('/'+pipelineUuid(selectedId),undefined,controller.signal)
     .then(d=>{if(!controller.signal.aborted){setDetail(d);setDetailError('');}})
     .catch(error=>{
       if(controller.signal.aborted)return;
       if(accessDenied(error))setDetail(null);
       setDetailError(pipelineMessage(error));
     })
     .finally(()=>{if(!controller.signal.aborted)setDetailLoading(false);});
   return ()=>controller.abort();
 },[selectedId,attempt]);
 const scoped = useMemo(()=>jobs.filter(j=>j.pipeline_id.toLowerCase()===selectedId.toLowerCase()).sort((a,b)=>b.created_at.localeCompare(a.created_at)),[jobs,selectedId]);
 const recent = scoped[0];
 const success = scoped.filter(j=>j.status==='SUCCEEDED').length;
 const failure = scoped.filter(j=>j.status==='FAILED').length;
 const current = items.find(p=>p.pipeline_id===selectedId);
 const selectedJobsLoaded = jobsLoaded && !(draftTrial && current?.provider!=='native');
 const nodes = detail?.document.nodes ?? [];
 const sourceCount = nodes.filter(n=>n.data.label==='Input Dataset'||n.data.label==='Input File'||n.data.label==='Fixed Input').length;
 const stepCount = nodes.filter(n=>!['Input Dataset','Input File','Fixed Input','Output Dataset'].includes(n.data.label)).length;
 const outputCount = nodes.filter(n=>n.data.label==='Output Dataset').length;
 function selectPipeline(p:SavedPipeline){setNewCanvas(false);if(selectedId!==p.pipeline_id){setDetail(null);setDetailError('');setDetailLoading(true);}setSelectedId(p.pipeline_id);setSection('overview');}
 function refresh(){setCatalogLoading(true);if(selectedId)setDetailLoading(true);setAttempt(v=>v+1);}
 const loading = catalogLoading||detailLoading;
 const initialCatalogLoading=catalogLoading&&!catalogLoaded;
 const initialDetailLoading=detailLoading&&!detail;
 const lastJob=(id:string)=>currentRun(jobs,'pipeline',id) as Job|undefined;
 const visibleItems=items.filter(p=>Boolean(p.archived)===showArchive);
 const list = visibleItems.filter(p=>{
   if(!p.pipeline_name.toLowerCase().includes(filter.toLowerCase()))return false;
   if(showArchive)return true;
   const last=lastJob(p.pipeline_id);
   if(draftTrial && p.provider!=='native' && (statusFilter || lastFilter))return false;
   if(statusFilter && (last?.status||'NEVER')!==statusFilter)return false;
   if(versionFilter && String(p.version)!==versionFilter)return false;
   if(updatedFilter && (!p.updated_at||new Date(p.updated_at).getTime()<Date.now()-Number(updatedFilter)*86400000))return false;
   if(lastFilter==='never'&&last)return false;
   if(lastFilter==='ever'&&!last)return false;
   if(lastFilter==='7d'&&(!last||new Date(last.started_at||last.created_at).getTime()<Date.now()-7*86400000))return false;
   return true;
 });
 const filterOptions=[
   {id:'status',label:'Status',value:statusFilter,onChange:setStatusFilter,options:[{value:'SUCCEEDED',label:'Sukses'},{value:'FAILED',label:'Gagal'},{value:'RUNNING',label:'Berjalan'},{value:'QUEUED',label:'Antrean'},{value:'NEVER',label:'Never run'}]},
   {id:'version',label:'Versi',value:versionFilter,onChange:setVersionFilter,options:Array.from(new Set(items.map(p=>String(p.version)))).sort((a,b)=>Number(b)-Number(a)).map(v=>({value:v,label:'v'+v}))},
   {id:'last',label:'Last run',value:lastFilter,onChange:setLastFilter,options:[{value:'ever',label:'Pernah run'},{value:'never',label:'Never run'},{value:'7d',label:'7 hari terakhir'}]},
   {id:'updated',label:'Updated date',value:updatedFilter,onChange:setUpdatedFilter,options:[{value:'7',label:'7 hari terakhir'},{value:'30',label:'30 hari terakhir'}]}
 ];
 const preview = visibleItems.find(p=>p.pipeline_id===previewId);
 const previewRun = preview ? lastJob(preview.pipeline_id) : undefined;
 const [inspectorOutputs,setInspectorOutputs]=useState<CatalogDataset[]|null>(null);
 const [inspectorNotice,setInspectorNotice]=useState(false);
 useEffect(()=>{
   if(selectedId||newCanvas||!previewId)return;
   const controller=new AbortController();
   loadDatasetCatalog(controller.signal,true).then(result=>{
     if(controller.signal.aborted)return;
     setInspectorOutputs(result.items.filter(item=>item.origin_type==='NATIVE_ETL_PIPELINE'||item.origin_type==='ETL_PIPELINE'));
     setInspectorNotice(result.notices.length>0);
   }).catch(error=>{
     if(controller.signal.aborted)return;
     if(accessDenied(error))setInspectorOutputs(null);
     setInspectorNotice(true);
   });
   return ()=>controller.abort();
 },[selectedId,newCanvas,previewId,attempt]);
 const visibleOutputs=inspectorOutputs?.filter(item=>item.pipeline_id?.toLowerCase()===preview?.pipeline_id.toLowerCase())??[];
 const outputKnown=inspectorOutputs!==null&&!inspectorNotice;
 const rowTotal=outputKnown&&visibleOutputs.every(item=>typeof item.row_count==='number'&&Number.isFinite(item.row_count))?visibleOutputs.reduce((sum,item)=>sum+(item.row_count??0),0):null;

 function requestId(){const b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
 async function runPipeline(p:SavedPipeline){if(runBusy||activeRun(lastJob(p.pipeline_id)))return;setRunBusy(true);setRunNotice('');try{const accepted=await pipelineApi<{run_id:string;status:string}>(`/${pipelineUuid(p.pipeline_id)}/runs`,{version:p.version,request_id:requestId()});trackStudioRun('pipeline',{...accepted,pipeline_id:p.pipeline_id,version:p.version});setRunNotice(`Pipeline ${p.pipeline_name} v${p.version} masuk antrean. Status diperbarui otomatis.`);}catch(e){setRunNotice(pipelineMessage(e));}finally{setRunBusy(false);}}

 async function changeArchive(p:SavedPipeline){
   if(archivingId)return;
   const archived=!p.archived;
   setArchivingId(p.pipeline_id);
   setRunNotice('');
   try{
     await setPipelineArchived(p.pipeline_id,p.version,archived);
     setItems(rows=>rows.map(row=>row.pipeline_id===p.pipeline_id?{...row,archived}:row));
     setPreviewId(id=>id===p.pipeline_id?'':id);
     setRunNotice(archived?`Pipeline “${p.pipeline_name}” diarsipkan.`:`Pipeline “${p.pipeline_name}” dipulihkan.`);
     refresh();
   }catch(error){
     setRunNotice(pipelineMessage(error));
   }finally{
     setArchivingId('');
   }
 }

 return <div className="studio-etl-unified studio-etl-detail-page">

   {!selectedId && !newCanvas ? <section className="studio-etl-landing">
     <UniverseCatalogHeader title="ETL & Pipelines" count={initialCatalogLoading ? '—' : visibleItems.length} hint={import.meta.env.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS === 'YES_LOCAL_ONLY' ? "Draft PostgreSQL" : "Katalog pipeline"} actions={<><button type="button" disabled={loading} className="universe-refresh-icon u-dataset-action" onClick={refresh} aria-label="Muat ulang" data-tooltip="Muat ulang">↻</button>{draftTrial&&<button type="button" className="u-dataset-action" aria-pressed={showArchive} onClick={()=>{setShowArchive(value=>!value);setPreviewId('');setFilter('');}}>{showArchive?'Pipeline aktif':'Arsip'}</button>}{!showArchive&&<button type="button" className="u-dataset-action is-primary" onClick={()=>{setNewCanvas(true);setSection('canvas');}}>+ Pipeline baru</button>}</>}/>
     <CompactCatalogFilters query={filter} onQuery={setFilter} placeholder="Cari pipeline…" filters={showArchive?[]:filterOptions}/>
     {error && <p role="alert" className="studio-etl-error">{error}</p>}
     {initialCatalogLoading ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat katalog pipeline…</strong><span>Menunggu daftar pipeline dan riwayat run selesai dimuat.</span></div> : <UniverseCatalogSplit list={list.map(p=>{const last=lastJob(p.pipeline_id);const target:ScheduleTarget={type:'PIPELINE',id:p.pipeline_id,name:p.pipeline_name};return <div key={p.pipeline_id} className="u-dataset-entry-shell u-etl-entry-shell">
       <UniverseCatalogEntry mark={<span className="etl-workspace-list-mark"><WorkspacePipelineMark/></span>} title={p.pipeline_name} subtitle={`Versi ${p.version} · Diperbarui ${date(p.updated_at)}`}
         metadata={[{label:'Last run',value:!jobsLoaded||(draftTrial&&p.provider!=='native')?'—':last?date(last.started_at||last.created_at):'Never run'}, {label:'Next run',value:(()=>{const next=schedules.filter(s=>s.target_type==='PIPELINE'&&s.target_id.toLowerCase()===p.pipeline_id.toLowerCase()&&s.enabled&&s.next_run_at).map(s=>s.next_run_at as string).sort()[0];return next?date(next):'—';})()}]}

         selected={previewId===p.pipeline_id} onClick={()=>setPreviewId(p.pipeline_id)} onDoubleClick={p.archived?undefined:()=>selectPipeline(p)}/>
       {p.provider==='native' ? <div className="studio-ownership-grid-cell"><NativeObjectSharing key={p.pipeline_id} kind="PIPELINE" id={p.pipeline_id} compact fallbackOwner={p.owner_name}/></div> : !draftTrial && <div className="studio-ownership-grid-cell"><OwnershipGrid objectType="PIPELINE" objectId={p.pipeline_id}/></div>}
       {!p.archived&&(!draftTrial||(nativeSchedulerTrial&&p.provider==='native')) && <div className="u-dataset-entry-tools"><SchedulerClockMenu canSchedule={!!onSchedulerDetails} target={target} schedule={schedules.find(s=>s.target_type==='PIPELINE'&&s.target_id.toLowerCase()===p.pipeline_id.toLowerCase())} lastRun={last?(last.started_at||last.created_at):null} disabled={runBusy} runDisabled={activeRun(last)} statusUnavailable={!!liveRuns.error} onRun={()=>runPipeline(p)} onSchedule={()=>setScheduleTarget(target)} onDetails={()=>onSchedulerDetails?.(target)} onChange={()=>setScheduleRevision(v=>v+1)}/></div>}
     </div>})} inspector={<UniverseCatalogInspector emptyHeading="Explore your pipelines" emptyDescription="Pilih pipeline di sebelah kiri untuk melihat ringkasan dan membuka overview, DataFlow, atau riwayat eksekusi.">
       {preview && <div className="etl-workspace-inspector-deck" data-etl-inspector="compact">
         <div className="etl-inspector-compact-header">
           <div className="etl-workspace-inspector-kicker">DATA INTELLIGENCE / INSPECTOR</div>
           <div className="etl-workspace-inspector-heading"><div className="etl-workspace-inspector-name"><h2>{preview.pipeline_name}</h2><small>ETL · Data Pipeline</small></div><span className="etl-workspace-inspector-mark"><WorkspacePipelineMark/></span></div>
         </div>
         <div className="etl-workspace-inspector-body" key={preview.pipeline_id}>
           <div className="etl-workspace-inspector-metrics">
             <div><span>VERSION</span><strong className="etl-workspace-inspector-number">v{preview.version}</strong></div>
             <div><span>LAST RUN STATUS</span><strong>{!jobsLoaded||liveRuns.error||(draftTrial&&preview.provider!=='native')?'—':previewRun?(statuses[previewRun.status]||previewRun.status):'Never run'}</strong></div>
             <div><span>OUTPUT DATASETS</span><strong className="etl-workspace-inspector-number">{outputKnown?formatRows(visibleOutputs.length):'—'}</strong></div>
             <div><span>OUTPUT ROWS</span><strong className="etl-workspace-inspector-number">{formatRows(rowTotal)}</strong></div>
           </div>
           <h3 className="etl-workspace-inspector-section">PIPELINE INFORMATION</h3>
           <dl><dt>Owner</dt><dd>{preview.provider==='native' ? <NativeObjectSharing key={preview.pipeline_id} kind="PIPELINE" id={preview.pipeline_id} compact fallbackOwner={preview.owner_name}/> : preview.owner_name||'—'}</dd><dt>Last updated</dt><dd>{date(preview.updated_at)}</dd></dl>
           <h3 className="etl-workspace-inspector-section">OUTPUT DATASETS</h3>
           {visibleOutputs.map(item=><div key={item.dataset_id} className="etl-workspace-inspector-output"><span className="etl-workspace-inspector-output-mark"><WorkspacePipelineMark/></span><div><strong>{item.dataset_name}</strong><small>Parquet · {formatRows(item.row_count)} rows{item.version!=null?` · v${item.version}`:''}</small></div></div>)}
           {!visibleOutputs.length&&<p className="etl-workspace-inspector-note">{outputKnown?'Belum ada output yang dapat diakses.':'Metadata output belum tersedia.'}</p>}
           {inspectorNotice&&<p className="etl-workspace-inspector-note">Daftar output mungkin belum lengkap.</p>}
         </div>
         <div className="etl-workspace-inspector-dock"><h3 className="etl-workspace-inspector-section">PIPELINE DETAILS</h3><div className={`etl-workspace-inspector-buttons${draftTrial?' etl-inspector-native-actions':''}`}>{preview.archived ? null : draftTrial ? <><button type="button" className="datasets-action datasets-open-explorer" onClick={()=>selectPipeline(preview)}>Buka Pipeline</button>{onSchedulerDetails && <button type="button" className="datasets-action" disabled={!nativeSchedulerTrial||preview.provider!=='native'} title={!nativeSchedulerTrial||preview.provider!=='native'?'Schedule belum tersedia untuk pipeline ini.':undefined} onClick={()=>{if(nativeSchedulerTrial&&preview.provider==='native')setScheduleTarget({type:'PIPELINE',id:preview.pipeline_id,name:preview.pipeline_name});}}>◷ Schedule</button>}</> : <><div className="studio-ownership-inspector"><span>OWNER / ACCESS</span><OwnershipPicker objectType="PIPELINE" objectId={preview.pipeline_id}/></div><button type="button" className="u-dataset-action is-primary" onClick={()=>selectPipeline(preview)}>Buka Pipeline ↗</button><button type="button" className="u-dataset-action is-run" disabled={runBusy||activeRun(previewRun)} onClick={()=>void runPipeline(preview)}>Run now</button>{onSchedulerDetails && <button type="button" className="u-dataset-action" onClick={()=>setScheduleTarget({type:'PIPELINE',id:preview.pipeline_id,name:preview.pipeline_name})}>Edit schedule</button>}</>}{preview.can_archive&&<button type="button" className="datasets-action" disabled={Boolean(archivingId)} aria-haspopup={preview.archived?undefined:"dialog"} onClick={()=>{if(preview.archived)void changeArchive(preview);else setArchiveTarget(preview);}}>{archivingId===preview.pipeline_id?(preview.archived?'Memulihkan…':'Mengarsipkan…'):preview.archived?'Pulihkan':'Arsipkan'}</button>}</div></div>
       </div>}
     </UniverseCatalogInspector>}/>} 
     <div role="status">{runNotice&&<p className="ca-scheduler-message">{runNotice}</p>}</div>
     {!initialCatalogLoading&&!error&&!visibleItems.length&&<p>{showArchive?'Belum ada pipeline di arsip.':'Belum ada pipeline tersimpan. Buat pipeline pertama melalui tombol Pipeline baru.'}</p>}
   </section> : <>
     <UniverseHeader className="studio-etl-detail-header"><button type="button" onClick={()=>{setSelectedId('');setNewCanvas(false);setSection('overview');}}>← Semua pipeline</button><div><span className="studio-etl-kicker">ETL / PIPELINE DETAIL</span><h2>{newCanvas?'Pipeline baru':current?.pipeline_name||detail?.pipeline_name||'Memuat pipeline…'}</h2><small>{newCanvas?'Rancangan baru':`Versi ${detail?.version||current?.version||'—'} · ${selectedId}`}</small></div><div className="ca-scheduler-actions">{!newCanvas&&selectedId&&(current?.provider==='native' ? <NativeObjectSharing key={selectedId} kind="PIPELINE" id={selectedId} compact fallbackOwner={current.owner_name}/> : !draftTrial&&<OwnershipPicker objectType="PIPELINE" objectId={selectedId}/>)}<button type="button" disabled={loading} onClick={refresh} className="universe-refresh-icon" aria-label="Muat ulang" data-tooltip="Muat ulang">↻</button></div></UniverseHeader>
     {(!draftTrial||(nativePipelineRuntime&&current?.provider==='native'))&&!newCanvas&&selectedId&&section!=='history'&&<StudioRunStatus kind="pipeline" id={selectedId} onDetails={draftTrial ? undefined : ()=>setSection('history')}/>}
     <UniverseTabs className="studio-etl-nav" aria-label="Detail pipeline">
      {(draftTrial ? (lineageEnabled&&current?.provider==='native'? (['overview','canvas','lineage'] as const):(['overview','canvas'] as const)) : (['overview','canvas','history','lineage'] as const)).map(tab=><button type="button" key={tab} className={section===tab?'is-active':''} onClick={()=>changeSection(tab)} disabled={newCanvas&&tab!=='canvas'}>{({overview:'Overview',canvas:'DataFlow / Canvas',history:'Runs & History',lineage:'Lineage'})[tab]}</button>)}
     </UniverseTabs>
     <div ref={tabContentRef} className="studio-tab-content">
     {section==='overview'&&!newCanvas&&<section className="studio-etl-overview">
       {error&&<p role="alert" className="studio-etl-error">{error}</p>}
       {detailError&&<p role="alert" className="studio-etl-error">{detailError}</p>}
       {initialDetailLoading ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>Memuat overview pipeline…</strong><span>Menunggu katalog, riwayat run, dan detail pipeline selesai dimuat.</span></div> : <>
       <div className="studio-etl-overview-metrics"><div><small>Last run</small><strong>{date(recent?.started_at||recent?.created_at)}</strong><span className={'studio-etl-status status-'+(recent?.status||'none').toLowerCase()}>{!selectedJobsLoaded?'—':recent?statuses[recent.status]||recent.status:'Belum dijalankan'}</span></div><div><small>Total runs (maks. 100 terbaru)</small><strong>{selectedJobsLoaded?scoped.length:'—'}</strong></div><div><small>Berhasil</small><strong>{selectedJobsLoaded?success:'—'}</strong></div><div><small>Gagal</small><strong>{selectedJobsLoaded?failure:'—'}</strong></div></div>
       <div className="studio-etl-overview-grid"><article><h3>Dataflow summary</h3><div className="studio-etl-mini-flow"><div><b>{detail?sourceCount:'—'}</b><small>Source</small></div><span>→</span><div><b>{detail?stepCount:'—'}</b><small>Transform</small></div><span>→</span><div><b>{detail?outputCount:'—'}</b><small>Output</small></div></div><p>Ringkasan graph pipeline versi tersimpan.</p><button type="button" onClick={()=>setSection('canvas')}>Buka DataFlow →</button></article><article><h3>Aktivitas terakhir</h3>{recent?<><p><span className={'studio-etl-status status-'+recent.status.toLowerCase()}>{statuses[recent.status]||recent.status}</span> · {date(recent.created_at)}</p><p>{recent.output_count??0} output · versi {recent.version}</p></>:<p>{selectedJobsLoaded?'Belum ada run pipeline ini.':'Riwayat run tidak tersedia.'}</p>}{!draftTrial&&<button type="button" onClick={()=>setSection('history')}>Lihat riwayat →</button>}</article><article><h3>Lineage terbaru</h3><p>{detail?sourceCount:'—'} sumber → {detail?stepCount:'—'} proses → {detail?outputCount:'—'} output</p><p>Berdasarkan graph versi {detail?.version||current?.version||'—'}{!draftTrial?'; output run terbaru dapat dilihat pada tab Lineage.':'.'}</p>{(!draftTrial||lineageEnabled&&current?.provider==='native')&&<button type="button" onClick={()=>setSection('lineage')}>Lihat lineage →</button>}</article></div>
       </>}
     </section>}
     {/* Canvas stays mounted after first opening to retain an unsaved draft across tab changes. */}
     {(canvasOpened||section==='canvas'||newCanvas) && <div hidden={section!=='canvas'}><Pipelines key={newCanvas?'new':selectedId} startNew={newCanvas} initialPipelineId={newCanvas?undefined:selectedId} onPipelineSaved={(id)=>{setSelectedId(id);setNewCanvas(false);setAttempt(v=>v+1);}} /></div>}
     {section==='history'&&!newCanvas&&<JobMonitor key={'history-'+selectedId} pipelineId={selectedId} view="history" onExplore={onExplore} />}
     {section==='lineage'&&!newCanvas&&(lineageEnabled&&draftTrial?<LineageImpact key={selectedId} root={{kind:'pipeline',id:selectedId,name:current?.pipeline_name||'Pipeline'}}/>:<JobMonitor key={'lineage-'+selectedId} pipelineId={selectedId} view="lineage" onExplore={onExplore} onExploreSource={onExploreSource} onOpenCanvas={()=>changeSection('canvas')} />)}
     </div>
   </>}
 {archiveTarget&&<ArchiveConfirmation objectId={archiveTarget.pipeline_id} kind="pipeline" name={archiveTarget.pipeline_name}
   onCancel={()=>setArchiveTarget(null)} onConfirm={()=>{setArchiveTarget(null);void changeArchive(archiveTarget);}}/>}
 {scheduleTarget&&<div className="datasets-schedule-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setScheduleTarget(null);}}><div className="datasets-schedule-dialog" role="dialog" aria-modal="true" aria-label={`Jadwal ${scheduleTarget.name}`}><Scheduler key={scheduleTarget.id} target={scheduleTarget} onClose={()=>setScheduleTarget(null)} onSaved={()=>setScheduleRevision(v=>v+1)}/></div></div>}
 </div>;
}
