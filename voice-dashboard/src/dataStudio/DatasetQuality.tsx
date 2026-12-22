import DuplicateRows from './DuplicateRows';
import { useEffect, useState } from 'react';
import { nativeConnectionsBase } from './datasetCatalog';

export type Quality = {
  id:string; row_count:number; state:'queued'|'scanning'|'done'|'error'; checked_at:string|null;
  origin:'forensics'|'refresh'|'custom'|'setup'|'all';
  target:{version:string;revision:number;refresh_keys:string[]|null;refresh_date:string|null;keys:string[];date_column:string|null};
  columns:{name:string;type:string}[];
  max_days:number|null; age_days:number|null;
  result:{suggested:string[];reason:'verified'|'insufficient'|'identical'|'not_found'|'unavailable';groups:number;extra:number;null_keys:number;null_dates:number;latest:string|null}|null;
};

async function qualityRequest(signal?:AbortSignal, body?:object):Promise<Quality[]> {
  const cookie=document.cookie.split('; ').find(v=>v.startsWith('core_csrf='));
  const response=await fetch(nativeConnectionsBase+'/dataset-health',{
    method:body?'POST':'GET',credentials:'include',cache:'no-store',signal,
    headers:body?{'Content-Type':'application/json','X-CSRF-Token':cookie?decodeURIComponent(cookie.slice(10)):''}:{},
    body:body?JSON.stringify(body):undefined,
  });
  const result=await response.json();
  if(!response.ok||result.success!==true||!Array.isArray(result.data))throw Error(result.code);
  return result.data;
}

