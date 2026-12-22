import { coreConfirm } from '../components/coreDialog';
import { useEffect, useState } from 'react';
import { CalendarRange, Database, ArrowRight, FileBox } from 'lucide-react';
import { nativeStoredUrl } from './datasetCatalog';
import './dataset-refresh.css';

export const datasetRefreshEnabled=import.meta.env?.VITE_STUDIO_DATASET_REFRESH==='YES_LOCAL_ONLY';
type Config={
  mode:'FULL'|'INCREMENTAL';revision:number;can_edit:boolean;supported:boolean;
  days:number|null;date_column:string|null;keys:string[];protected:boolean;
  protected_date:string|null;protected_keys:string[]|null;
  columns:{name:string;type:string}[]|null;
};
export type Pull={
  mode:'FULL'|'INCREMENTAL'|'HISTORICAL'|null;origin:'DATASET'|'FORENSICS';
  start:string|null;end:string|null;date_column:string|null;days:number|null;
  source_rows:number|null;prior_rows:number|null;parquet_rows:number|null;
  review_rows:number|null;decision:string|null;completed:number|null;total:number|null;
};
const errors:Record<string,string>={
  REFRESH_STALE:'Pengaturan sudah berubah. Muat ulang sebelum menyimpan.',
  REFRESH_BUSY:'Tunggu pekerjaan atau keputusan PIC selesai sebelum mengubah pengaturan.',
  REFRESH_INVALID:'Periksa rentang hari, kolom tanggal, dan identitas baris.',
  REFRESH_ACCESS_DENIED:'Akses pengaturan dataset tidak tersedia.',
  REFRESH_UNSUPPORTED:'Periksa koneksi, kolom tanggal, dan versi Parquet awal.',
};
async function settings(id:string, body?:object, signal?:AbortSignal):Promise<Config>{
  const cookie=document.cookie.split('; ').find(v=>v.startsWith('core_csrf='));
  const response=await fetch(nativeStoredUrl(id)+'/refresh-settings',{
    method:body?'POST':'GET',credentials:'include',cache:'no-store',signal,
    headers:body?{'Content-Type':'application/json','X-CSRF-Token':cookie?decodeURIComponent(cookie.slice(10)):''}:{},
    body:body?JSON.stringify(body):undefined,
  });
  const result=await response.json();
  if(!response.ok||result.success!==true)throw Error(errors[result.code]||'Pengaturan penarikan belum tersedia.');
  return result.data;
}
function period(day:string){
  return new Date(day+'T00:00:00Z').toLocaleDateString('id-ID',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
}
export const pullMode=(p:Pull)=>p.mode==='FULL'?'Full':p.mode==='HISTORICAL'?'Historis':p.mode==='INCREMENTAL'?'Incremental':'—';
export const pullPeriod=(p:Pull)=>p.start&&p.end
  ? period(p.start)+(p.start===p.end?'':' – '+period(p.end)):p.mode==='FULL'?'Seluruh hasil query':'—';
export const amount=(n?:number|null)=>typeof n==='number'?n.toLocaleString('id-ID'):'—';
export function PullDetails({pull:p,running}:{pull:Pull;running:boolean}){
  const partial=p.total!=null && (p.completed??0)<p.total;
  return <section className="ds-pull" aria-label="Detail penarikan">
    <strong>{pullMode(p)} · {p.origin==='FORENSICS'?'Forensics':'Dataset'}</strong>
    <span>{pullPeriod(p)}{p.date_column?' · '+p.date_column:''}</span>
    {running && p.total!=null && <div role="status">
      <progress aria-label="Progres penarikan" max={p.total} value={partial&&p.total>1?p.completed??0:undefined}/>
      <small>{partial?'Membaca sumber · '+(p.completed??0)+'/'+p.total+' periode selesai':'Menggabungkan dan memeriksa Parquet'}</small>
    </div>}
    <div className="ds-pull-counts"><div><Database size={16}/><span>Sumber{partial?' (sementara)':''}</span><b>{amount(p.source_rows)}</b></div>
      <ArrowRight size={16}/><div><FileBox size={16}/><span>Parquet hasil</span><b>{amount(p.parquet_rows)}</b></div></div>
    {p.prior_rows!=null && <small>{amount(p.prior_rows)} baris sebelumnya dalam periode ini.</small>}
    {p.review_rows!=null && <small>Parquet aman saat tinjauan PIC · {amount(p.review_rows)} baris</small>}
    {p.decision==='APPROVED' && <small>Perubahan historis disetujui PIC.</small>}
    {p.decision==='AUTO_APPROVED' && <small>Pemeriksaan selesai tanpa perubahan yang memerlukan persetujuan.</small>}
    {p.decision==='CHECKING' && <small>Forensics sedang memeriksa hasil. Snapshot aktif tetap digunakan.</small>}
    {p.decision==='PENDING' && <small>Perubahan historis ditahan untuk tinjauan PIC.</small>}
    {p.decision==='REJECTED' && <small>Perubahan historis ditolak.</small>}
    {p.decision==='ERROR' && <small>Pemeriksaan gagal. Snapshot aktif dipertahankan.</small>}
  </section>;
}

export default function DatasetRefresh({id,name,onEdit,onSaved,onBusy}:{
  id:string;name:string;onEdit?:()=>void;onSaved?:()=>void;onBusy?:(value:boolean)=>void;
}){
  const [current,setCurrent]=useState<Config>();
  const [draft,setDraft]=useState<Config>();
  const [reload,setReload]=useState(0);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  function reset(value:Config){
    setCurrent(value);
    setDraft({...value,days:value.days??3,date_column:value.protected_date??value.date_column,
      keys:value.protected_keys??value.keys});
  }
  useEffect(()=>{
    const controller=new AbortController();
    setError('');setNotice('');setCurrent(undefined);setDraft(undefined);
    settings(id,undefined,controller.signal).then(v=>{if(!controller.signal.aborted)reset(v);})
      .catch(()=>{if(!controller.signal.aborted)setError('Pengaturan penarikan belum dapat dimuat.');});
    return ()=>controller.abort();
  },[id,reload]);
  const failure=error&&<div role="alert" className="ds-pull-error">{error} <button type="button" disabled={saving} onClick={()=>setReload(n=>n+1)}>Muat ulang</button></div>;
  if(!current||!draft)return failure||<p role="status">Memuat pengaturan penarikan…</p>;
  const summary=current.mode==='FULL'?'Full · Seluruh hasil query':'Incremental · '+current.days+' hari · '+current.date_column;
  if(onEdit)return <div className="ds-pull-summary"><CalendarRange size={19}/><div><small>Penarikan sumber ke Parquet</small><strong>{summary}</strong></div>
    <button type="button" className="datasets-action" onClick={onEdit}>Atur penarikan</button></div>;
  const incremental=draft.mode==='INCREMENTAL';
  const dates=draft.columns?.filter(c=>['date','timestamp','timestamp_ntz'].includes(c.type))??[];
  const changed=draft.mode!==current.mode || (incremental && (draft.days!==current.days || draft.date_column!==current.date_column || JSON.stringify(draft.keys)!==JSON.stringify(current.keys)));
  const valid=!incremental || (!!draft.date_column && !!draft.days && Number.isInteger(draft.days) && draft.days>=1 && draft.days<=366 && draft.keys.length>0);
  function update(patch:Partial<Config>){setDraft(v=>v&&({...v,...patch}));setNotice('');setError('');}
  async function save(){
    if(!current||!draft||saving||!valid||!changed)return;
    if(!incremental && !await coreConfirm('Beralih ke Full? Pembaruan berikutnya akan mengganti seluruh Parquet dengan hasil query. Pastikan query mencakup semua riwayat.'))return;
    setSaving(true);onBusy?.(true);setNotice('');setError('');
    try{
      reset(await settings(id,{revision:current.revision,mode:draft.mode,...(incremental?{
        days:draft.days,date_column:draft.date_column,keys:draft.keys,
      }:{})}));
      setNotice('Tersimpan untuk penarikan berikutnya. Waktu jadwal tetap sama.');onSaved?.();
    }catch(e){setError(e instanceof Error?e.message:'Gagal menyimpan pengaturan.');}
    finally{setSaving(false);onBusy?.(false);}
  }
  return <div className="ds-pull-editor">
    <div className="ds-pull-summary"><Database size={18}/><div><small>{name} · Tersimpan</small><strong>{summary}</strong></div></div>
    <p>Berlaku untuk semua jadwal dataset ini, Run now, dan Refresh data.</p>
    {!current.can_edit?<p>Hanya pemilik dataset yang dapat mengubah penarikan.</p>:!current.supported?
      <p>Incremental memerlukan dataset STORED dari SQL Query SQL Server, Parquet awal, dan akses tanpa pembatasan baris.</p>:
    <>
      <div className="ca-scheduler-fields">
        <label>Mode penarikan<select disabled={saving} value={draft.mode} onChange={e=>update({mode:e.target.value as Config['mode']})}>
          <option value="FULL">Full</option><option value="INCREMENTAL">Incremental</option></select></label>
        {incremental&&<>
          <label>Kolom tanggal<select value={draft.date_column??''} disabled={saving||draft.protected} onChange={e=>update({date_column:e.target.value})}>
            <option value="">Pilih tanggal</option>{dates.map(c=><option key={c.name}>{c.name}</option>)}</select></label>
          <label>Jumlah hari terakhir<input type="number" min={1} max={366} step={1} value={draft.days??''} disabled={saving}
            onChange={e=>update({days:e.target.value===''?null:Number(e.target.value)})}/><small>1–366 hari, termasuk hari jadwal (WIB)</small></label>
        </>}
      </div>
      {incremental?<><p>Ganti data dalam periode yang dipilih. Data di luar periode tetap tersimpan.</p>
        {draft.protected?<p>Kolom tanggal dan identitas mengikuti kebijakan Forensics agar pemeriksaan konsisten. Identitas baris menggunakan <b>{draft.keys.join(', ')}</b>.</p>:
        <fieldset className="ds-pull-keys"><legend>Identitas baris · {draft.keys.length}/8</legend>
          <p>Pilih kombinasi kolom yang unik dan tetap untuk setiap baris. Jika ada kunci ganda atau baris hilang, penarikan dihentikan.</p>
          <div>{draft.columns?.map(c=><label key={c.name}><input type="checkbox" checked={draft.keys.includes(c.name)} disabled={saving||(!draft.keys.includes(c.name)&&draft.keys.length>=8)}
            onChange={e=>update({keys:e.target.checked?[...draft.keys,c.name]:draft.keys.filter(k=>k!==c.name)})}/>{c.name}</label>)}</div></fieldset>}
        {!dates.length&&<p role="alert">Parquet belum memiliki kolom bertipe tanggal atau timestamp.</p>}
      </>:<p>Full membaca seluruh hasil query dan mengganti isi Parquet. Pastikan query mencakup semua riwayat.</p>}
      <div className="ca-scheduler-form-actions"><button type="button" disabled={saving||!changed} onClick={()=>{reset(current);setError('');}}>Urungkan</button>
        <button className="ca-scheduler-primary" type="button" disabled={saving||!valid||!changed} onClick={()=>void save()}>{saving?'Menyimpan…':'Simpan penarikan'}</button></div>
    </>}
    {failure}{notice&&<p role="status">{notice}</p>}
  </div>;
}
