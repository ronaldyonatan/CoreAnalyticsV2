import { coreConfirm } from '../components/coreDialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, LayoutDashboard, Plus, RefreshCw, Search } from 'lucide-react';
import DashboardDesigner, {type OrganizationSource} from '../dataStudio/DashboardDesigner';
import type {LoadedDashboard, DashboardDocument} from '../dataStudio/dashboardPersistence';
import {emptyConfig, type ChartResult} from '../dataStudio/visualization/chartTypes';
import {createPortal} from 'react-dom';
import {DashboardList} from '../lobby/LobbyDashboardCatalog';
import type {Props} from './OrganizationStudio';
import '../design-system/components/universe/universe.css';
import '../dataStudio/dashboard-catalog.css';
import './organization-dashboards.css';

type Version = {revision:number; published:number|null};
type Item = Version & {id:string; name:string; updated:string; pages:number; cards:number; blocks:number};
type Catalog = {items:Item[]; canPublish:boolean};
type Chart = {
  id:string; revision:number; name:string; asset:string; source:string;
  fields:{name:string;type:string}[];
  config:{group:string; metric?:string; method:'sum'|'count'; style:'bar'|'line'|'area'|'pie'};
};
type Opened = {source:OrganizationSource; initial?:LoadedDashboard; version?:Version & {id:string}};
type Screen = Props & {name:string; library:boolean};

