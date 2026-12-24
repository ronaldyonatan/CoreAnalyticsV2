import OrganizationFeatures, {type Features} from './OrganizationFeatures';
import {dedicated,tenantRoot,tenantHeaders,tenantUrl} from '../marketing/dedicated';
import { coreConfirm } from '../components/coreDialog';
import {useCallback, useEffect, useRef, useState} from 'react';
import {Activity, Building2, Cpu, Database, RefreshCw, Search, ShieldCheck, Users} from 'lucide-react';
import {managementCsrfHeaders} from '../management/managementCsrf';
import InternalAdmins from './InternalAdmins';
import './saas-admin.css';

type Limits = {seats:number; gib:number};
type Plan = Limits & {plan:string; revision:number};
type Usage = {quotaBlocked?:number; database:number; parquet?:number; audit?:number; jobs:number; failed:number;
  running:number; queued:number; lastJob:string|null};
type Org = Plan & {id:string; name:string; slug:string; created_at:string; state:string|null;
  deployment:string|null; members:number; sessions:number; attempts:number|null; usage:Usage|null;
  history:(Plan & {changed_at:string})[]|null};
type Resources = {workers:number; readers:number; workerLimit:number; readerLimit:number;
  services:Record<string,{cpu:number;ram:number}>};
type Overview = {organizations:Org[]; plans:Record<string,Limits>;
  sample:{sampled_at:string; resources:Resources|null}|null};
const url = dedicated ? tenantRoot+'registry' : '/voice-api/api/studio/saas-admin';
const getOptions = {headers:dedicated?tenantHeaders:undefined,credentials:'include',cache:'no-store'} as const;
const GiB = 1024**3;

export function AdminButton({open}:{open:(rect:DOMRect)=>void}) {
  const [allowed,setAllowed]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    fetch(url+'?access=1',{...getOptions,signal:abort.signal})
      .then(async response=>response.ok && (await response.json()).allowed===true)
      .then(setAllowed).catch(()=>{});
    return ()=>abort.abort();
  },[]);
  return allowed ? <button type="button" className="studio-header-button lobby-tool-label" title="SaaS Admin" aria-label="SaaS Admin" onClick={e=>open(e.currentTarget.getBoundingClientRect())}>
    <ShieldCheck size={16} aria-hidden/><span>SaaS Admin</span></button> : null;
}

type Registration = {features?:Features;slug:string; name:string; admin:string; domain:string; created:string};

export function OrganizationRegistry({en}:{en:boolean}) {
  const [rows,setRows]=useState<Registration[]>();
  const [revision,reload]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(url,{...getOptions,signal:controller.signal}).then(async response=>{
      const result=response.ok && await response.json();
      if(!controller.signal.aborted)setRows(Array.isArray(result?.organizations)?result.organizations:[]);
    }).catch(()=>{if(!controller.signal.aborted)setRows([]);});
    return ()=>controller.abort();
  },[revision]);
  return <section className="sa-console">
    <header className="sa-row"><div><small>COREANALYTICS / PRODUCTION</small>
      <h2>{dedicated?(en?'Switch organization':'Pindah organisasi'):(en?'Organization onboarding':'Persiapan organisasi')}</h2></div>
      <button disabled={!rows} onClick={()=>{setRows(undefined);reload(n=>n+1);}}><RefreshCw size={15}/>{en?'Refresh':'Muat ulang'}</button>
    </header>
    {!rows?<p role="status">{en?'Checking access…':'Memeriksa akses…'}</p>:!rows.length?
      <p role="alert">{en?'Organization unavailable. Check your access.':'Organisasi tidak tersedia. Periksa akses Anda.'}</p>:
      rows.map(org=><div key={org.slug} className="sa-body">
        <article className="sa-box">
          <div className="sa-row"><h3>{org.name}</h3><small>{new Date(org.created).toLocaleDateString(en?'en-GB':'id-ID',{timeZone:'Asia/Jakarta',dateStyle:'long'})}</small></div>
          <div className="sa-resources"><strong><ShieldCheck size={18}/>{en?'Internal admin':'Admin internal'}</strong>{org.admin}</div>
          <div className="sa-resources"><strong><Database size={18}/>{dedicated?(en?'Dedicated database':'Database terpisah'):(en?'Private schema':'Skema terpisah')}</strong>{org.slug}</div>
          <p>{en?'This organization starts empty. Existing accounts, datasets and Telegram settings stay in the original installation.':'Organisasi ini dimulai kosong. Akun, dataset, dan pengaturan Telegram tetap di instalasi asal.'}</p>
          {dedicated&&org.features&&<OrganizationFeatures features={org.features} name={org.name} slug={org.slug} en={en}/>}
        </article>
        {dedicated ? <aside className="sa-box">
          <small>{en?'INTERNAL ACCESS':'AKSES INTERNAL'}</small>
          <h3>{org.domain}</h3>
          <p>{en?'No owner assigned. Only approved members can sign in.':'Owner belum ditunjuk. Hanya anggota yang disetujui dapat masuk.'}</p>
          <button type="button" onClick={()=>location.replace(tenantUrl+'&scope=internal')}>{en?'Open organization':'Masuk organisasi'} →</button>
        </aside> : <aside className="sa-box"><small>{en?'PENDING ACTIVATION':'MENUNGGU AKTIVASI'}</small>
          <h3>{en?'Owner not assigned':'Owner belum ditunjuk'}</h3>
          <p>{org.domain} · {en?'Unverified domain':'Domain belum diverifikasi'}</p>
          <p>{en?'Member login, invitations and Data Studio are disabled for this organization.':'Login anggota, undangan, dan Data Studio belum aktif untuk organisasi ini.'}</p>
        </aside>}
      </div>)}
  </section>;
}

