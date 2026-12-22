import {useEffect, useState} from 'react';
import HealthFolder from './HealthFolder';
import {ChevronLeft, ChevronRight, LoaderCircle} from 'lucide-react';
import {nativeConnectionsBase} from './datasetCatalog';
import type {Quality} from './DatasetQuality';
import './duplicate-rows.css';

type Page = {
  group:number; groups:number; size:number; page:number; pages:number; field_page:number; field_pages:number;
  columns:string[]; different:boolean[]; positions:number[]; rows:(string|null)[][]; truncated:boolean;
};
type Props = {q:Quality;en:boolean;name:string;close:()=>void};

function Pager({label,value,total,en,go}:{label:string;value:number;total:number;en:boolean;go:(v:number)=>void}){
  const [draft,setDraft]=useState(String(value));
  return <form className="dup-pager" onSubmit={event=>{event.preventDefault();go(Number(draft))}}>
    <button type="button" aria-label={label+(en?' · Previous':' · Sebelumnya')} disabled={value<=1} onClick={()=>go(value-1)}><ChevronLeft size={16}/></button>
    <label>{label}<input type="number" min={1} required max={total} step={1} value={draft} onChange={e=>setDraft(e.target.value)}
      title={en?'Enter a number and press Enter':'Ketik nomor lalu tekan Enter'}/></label>
    <span>/ {total.toLocaleString(en?'en-GB':'id-ID')}</span>
    {draft!==String(value)&&<button type="submit">{en?'Go':'Buka'}</button>}
    <button type="button" aria-label={label+(en?' · Next':' · Berikutnya')} disabled={value>=total} onClick={()=>go(value+1)}><ChevronRight size={16}/></button>
  </form>;
}

export default function DuplicateRows({q,en,name,close}:Props){
  const t=(id:string,english:string)=>en?english:id;
  const n=(x:number)=>x.toLocaleString(en?'en-GB':'id-ID');
  const [position,move]=useState({group:1,page:1,field:1});
  const [data,setData]=useState<Page>();
  const [pending,setPending]=useState(false);
  const [error,setError]=useState(0);
  const [onlyChanges,setOnlyChanges]=useState(false);
  const {group,page,field}=position;
  const keys=q.target.keys;
  const url=nativeConnectionsBase+'/dataset-health/'+encodeURIComponent(q.id)+'/duplicates?'+new URLSearchParams({
    version:q.target.version,checked:q.checked_at??'',group:String(group),page:String(page),field_page:String(field)
  });
  useEffect(()=>{
    const abort=new AbortController();
    let retry:number;
    let attempts=0;
    async function read(){
      try{
        const response=await fetch(url,{signal:abort.signal,credentials:'include',cache:'no-store'});
        const result=await response.json();
        if(abort.signal.aborted)return;
        if(!response.ok||!result.success){setError(response.status);return}
        if(response.status===202&&result.pending){
          if(++attempts>=120){setError(503);return}
          setPending(true);
          retry=window.setTimeout(read,2000);
        }else setData(result.data);
      }catch{if(!abort.signal.aborted)setError(503)}
    }
    void read();
    return ()=>{abort.abort();clearTimeout(retry)};
  },[url,position]);
  function go(next:typeof position){
    setData(undefined);setPending(false);setError(0);move(next);
  }
  const differences=data?.different.filter(Boolean).length??0;
  return <HealthFolder className="dup-dialog" en={en} close={close}
    title={keys.length?t('Kunci ganda','Duplicate keys'):t('Baris identik','Identical rows')}>
    <div className="dhc-content">
    <h2 id="dup-title">{name}</h2>
    {error!==0?<div role="alert">
      {error===409?t('Data atau pengaturan sudah berubah. Muat ulang Data Health.','Data or settings changed. Refresh Data Health.'):
       error===403?t('Anda tidak memiliki akses ke rincian ini.','Access to these details is unavailable.'):
       t('Rincian belum tersedia. Coba lagi.','Details unavailable. Try again.')}
      {error!==403&&error!==409&&<button onClick={()=>go({...position})}>{t('Coba lagi','Retry')}</button>}
    </div>:!data?<div className="dup-progress" role="status"><LoaderCircle size={21} className="dhc-spin"/>
      {pending?t('Mengelompokkan baris duplikat. Hasil akan muncul otomatis.','Grouping duplicate rows. Results will appear automatically.'):t('Memuat baris…','Loading rows…')}</div>:
    <div className="dup-body">
      <div className="dup-line">
        <Pager label={t('Kelompok','Group')} value={group} total={data.groups} en={en} go={v=>go({group:v,page:1,field:1})}/>
        <strong>{n(data.size)} {t('baris','rows')} · {n(data.size-1)} {t('berlebih','extra')}</strong>
        <small>{t('Urutan dari jumlah baris terbanyak','Largest groups first')}</small>
      </div>
      {!!keys.length&&<div className="dup-keys">{keys.map((key,i)=><div key={key}><small>{key}</small><b>{data.rows[0][i]||'""'}</b></div>)}</div>}
      <div className="dup-line">
        <b>{differences?differences+t(' kolom berbeda di halaman ini',differences===1?' differing field on this page':' differing fields on this page'):
          t('Nilai sama di halaman ini','Values match on this page')}</b>
        {!!keys.length&&<label><input type="checkbox" checked={onlyChanges} onChange={e=>setOnlyChanges(e.target.checked)}/>{t('Hanya perbedaan','Differences only')}</label>}
        {data.pages>1&&<Pager label={t('Halaman','Page')} value={page} total={data.pages} en={en} go={v=>go({...position,page:v})}/>}
        {data.field_pages>1&&<Pager label={t('Kolom','Fields')} value={field} total={data.field_pages} en={en} go={v=>go({...position,field:v})}/>}
      </div>
      <div className="dup-grid" tabIndex={0}>
        <table aria-label={t('Perbandingan isi baris','Compare row values')}>
          <thead><tr><th scope="col">{t('Kolom','Field')}</th>
            {data.positions.map((pos,i)=><th scope="col" key={pos}>{t('Baris','Row')} #{n(pos)}{i===0&&<small>{t('Acuan','Reference')}</small>}</th>)}
          </tr></thead>
          <tbody>{data.columns.map((col,i)=>({col,i})).filter(({i})=>!onlyChanges||data.different[i])
            .sort((a,b)=>Number(data.different[b.i])-Number(data.different[a.i])).map(({col,i})=>
            <tr key={col} className={data.different[i]?'is-different':''}>
              <th scope="row">{col}{i<keys.length&&<small>{t('Kunci','Key')}</small>}</th>
              {data.rows.map((row,j)=><td key={data.positions[j]}>{row[i]===null?<em>NULL</em>:row[i]===''?'""':row[i]}</td>)}
            </tr>)}
            {onlyChanges&&!differences&&<tr><td colSpan={data.rows.length+1}>{t('Tidak ada perbedaan di halaman ini.','No differences on this page.')}</td></tr>}
          </tbody>
        </table>
      </div>
      <small>{t('Nomor baris mengikuti urutan pratinjau Parquet saat ini. Kolom yang berbeda dari baris acuan ditampilkan paling atas.','Row numbers follow the current Parquet preview. Fields differing from the reference appear first.')}
        {data.truncated&&t(' Sebagian nilai dipotong setelah 256 karakter.',' Some values are truncated after 256 characters.')}</small>
    </div>}
    </div>
  </HealthFolder>;
}