export function useQuality(enabled:boolean,revision:number){
  const [rows,setRows]=useState<Quality[]|null>();
  useEffect(()=>{
    if(!enabled){setRows(undefined);return}
    const controller=new AbortController();
    let timer:number;
    async function update(){
      try{
        const items=await qualityRequest(controller.signal);
        if(controller.signal.aborted)return;
        setRows(items);
        if(items.some(q=>q.state==='queued'||q.state==='scanning'))timer=window.setTimeout(update,5000);
      }catch{if(!controller.signal.aborted)setRows(null)}
    }
    void update();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[enabled,revision]);
  return enabled?rows:undefined;
}

type Props={q:Quality;en:boolean;refresh:()=>void};
function QualityForm({q,en,refresh}:Props){
  const t=(id:string,english:string)=>en?english:id;
  const locked=q.origin==='forensics';
  const [keys,setKeys]=useState(q.target.keys);
  const [date,setDate]=useState(q.target.date_column??'');
  const [days,setDays]=useState(q.max_days?.toString()??'');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const removed=keys.filter(k=>!q.columns.some(c=>c.name===k));
  const dates=q.columns.filter(f=>['date','timestamp','timestamp_ntz'].includes(f.type));
  async function save(){
    setSaving(true);setError('');
    try{
      await qualityRequest(undefined,{id:q.id,target:q.target,keys:locked?[]:keys,date_column:date||null,
        max_days:date&&days!==''?Number(days):null});
      refresh();
    }catch(err){
      setError(err instanceof Error && err.message==='HEALTH_STALE'
        ?t('Versi berubah. Muat ulang lalu coba lagi.','Version changed. Refresh and try again.')
        :t('Tidak dapat menyimpan. Periksa kolom dan izin Anda.','Unable to save. Check columns and permissions.'));
    }finally{setSaving(false)}
  }
  return <details className="dhc-settings">
    <summary>{locked?t('Atur usia data atau periksa ulang','Set freshness or recheck'):t('Atur kunci dan usia data','Set key and freshness')}</summary>
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      {locked?<small>{t('Kunci dan tanggal mengikuti Forensics aktif.','Active Forensics sets the key and date.')}</small>:<>
        <fieldset><legend>{t('Identitas baris','Row identity')} · {keys.length}/8</legend>
          <div>{[...removed,...q.columns.map(c=>c.name)].map(name=><label key={name}><input type="checkbox" checked={keys.includes(name)}
            disabled={keys.length>=8&&!keys.includes(name)} onChange={e=>setKeys(e.target.checked?[...keys,name]:keys.filter(k=>k!==name))}/>{name}{removed.includes(name)&&t(' (kolom hilang)',' (missing column)')}</label>)}</div>
        </fieldset>
        <small>{t('Pilih kolom yang bersama-sama membedakan satu baris. Kosongkan untuk mengikuti pengaturan Forensics, lalu refresh bertahap. Jika keduanya kosong, seluruh isi baris dibandingkan.',
          'Choose columns that identify one row. Clear all to use Forensics setup, then incremental refresh, otherwise compare whole rows.')}</small>
        <label>{t('Kolom tanggal','Date column')}
          <select value={date} onChange={e=>setDate(e.target.value)}>
            <option value="">{t('Otomatis jika tersedia','Automatic if available')}</option>
            {date&&!dates.some(f=>f.name===date)&&<option value={date} disabled>{date} · {t('tidak tersedia','unavailable')}</option>}
            {dates.map(f=><option key={f.name}>{f.name}</option>)}
          </select>
        </label>
      </>}
      {date&&<label>{t('Usia maksimum dalam hari · WIB','Maximum age in days · WIB')}
        <input type="number" min="0" max="3650" step="1" value={days} onChange={e=>setDays(e.target.value)}
          placeholder={t('Kosong untuk mematikan peringatan','Blank disables the alert')}/>
        <small>{t('Contoh 3 hari. Peringatan muncul mulai hari ke-4 sejak tanggal data terakhir.','For a 3-day limit the alert starts on day 4 after the latest date.')}</small>
      </label>}
      <small>{t('Hanya untuk Data Health. Data, jadwal, dan aturan Forensics tetap sama.','For Data Health only. Data, schedules and Forensics settings stay unchanged.')}</small>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" disabled={saving||(!locked&&!!(removed.length||date&&!dates.some(f=>f.name===date)))}>{saving?t('Menyimpan…','Saving…'):t('Simpan dan periksa ulang','Save and recheck')}</button>
    </form>
  </details>;
}

export type KeyDraft={id:string;version:string;revision:number;keys:string[];date:string;incremental:boolean};
export type OpenForensics=(id:string,draft?:KeyDraft)=>void;
const dateField=(column:Quality['columns'][number])=>['date','timestamp','timestamp_ntz'].includes(column.type);
const matchesRefresh=(q:Quality)=>!q.target.refresh_keys||(
  JSON.stringify(q.target.refresh_keys)===JSON.stringify(q.result?.suggested)
  &&q.target.date_column===q.target.refresh_date&&!q.result?.null_dates);

function draftFor(q:Quality):KeyDraft|undefined {
  if(q.state!=='done'||q.origin==='forensics'||q.result?.reason!=='verified'||!q.result.suggested.length
    ||!matchesRefresh(q)||!q.columns.some(dateField))return;
  return {id:q.id,version:q.target.version,revision:q.target.revision,keys:q.result.suggested,
    date:q.result.null_dates?'':q.target.date_column??'',incremental:!!q.target.refresh_keys};
}

export async function checkKeyDraft(draft:KeyDraft){
  const latest=(await qualityRequest()).find(q=>q.id===draft.id);
  if(!latest||JSON.stringify(draftFor(latest))!==JSON.stringify(draft))throw Error('HEALTH_STALE');
  return latest.columns;
}

function Recommendation({q,en,apply}:{q:Quality;en:boolean;apply?:OpenForensics}){
  const t=(id:string,english:string)=>en?english:id;
  const r=q.result;
  if(q.state!=='done'||!r?.reason)return null;
  const reasons={
    insufficient:t('Perlu sedikitnya dua baris untuk menilai keunikan.','At least two rows are needed to test uniqueness.'),
    identical:t('Ada baris yang identik di semua kolom. Periksa JOIN atau tambahkan ID dari sumber.','Entire rows match. Review joins or include an identifier from the source.'),
    not_found:t('Belum ditemukan kunci unik. Pilih kolom identitas lain di bawah lalu periksa ulang.','No unique key found. Select other identifier columns below and recheck.'),
    unavailable:t('Pencarian kunci belum selesai. Coba periksa ulang.','Key search unavailable. Try a new scan.'),
  };
  const active=q.origin==='forensics';
  const draft=draftFor(q);
  return <section className="dhc-recommendation">
    <b>{active?t('Kunci Forensics aktif','Active Forensics key'):t('Rekomendasi kunci','Recommended key')}</b>
    {r.reason!=='verified'?<small>{reasons[r.reason]}</small>:<>
      <div>{r.suggested.map(name=><span key={name}>{name}</span>)}</div>
      <strong>✓ {q.row_count.toLocaleString(en?'en-GB':'id-ID')} {t('baris · unik tanpa NULL','rows · unique, no NULLs')}</strong>
      {!active&&<>
        <small>{t('Berlaku untuk data yang terbit saat ini. Pastikan identitas tetap sama saat transaksi dikoreksi.','Verified on the current data. Check that the key stays stable when records are corrected.')}</small>
        {!matchesRefresh(q)?<small>{t('Selaraskan kunci dan tanggal di Refresh Bertahap sebelum memakai rekomendasi ini.','Align the key and date in Incremental Refresh before using this recommendation.')}</small>:
          !draft?<small>{t('Forensics memerlukan kolom tanggal.','Forensics requires a date column.')}</small>:
          apply&&<button type="button" onClick={()=>apply(q.id,draft)}>{t('Gunakan di Forensics','Use in Forensics')} →</button>}
      </>}
    </>}
  </section>;
}

export function DatasetQuality({q,en,refresh,apply,name}:Props & {name:string;apply?:OpenForensics}){
  const [detail,setDetail]=useState(false);
  const t=(id:string,english:string)=>en?english:id;
  const n=(v:number)=>v.toLocaleString(en?'en-GB':'id-ID');
  const origins={custom:'Data Health',forensics:'Forensics',setup:t('Pengaturan awal Forensics','Forensics setup'),refresh:t('Refresh bertahap','Incremental refresh'),all:t('Seluruh kolom','All columns')};
  const {target:{keys,date_column:dt},result:r}=q;
  return <div className="dhc-quality">
    <h3>{t('Kualitas data','Data quality')}</h3>
    <small>{t('Acuan','Basis')} · {origins[q.origin]}</small>
    <strong>{keys.length?keys.join(' + '):t('Baris identik','Identical rows')}</strong>
    {!keys.length&&<small>{t('Kunci belum ditentukan. Baris dengan nilai berbeda bisa memiliki kunci yang sama.','No key selected. Different rows may share a business key.')}</small>}
    {q.state==='error'&&<p>{t('Pastikan semua kolom masih tersedia dan kolom tanggal bertipe tanggal.','Check that all columns exist and the date column is date or timestamp.')}</p>}
    {r&&<>
      <dl>
        <div><dt>{keys.length?t('Kunci berulang','Repeated keys'):t('Grup identik','Identical groups')}</dt><dd>{n(r.groups)}</dd></div>
        <div><dt>{t('Baris berlebih','Extra rows')}</dt><dd>{n(r.extra)}</dd></div>
        {!!keys.length&&<div><dt>{t('Baris dengan kunci NULL','Rows with NULL keys')}</dt><dd>{n(r.null_keys)}</dd></div>}
        {dt&&<>
          <div><dt>{t('Tanggal NULL','NULL dates')}</dt><dd>{n(r.null_dates)}</dd></div>
          <div><dt>{t('Tanggal terbaru','Latest date')}</dt><dd>{r.latest??'—'}</dd></div>
        </>}
      </dl>
      {!!r.groups&&<button className="dhc-duplicates" type="button" aria-haspopup="dialog" onClick={()=>setDetail(true)}>
        {t('Lihat baris duplikat','View duplicate rows')} →</button>}
      {detail&&!!r.groups&&<DuplicateRows name={name} q={q} en={en} close={()=>setDetail(false)}/>}
      {dt&&<small>{dt} · {q.max_days==null?t('Batas usia belum diatur','Age limit off'):t('Batas usia ','Age limit ')+q.max_days+t(' hari',' days')}</small>}
      {!!r.groups&&!r.suggested?.length&&r.reason!=='identical'&&<p>{keys.length?t('Periksa rincian transaksi. Jika satu transaksi punya beberapa item, coba tambahkan nomor urut item yang stabil.','Check transaction details. If one transaction has several items, try adding a stable line number.'):t('Periksa sumber dan hasil JOIN. Pilih kunci untuk menguji identitas baris.','Check the source and joins. Choose a key to test row identity.')}</p>}
      {!!(r.null_dates||r.null_keys&&!r.suggested?.length)&&<p>{t('Perbaiki nilai NULL pada sumber sebelum aktivasi Forensics.','Correct NULLs at the source before activating Forensics.')}</p>}
      <small>{t('Diperiksa','Checked')} · {new Date(q.checked_at!).toLocaleString(en?'en-GB':'id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})} WIB</small>
    </>}
    <Recommendation q={q} en={en} apply={apply}/>
    <QualityForm key={JSON.stringify(q.target)} q={q} en={en} refresh={refresh}/>
  </div>;
}