function bytes(size?:number|null) {
  if(size==null) return '—';
  const i = Math.min(4, Math.floor(Math.log(Math.max(1,size))/Math.log(1024)));
  return Number((size/1024**i).toFixed(2))+' '+['B','KiB','MiB','GiB','TiB'][i];
}
function storage({usage:u}:Org) {
  return u && u.parquet!=null && u.audit!=null ? u.database+u.parquet+u.audit : null;
}
function peak(org:Org){
  return Math.max(org.members/org.seats, (storage(org)??0)/(org.gib*GiB));
}
function warning(org:Org){
  return peak(org)>=.8 || !!org.usage?.quotaBlocked;
}
function Meter({value,max}:{value:number|null;max:number}) {
  if(value==null) return null;
  return <span className="sa-meter" data-limit={value>=max?'full':value>=max*.8?'warn':'ok'} aria-hidden><i style={{width:Math.min(100,value/max*100)+'%'}}/></span>;
}

type Props={en:boolean; dirty:(flag:boolean)=>void; busy:(flag:boolean)=>void};
export default function SaasAdmin({en,dirty,busy}:Props) {
  const t=(id:string,eng:string)=>en?eng:id;
  const date=(v:string)=>new Date(v).toLocaleString(en?'en-GB':'id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})+' WIB';
  const [data,setData]=useState<Overview>();
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState(0);
  const [saved,setSaved]=useState(false);
  const [selected,setSelected]=useState('');
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('all');
  const [draft,setDraft]=useState<Plan & {id:string}>();
  const [editPlan,setEditPlan]=useState(false);
  const [internal,setInternal]=useState(false);
  const [saving,setSaving]=useState(false);
  const request=useRef<AbortController|null>(null);
  const panel=useRef<HTMLElement>(null);

  const load=useCallback(async (body?:Plan & {id:string})=>{
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setLoading(true);
    const timer=window.setTimeout(()=>controller.abort(),15000);
    try {
      const response=await fetch(url,{...getOptions,signal:controller.signal,...(body?{
        method:'POST',headers:{'Content-Type':'application/json',...managementCsrfHeaders()},body:JSON.stringify(body)
      }:{})});
      if(!response.ok) throw response.status;
      const result:Overview=await response.json();
      if(request.current!==controller) return;
      setData(result);
      setSelected(id=>result.organizations.some(o=>o.id===id)?id:result.organizations[0]?.id??'');
      setError(0);
      if(body){setSaved(true);setDraft(undefined);dirty(false);}
    } catch(e) {
      if(request.current!==controller) return;
      if(e===401||e===403) setData(undefined);
      setError(typeof e==='number'?e:503);
    } finally {
      clearTimeout(timer);
      if(request.current===controller){request.current=null;setLoading(false);}
    }
  },[dirty]);
  useEffect(()=>{
    void load();
    const interval=setInterval(()=>{if(!document.hidden && !request.current) void load();},30000);
    return ()=>{clearInterval(interval);request.current?.abort();request.current=null;};
  },[load]);

  const orgs=data?.organizations??[];
  const org=orgs.find(o=>o.id===selected);
  const plan=draft??org;
  const stale=!!draft && (draft.id!==org?.id || draft.revision!==org?.revision);
  const u=org?.usage;
  const sample=data?.sample;
  const r=sample?.resources;
  const partial=orgs.filter(o=>storage(o)==null).length;
  const measured=orgs.filter(o=>o.usage);
  const total=orgs.reduce((sum,o)=>sum+(storage(o)??0),0);
  const visible=orgs.filter(o=>(o.name+' '+o.slug).toLowerCase().includes(query.trim().toLowerCase()) &&
    (filter==='all'||(filter==='limits'?warning(o):o.state!=='ready'||!!o.usage?.failed)));
  const states:Record<string,string>={ready:t('Siap','Ready'),queued:t('Antre','Queued'),building:t('Disiapkan','Building'),retry:t('Coba ulang','Retry')};
  const change=(values:Partial<Plan>)=>{
    if(!plan||!org||stale) return;
    const {plan:name,seats,gib,revision}=plan;
    setDraft({id:org.id,plan:name,seats,gib,revision,...values});dirty(true);setSaved(false);
  };
  function discard(){setDraft(undefined);dirty(false);setSaved(false);}
  const jobs=t('Pekerjaan','Jobs');
  const storageLabel=t('Penyimpanan','Storage');
  const members=t('Anggota aktif','Enabled members');
  const limitLabel=t('Peringatan kuota','Quota alerts');
  const unavailable=t('Belum terukur','Not measured');
  return <section className="sa-console">
    <header className="sa-row">
      <div><small>COREANALYTICS &nbsp; / &nbsp; DOCKER LOCAL</small>
        <h2>{internal?t('Admin internal','Internal admins'):t('Organisasi dan kapasitas','Organizations and capacity')}</h2></div>
      <nav className="sa-views">
          <button type="button" disabled={saving} aria-pressed={!internal} onClick={()=>setInternal(false)}><Building2 size={16}/>{t('Organisasi','Organizations')}</button>
          <button type="button" disabled={saving} aria-pressed={internal} onClick={async ()=>{
            if(draft&&!await coreConfirm(t('Buang perubahan paket?','Discard unsaved plan changes?')))return;
            discard();setInternal(true);
          }}><ShieldCheck size={16}/>{t('Admin internal','Internal admins')}</button>
        </nav>
      {!internal&&<div className="sa-row"><span>{sample?date(sample.sampled_at):unavailable}</span>
        <button type="button" disabled={loading} onClick={()=>void load()}><RefreshCw size={15}/>{loading?t('Memuat…','Loading…'):t('Perbarui','Refresh')}</button></div>}
    </header>
    {!!error && <p role="alert">{error===409?t('Paket sudah berubah. Batalkan edit dan perbarui data.','Plan changed. Cancel your edit and refresh.'):
      error===403||error===401?t('Periksa sesi dan hak admin Anda.','Check your session and admin access.'):
      t('Permintaan gagal. Perbarui data sebelum mencoba kembali.','Request failed. Refresh before retrying.')}</p>}
    {data && internal && <InternalAdmins en={en} companies={orgs} url={url} busy={flag=>{busy(flag);setSaving(flag)}} refresh={()=>void load()}/>}
    {data && !internal && <>
      {(!sample||Date.now()-Date.parse(sample.sampled_at)>180000) && <p role="alert">{t('Pengukuran belum diperbarui. Periksa agen lokal.','Measurements are out of date. Check the local agent.')}</p>}
      <div className="sa-stats">
        <article><Building2/><span>{t('Organisasi','Organizations')}</span><strong>{orgs.length}</strong><span>{orgs.filter(o=>o.state==='ready').length} {t('Studio siap','Studios ready')}</span></article>
        <article><Users/><span>{members}</span><strong>{orgs.reduce((s,o)=>s+o.members,0)}</strong><span>{orgs.reduce((s,o)=>s+o.sessions,0)} {t('sesi berlaku','valid sessions')}</span></article>
        <article><Database/><span>{storageLabel}</span><strong>{bytes(orgs.length && partial===orgs.length?null:total)}</strong><span>{partial?partial+' '+t('belum terukur','not measured'):t('Database + Parquet + audit','Database + Parquet + audit')}</span></article>
        <article><Activity/><span>{jobs} · 24 {t('jam','hours')}</span><strong>{measured.length?measured.reduce((s,o)=>s+o.usage!.jobs,0):'—'}</strong>
          <span>{measured.length?measured.reduce((s,o)=>s+o.usage!.failed,0)+' '+t('gagal','failed'):'—'} · {measured.length}/{orgs.length} {t('terukur','measured')}</span></article>
      </div>
      <div className="sa-resources">
        <strong><Cpu size={17}/> {t('Layanan bersama','Shared services')}</strong>
        {r?<><span>Worker {r.workers}/{r.workerLimit} · Reader {r.readers}/{r.readerLimit}</span>
          {['PostgreSQL','API','Scheduler','Worker','Reader'].map(key=>{
            const item=r.services[key];
            if(!item && ['Worker','Reader'].includes(key)) return null;
            return <div key={key}><b>{key}</b> {item?'CPU '+item.cpu.toFixed(2)+'% · '+bytes(item.ram):unavailable}</div>;
          })}</>:unavailable}
      </div>
      {orgs.some(warning)&&<button type="button" className="sa-notice" onClick={()=>setFilter('limits')}>
        <span role="status">{limitLabel} · {orgs.filter(o=>peak(o)>=1).length} {t('penuh','full')} · {orgs.filter(o=>peak(o)>=.8&&peak(o)<1).length} {t('mendekati batas','near limit')} · {orgs.reduce((n,o)=>n+(o.usage?.quotaBlocked??0),0)} {t('pekerjaan ditolak dalam 24 jam','jobs blocked in 24h')}</span> →</button>}
      <div className="sa-body">
        <section className="sa-box">
          <div className="sa-tools"><label><Search size={16}/><input type="search" aria-label={t('Cari organisasi','Search organizations')} value={query} placeholder={t('Cari organisasi…','Search organizations…')} onChange={e=>setQuery(e.target.value)}/></label>
            <select value={filter} aria-label={t('Filter organisasi','Filter organizations')} onChange={e=>setFilter(e.target.value)}>
              <option value="all">{t('Semua','All')} ({orgs.length})</option><option value="limits">{limitLabel} ({orgs.filter(warning).length})</option>
              <option value="errors">{t('Belum siap / gagal','Not ready / failed')}</option>
            </select></div>
          <div className="sa-list">
            <div className="sa-grid"><span>{t('Organisasi','Organization')}</span><span>Studio</span><span>{members}</span><span>{storageLabel}</span><span>{jobs} · 24h</span></div>
            {visible.map(o=><button type="button" key={o.id} className="sa-grid" aria-pressed={selected===o.id} disabled={saving} onClick={async ()=>{
              if(selected!==o.id){
                if(draft&&!await coreConfirm(t('Buang perubahan yang belum disimpan?','Discard unsaved changes?'))) return;
                discard();setSelected(o.id);setEditPlan(false);
              }
              if(window.innerWidth<=1120) panel.current?.scrollIntoView({block:'start'});
            }}>
              <span><b>{o.name}</b><small>{o.plan} · {o.slug}</small>{warning(o)&&<em>{peak(o)>=1?t('Kuota penuh','Quota reached'):peak(o)>=.8?t('Mendekati batas','Near limit'):t('Pekerjaan ditolak','Job blocked')}</em>}</span>
              <span><b className={o.state==='ready'?'sa-ok':'sa-warn'}>{o.state?states[o.state]:t('Belum diatur','Unassigned')}</b><small>{o.deployment}</small></span>
              <span><small className="sa-mobile">{members}</small>{o.members} / {o.seats}<Meter value={o.members} max={o.seats}/></span>
              <span><small className="sa-mobile">{storageLabel}</small>{bytes(storage(o))}<small>/ {o.gib} GiB</small><Meter value={storage(o)} max={o.gib*GiB}/></span>
              <span><small className="sa-mobile">{jobs} · 24h</small>{o.usage?.jobs??'—'}{!!o.usage?.failed&&<em>{o.usage.failed} {t('gagal','failed')}</em>}</span>
            </button>)}
            {!visible.length&&<p>{t('Tidak ada organisasi yang cocok.','No matching organizations.')}</p>}
          </div>
        </section>
        {org && plan && <aside className="sa-box" ref={panel}>
          <small>{t('DETAIL ORGANISASI','ORGANIZATION DETAILS')}</small><h3>{org.name}</h3>
          <span>{t('Terdaftar','Registered')} {date(org.created_at)}</span>
          <div className="sa-views">
            <button type="button" disabled={saving} aria-pressed={!editPlan} onClick={()=>setEditPlan(false)}>{t('Aktivitas','Activity')}</button>
            <button type="button" aria-pressed={editPlan} onClick={()=>setEditPlan(true)}>{t('Paket & kuota','Plan & quotas')}{draft?' •':''}</button>
          </div>
          {!editPlan?<dl>
            <dt>{members} · {t('Sesi berlaku','Valid sessions')}</dt><dd>{org.members} · {org.sessions}</dd>
            <dt>{t('Pekerjaan terakhir','Last submitted job')}</dt><dd>{u?.lastJob?date(u.lastJob):u?t('Belum ada','None yet'):unavailable}</dd>
            <dt>{t('Berjalan · Antre · Gagal 24 jam','Running · Queued · Failed 24h')}</dt><dd>{u?u.running+' · '+u.queued+' · '+u.failed:'—'}</dd>
            <dt>PostgreSQL</dt><dd>{bytes(u?.database)}</dd><dt>Parquet</dt><dd>{bytes(u?.parquet)}</dd><dt>Audit</dt><dd>{bytes(u?.audit)}</dd>
          </dl>:<>
          <form onSubmit={async e=>{
            e.preventDefault();
            if(!draft||stale||saving||loading) return;
            busy(true);setSaving(true);
            try {await load(draft);} finally {setSaving(false);busy(false);}
          }}>
            <label>{t('Paket','Plan')}<select disabled={saving} value={plan.plan} onChange={e=>change({plan:e.target.value,...data.plans[e.target.value]})}>
              {Object.keys(data.plans).map(name=><option key={name}>{name}</option>)}</select></label>
            {(['seats','gib'] as const).map(k=><label key={k}>{k==='gib'?storageLabel+' (GiB)':t('Kuota anggota','Seat quota')}
              <input type="number" disabled={saving} min={1} max={1000000} required value={plan[k]||''} onChange={e=>change({[k]:Number(e.target.value)})}/></label>)}
            <p>{t('Peringatan mulai 80%. Saat penuh, penambahan anggota atau data ditolak. Data lama tetap tersedia.','Alerts start at 80%. Full quotas block new members or data. Existing data stays available.')}</p>
            {stale&&<em>{t('Paket telah berubah. Batalkan edit.','Plan changed. Cancel this edit.')}</em>}
            <div className="sa-row">
              {draft&&<button type="button" disabled={saving} onClick={discard}>{t('Batal','Cancel')}</button>}
              {saved&&<span role="status" className="sa-ok">{t('Tersimpan','Saved')}</span>}
              <button className="sa-save" type="submit" disabled={!draft||saving||loading||stale}>{saving?t('Menyimpan…','Saving…'):t('Simpan paket','Save plan')}</button>
            </div>
          </form>
          <details><summary>{t('Riwayat paket','Plan history')}</summary>
            {org.history?.map(h=><p key={h.revision}>{date(h.changed_at)}<br/>{h.plan} · {h.seats} {t('anggota','seats')} · {h.gib} GiB</p>)??<p>{t('Paket awal belum diubah.','Default plan unchanged.')}</p>}</details></>}
        </aside>}
      </div>
    </>}
  </section>;
}