export default function OrganizationDashboards({actor,slug,name,library,t}:Screen) {
  const [catalog,setCatalog]=useState<Catalog>();
  const [opened,setOpened]=useState<Opened>();
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const dirty=useRef(false);
  const saved=useRef(false);

  const request=useCallback(async <R,>(op:string,params:Record<string,unknown>={},signal?:AbortSignal):Promise<R>=>{
    const response=await fetch('/voice-api/api/local-org/dashboard',{
      method:'POST',credentials:'same-origin',signal,
      headers:{'Content-Type':'application/json','X-Core-Organization':'local'},
      body:JSON.stringify({...params,op,actor,slug}),
    });
    const result=await response.json();
    if(!response.ok) {
      const messages:Record<string,string>={
        NAME:t('This dashboard name is taken.','Nama dashboard sudah digunakan.'),
        FORBIDDEN:t('Check organization, dashboard and chart permissions.','Periksa organisasi, akses dashboard dan izin grafik.'),
        SESSION:t('Sign in again.','Silakan masuk kembali.'),
        DASHBOARD_VERSION_CONFLICT:t('This version has changed. Refresh the list and reopen.','Versi sudah berubah. Muat ulang daftar lalu buka kembali.'),
      };
      throw Error(messages[result.code]||t('Check dashboard content and try again.','Periksa isi dashboard lalu coba lagi.'));
    }
    return result;
  },[actor,slug,t]);

  async function run(task:()=>Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await task(); }
    catch(e) { setError(e instanceof Error?e.message:t('Failed to load','Gagal memuat')); }
    finally { setBusy(false); }
  }

  const refresh=useCallback(async (signal?:AbortSignal)=>{
    const result=await request<Catalog>(library?'library':'list',{},signal);
    if(!signal?.aborted) setCatalog(result);
  },[request,library]);

  useEffect(()=>{
    const controller=new AbortController();
    refresh(controller.signal).catch(e=>{if(!controller.signal.aborted)setError(e.message)})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false)});
    return ()=>controller.abort();
  },[refresh]);

  async function enter(item?:Item) {
    const result=await request<Version & {name:string; document:DashboardDocument|null; charts:Chart[]}>(
      library?'view':item?'open':'new',item?{id:item.id}:{});
    const version=item?{id:item.id,revision:result.revision,published:result.published}:undefined;
    const charts:OrganizationSource['charts']={};
    const datasets=new Map<string,OrganizationSource['datasets'][number]>();
    for (const c of result.charts) {
      const cfg=c.config;
      charts[c.id]={columns:c.fields,chart:{chart_id:c.id,name:c.name,version:c.revision,
        config:{...emptyConfig(),dataset_id:c.asset,dataset_kind:'PARQUET',dimension:cfg.group,
          measure:cfg.metric||'',aggregation:cfg.method,chart_type:cfg.style==='bar'?'column':cfg.style,limit:40}}};
      datasets.set(c.asset,{dataset_id:c.asset,dataset_name:c.source,connection_id:'',connection_name:name,
        source_schema:'',source_name:c.source,access_mode:'STORED',storage_status:'READY'});
    }
    const source:OrganizationSource={charts,datasets:[...datasets.values()],
      analyze:async <T,>(id:string,signal:AbortSignal,body?:object):Promise<T>=>{
        const studio=async (params:object)=>{
          const response=await fetch('/voice-api/api/local-org/studio',{method:'POST',credentials:'same-origin',signal,
            headers:{'Content-Type':'application/json','X-Core-Organization':'local'},body:JSON.stringify({...params,actor,slug})});
          if(!response.ok)throw Error('ANALYZE_DENIED');
          return response.json();
        };
        if(!datasets.has(id))throw Error('ANALYZE_DENIED');
        const state:import('./OrganizationStudio').Catalog=await studio({op:'list'});
        const asset=state.assets.find(a=>a.id===id);
        if(!asset?.latest||!['dataset','pipeline'].includes(asset.kind))throw Error('ANALYZE_DENIED');
        return studio({...body,op:'analyze',id,kind:asset.kind,snapshot:asset.latest.id});
      },query:(chart,spec,signal)=>{
      const {dimension,filters}=spec as {dimension:string;filters:unknown[]};
      return request<ChartResult>(library?'view-data':'edit-data',
        {...(library?version:{}),chart,dimension,filters},signal);
    }};
    dirty.current=false; saved.current=false;
    setOpened({source,version,initial:result.document?{name:result.name,document:result.document,charts}:undefined});
  }

  async function change(op:'publish'|'unpublish'|'archive',{id,revision,published,name:title}:Item) {
    if(op==='archive'&&!await coreConfirm(t('Archive and remove from the library?','Arsipkan dan keluarkan dari Library?')+' '+title))return;
    void run(async()=>{
      await request(op,{id,revision,published});
      await refresh();
      setNotice(title+' · '+(op==='publish'?t('Published','Terbit'):op==='archive'?t('Archived','Diarsipkan'):t('Unpublished','Publikasi ditarik')));
    });
  }

  if(opened) return createPortal(<div role="dialog" aria-modal="true" onKeyDown={e=>e.stopPropagation()} className="studio-workspace studio-dashboard-viewer od-viewer" data-core-ui="unified">
    <DashboardDesigner organization={opened.source} initial={opened.initial} startInEditor={!library} readOnly={library}
      onDirtyChange={value=>{dirty.current=value}}
      onSave={library?undefined:async(title,document)=>{
        await request('save',{...opened.version,name:title,document});
        saved.current=true;
      }}
      onBack={async ()=>{
        if(!library&&!saved.current&&dirty.current&&!await coreConfirm(t('Discard unsaved changes?','Buang perubahan yang belum tersimpan?')))return;
        setOpened(undefined);
        void run(async()=>{await refresh(); if(saved.current) setNotice(t('Draft saved.','Draf tersimpan.'))});
      }}/>
  </div>,document.body);

  if(library) return <DashboardList organization={name} loading={!catalog&&busy} error={error} busy={busy}
    items={(catalog?.items||[]).map(i=>({id:i.id,name:i.name,kind:'native',publishedVersion:i.revision}))}
    open={item=>{
      const entry=catalog?.items.find(i=>i.id===item.id);
      if(entry&&!busy) void run(()=>enter(entry));
    }}/>;


  const items=catalog?.items.filter(i=>i.name.toLowerCase().includes(search.trim().toLowerCase()))||[];
  return <main className="od-page" aria-busy={busy}><div>
    <small>{name} / DATA STUDIO</small>
    <div className="od-heading"><h1>Dashboard Designer</h1>
      <button className="od-accent" data-board="new" disabled={busy} onClick={()=>run(()=>enter())}>
        <Plus size={18}/>{t('New dashboard','Dashboard baru')}</button>
    </div>
    <p>{
      catalog&&!catalog.canPublish?t('Enable Dashboards for this organization to publish.','Aktifkan modul Dashboards di organisasi ini untuk menerbitkan.'):
      t('Save a draft to edit privately with admins. Publishing shares chart results with everyone who has Dashboard Library access here.',
        'Draf hanya untuk pembuat dan admin. Setelah terbit, hasil grafik terlihat oleh semua anggota organisasi dengan akses Dashboard Library.')}</p>
    <div className="od-search"><label><Search size={18}/><input type="search" placeholder={t('Search dashboards','Cari dashboard')} aria-label={t('Search dashboards','Cari dashboard')} value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <button disabled={busy} onClick={()=>run(()=>refresh())}><RefreshCw size={16}/>{t('Refresh','Muat ulang')}</button></div>
    {error?<p role="alert">{error}</p>:<p role="status">{busy?t('Loading…','Memuat…'):notice||items.length+' dashboard'}</p>}
    <section>{items.map(i=><article key={i.id}>
      <div><LayoutDashboard size={23}/><small data-live={!!i.published}>{!i.published?t('Draft','Draf'):i.published===i.revision?t('Published','Terbit'):t('Unpublished changes','Draf diperbarui')} · v{i.revision}</small></div>
      <h2>{i.name}</h2>
      <p>{i.pages} {t(i.pages===1?'page':'pages','halaman')} · {i.cards} {t(i.cards===1?'chart':'charts','grafik')} · {new Date(i.updated).toLocaleDateString(t('en-GB','id-ID'),{dateStyle:'medium'})}</p>
      <footer>
        <button data-board="open" className="od-accent" disabled={busy} onClick={()=>run(()=>enter(i))}>Edit<ArrowUpRight size={15}/></button>
          {catalog?.canPublish&&i.revision!==i.published&&<button data-board="publish" disabled={busy||!(i.cards||i.blocks)} onClick={()=>change('publish',i)}>
            {i.published?t('Publish changes','Terbitkan perubahan'):t('Publish','Terbitkan')}</button>}
          {i.published&&<button data-board="unpublish" disabled={busy} onClick={()=>change('unpublish',i)}>{t('Unpublish','Tarik publikasi')}</button>}
          <button data-board="archive" disabled={busy} onClick={()=>change('archive',i)}>{t('Archive','Arsipkan')}</button>
      </footer>
    </article>)}</section>
    {!busy&&!error&&!items.length&&<div className="od-empty"><LayoutDashboard size={40}/><p>{search?t('No matches','Tidak ada hasil'):
      t('Create a dashboard, then add charts from Chart Library.','Buat dashboard lalu tambahkan grafik dari Chart Library.')}</p></div>}
  </div></main>;
}
