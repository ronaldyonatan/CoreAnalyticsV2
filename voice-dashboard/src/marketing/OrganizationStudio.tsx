import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, LayoutDashboard, Database, FileSpreadsheet, HardDrive, Play, Plus, RefreshCw, Table2, Workflow } from 'lucide-react';
import './organization-studio.css';
import DatasetAnalyze from '../dataStudio/DatasetAnalyze';
import type {StudioModuleId} from '../dataStudio/modules';
import StudioTools, { toolTabs, type ToolKey, type Extra } from './StudioTools';

const sections = {
  connection: {label:'Connections', icon:Database},
  dataset: {label:'Datasets', icon:Table2},
  pipeline: {label:'ETL & Pipelines', icon:Workflow},
};
type Kind = keyof typeof sections;
type Version = {
  id:string; revision:number; row_count:number; bytes:number; created_at:string;
  fields: {name:string;type:string}[]; source_snapshot:string|null;
};
export type Asset = {
  id:string; name:string; parent:string|null; kind:Kind; bytes:number; latest:Version|null;
  config:Record<string,string>;
};
export type Catalog = Extra & {
  allowed:Kind[]; assets:Asset[];
  sources?:{kind:string;ip:string;database:string}[];
};
type Preview = {snapshot:Version; history:Version[]; rows:(string|null)[][]};
export type Props = {actor:string; slug:string; t:(en:string,id:string)=>string};
const sample='Branch,Quarter,Revenue\nJakarta,Q1,420000\nSurabaya,Q1,310000\nJakarta,Q2,480000\nSurabaya,Q2,390000\nSemarang,Q1,240000\nSemarang,Q2,265000';
const size = (n:number)=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
const connectorName = (key:string)=>key==='csv'?'CSV':key==='sqlserver'?'SQL Server':'PostgreSQL';

function CsvFile({t}:{t:Props['t']}) {
  const [demo,setDemo]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  return <div className="os-file">
    <label>{t('CSV file','Berkas CSV')}
      <input ref={file} name="file" type="file" required={!demo} accept=".csv,text/csv" onChange={()=>setDemo(false)}/>
    </label>
    <button className="su-link" type="button" data-studio="example" onClick={()=>{
      if(file.current) file.current.value='';
      setDemo(true);
    }}><FileSpreadsheet size={16}/>{demo?t('Selected · Branch revenue, 6 rows','Terpilih · Pendapatan cabang, 6 baris'):t('Use sample CSV','Gunakan contoh CSV')}</button>
    {demo&&<input type="hidden" name="csv" value={sample}/>}
    <p>{t('UTF-8 with headers, comma-separated. Up to 4 MB, 100 columns and 100,000 rows. Column types are inferred.','UTF-8 dengan nama kolom dan pemisah koma. Maksimal 4 MB, 100 kolom dan 100.000 baris. Tipe kolom dikenali otomatis.')}</p>
  </div>
}

const destinations={connection:'connections',dataset:'datasets',pipeline:'pipelines',spark:'pipelines',schedule:'scheduler',check:'forensics',chart:'charts'} as const;
function SnapshotAnalysis({actor,slug,t,asset,snapshot,close}:Props & {asset:Asset;snapshot:Version;close:()=>void}) {
  const load=useCallback(async <T,>(id:string,signal:AbortSignal,body?:object):Promise<T>=>{
    const payload=id===asset.id+'/saved'?{saved:body}:body;
    const response=await fetch('/voice-api/api/local-org/studio',{
      method:'POST',credentials:'same-origin',signal,
      headers:{'Content-Type':'application/json','X-Core-Organization':'local'},
      body:JSON.stringify({...payload,op:'analyze',actor,slug,id:asset.id,kind:asset.kind,snapshot:snapshot.id}),
    });
    const result=await response.json();
    if(!response.ok) throw Error(result.code==='FORBIDDEN'?'ANALYZE_DENIED':result.code);
    return result;
  },[actor,slug,asset.id,asset.kind,snapshot.id]);
  return <div className="org-analysis">
    <div><button className="u-dataset-action" onClick={close}>← {t('Back','Kembali')}</button>
      <strong>{asset.name} · v{snapshot.revision}</strong> / Analyze</div>
    <DatasetAnalyze en={t('en','id')==='en'} organizationLoader={load} dataset={{
      dataset_id:asset.id,dataset_name:asset.name,source_name:asset.name,connection_name:slug,
      connection_id:'',source_schema:'',access_mode:'STORED',storage_status:'READY',
    }}/>
  </div>
}

export default function OrganizationStudio({actor,slug,t,module,select,onDesign}:Props & {
  module:StudioModuleId;select:(id:StudioModuleId)=>void;onDesign?:()=>void;
}) {
  const [tool,setTool]=useState<ToolKey|undefined>(()=>toolTabs.find(k=>k.key!=='spark'&&destinations[k.key]===module)?.key);
  const [analyzing,setAnalyzing]=useState(false);
  const [catalog,setCatalog]=useState<Catalog>();
  const [tab,setTab]=useState<Kind>(module==='datasets'?'dataset':module==='pipelines'?'pipeline':'connection');
  const [selected,setSelected]=useState<Asset>();
  const [preview,setPreview]=useState<Preview>();
  const [parentId,setParent]=useState('');
  const [source,setSource]=useState('');
  const [method,setMethod]=useState('sum');
  const [group,setGroup]=useState('');
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const messages:Record<string,string>={
    CHART_IN_USE:t('Remove this chart from its draft and published dashboards first.','Lepas grafik dari draf dan dashboard terbit terlebih dahulu.'),
    BUSY:t('A run is pending. Wait for the result.','Proses masih berjalan. Tunggu hasilnya.'),
    KEYS:t('Choose 1–10 key columns.','Pilih 1–10 kolom kunci.'),
    PIE:t('Pie charts need nonnegative values with a positive total.','Grafik pai memerlukan nilai nonnegatif dan total positif.'),
    NAME:t('That name is already used here.','Nama sudah digunakan di sini.'),
    CSV:t('Check your CSV file and separator.','Periksa isi dan pemisah CSV.'),
    COLUMNS:t('Use unique column names. For refresh, keep the same names, order and data types.','Nama kolom harus unik. Saat memperbarui, pertahankan nama, urutan dan tipe kolom.'),
    SIZE:t('Check file size, row count and columns. Empty datasets cannot be published.','Periksa ukuran, jumlah baris dan kolom. Dataset kosong tidak dapat diterbitkan.'),
    METRIC:t('Choose a numeric field to sum.','Pilih kolom angka untuk dijumlahkan.'),
    STALE:t('A newer version exists. Refresh the catalog first.','Sudah ada versi baru. Muat ulang katalog dahulu.'),
    SOURCE:t('Check your source, read access and TLS.','Periksa sumber, akses baca dan TLS.'),
    TABLE:t('Check the schema and table names.','Periksa nama schema dan tabel.'),
    FORBIDDEN:t('Reopen your lobby to check the active organization and access.','Buka kembali Lobby untuk memeriksa organisasi dan hak akses.'),
    SESSION:t('Sign in again.','Silakan masuk kembali.'),
  };

  async function request<T>(op:string, params:Record<string,unknown>={}):Promise<T> {
    const response=await fetch('/voice-api/api/local-org/studio',{
      method:'POST', credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-Core-Organization':'local'},
      body:JSON.stringify({...params,actor,slug,op}),
    });
    if(response.status===413) throw Error('SIZE');
    const result=await response.json();
    if(!response.ok) throw Error(result.code);
    return result;
  }

  async function perform(fn:()=>Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await fn(); }
    catch(e) {
      const code=e instanceof Error?e.message:'';
      if(['SESSION','FORBIDDEN'].includes(code)) {setCatalog(undefined);setPreview(undefined);setSelected(undefined)}
      setError(messages[code]||t('Could not complete this operation. Refresh to check the catalog.','Proses belum selesai. Muat ulang untuk memeriksa katalog.'));
    } finally {setBusy(false)}
  }
  async function show(item?:Asset,version?:string) {
    setSelected(item); setPreview(undefined);
    if(item?.latest) setPreview(await request<Preview>('preview',{kind:item.kind,id:item.id,snapshot:version}));
  }
  function choose(data:Catalog,kind:Kind,id?:string,from?:string) {
    setTab(kind);setParent(from||'');setSource('');setMethod('sum');setGroup('');
    const items=data.assets.filter(x=>x.kind===kind);
    return show(id===undefined?items[0]:items.find(x=>x.id===id));
  }
  async function reload(id?:string) {
    const data=await request<Catalog>('list');
    setCatalog(data);
    const active=toolTabs.find(k=>data.routes.includes(k.route));
    if(tool&&toolTabs.some(k=>tool===k.key&&data.routes.includes(k.route))) return;
    if(!data.allowed.length){setTool(active?.key);return}
    setTool(undefined);
    await choose(data,data.allowed.includes(tab)?tab:data.allowed[0],id);
  }
  useEffect(()=>{void perform(()=>reload())},[actor,slug]);

  const items=catalog?.assets||[];
  const visible=items.filter(a=>a.kind===tab);
  const upstream=tab==='dataset'?'connection':'dataset';
  const parents=items.filter(a=>a.kind===upstream);
  const parent=parents.find(a=>a.id===(selected?.parent||parentId))||(!selected?parents[0]:undefined);
  const writable=tab==='connection'||catalog?.allowed.includes(upstream);
  const csv=tab==='dataset'&&parent?.config.kind==='csv';
  const sourceConfig=catalog?.sources?.[Number(source)] && source!==''?catalog.sources[Number(source)]:undefined;
  const fields=parent?.latest?.fields||[];
  const numeric=fields.filter(f=>/int|float|double|decimal/.test(f.type));
  const by=group||fields.find(f=>!numeric.includes(f))?.name||fields[0]?.name;
  const metrics=numeric.filter(f=>f.name!==by);
  const calculation=metrics.length?method:'count';
  const names={connection:t('New connection','Koneksi baru'),dataset:t('New dataset','Dataset baru'),pipeline:t('New pipeline','Pipeline baru')};
  const submitText=tab==='connection'?sourceConfig?t('Test & save','Uji & simpan'):t('Save connection','Simpan koneksi')
    :tab==='dataset'?t('Import to Parquet','Impor ke Parquet'):t('Save & run','Simpan & jalankan');

  async function submit(form:HTMLFormElement) {
    const data=new FormData(form);
    await perform(async()=>{
      const params:Record<string,unknown>={kind:tab};
      data.forEach((v,k)=>{if(typeof v==='string') params[k]=v});
      if(selected) Object.assign(params,{id:selected.id,revision:selected.latest?.revision});
      if(tab==='connection') Object.assign(params,{connector:sourceConfig?.kind||'csv',ip:sourceConfig?.ip,database:sourceConfig?.database});
      if(csv&&!params.csv) {
        const file=data.get('file') as File;
        if(!file?.size||file.size>4194304) throw Error('SIZE');
        params.csv=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      }
      const result=await request<{id:string}>(selected?'run':'create',params);
      await reload(result.id);
      setNotice(tab==='connection'?t('Connection saved','Koneksi tersimpan'):t('Parquet published','Parquet diterbitkan'));
    });
  }
  function go(kind:Kind,id?:string,from?:string) {
    if (destinations[kind]!==module) select(destinations[kind]);
    setTool(undefined);
    if(catalog) void perform(()=>choose(catalog,kind,id,from));
  }
  function next(kind:Kind,label:string) {
    return catalog?.allowed.includes(kind)&&<button type="button" className="ol-primary" onClick={()=>go(kind,'',selected?.id)} data-studio={'new-'+kind}>{label}<ArrowRight size={16}/></button>
  }
  const latest=selected?.latest;
  const v=preview?.snapshot;
  if(analyzing&&selected&&v)return <SnapshotAnalysis actor={actor} slug={slug} t={t} asset={selected} snapshot={v} close={()=>setAnalyzing(false)}/>;
  return <div className="os-root" aria-busy={busy}>
    <div className="os-bar">
      <nav aria-label="Data Studio">{catalog?.allowed.map(kind=>{
        const {icon:Icon,label}=sections[kind];
        return <button key={kind} disabled={busy} aria-pressed={!tool&&kind===tab} data-studio={kind} onClick={()=>go(kind)}>
          <Icon size={17}/>{label}<b>{items.filter(a=>a.kind===kind).length}</b>
        </button>
      })}{toolTabs.filter(k=>catalog?.routes.includes(k.route)).map(({key,label,icon:Icon})=>
        <button key={key} data-tool={key} aria-pressed={tool===key} disabled={busy} onClick={()=>{if(destinations[key]!==module) select(destinations[key]);setTool(key);setError('');setNotice('')}}><Icon size={16}/>{label}</button>)}
        {onDesign&&<button data-studio="designer" disabled={busy} onClick={onDesign}><LayoutDashboard size={16}/>Dashboard Designer</button>}
      </nav>
      <div className="os-inline"><HardDrive size={16}/>Parquet · {size(items.reduce((sum,i)=>sum+i.bytes,0))}
        <button className="su-icon" disabled={busy} aria-label={t('Refresh','Muat ulang')} onClick={()=>perform(()=>reload(selected?.id))}><RefreshCw size={16}/></button>
      </div>
    </div>
    <div aria-live="polite">
      {busy?<p>{t('Processing…','Sedang memproses…')}</p>:error?<p role="alert">{error}</p>:notice?<p role="status">✓ {notice}</p>:null}
    </div>
    {catalog&&tool&&<StudioTools key={tool} tool={tool} t={t} data={catalog} request={request}
      update={setCatalog} perform={perform} busy={busy} open={id=>go('pipeline',id)}/>}
    {catalog&&!tool&&<fieldset disabled={busy} className="os-grid">
      <aside>
        {writable&&<button className="su-back" data-studio="new" onClick={()=>go(tab,'')}><Plus size={16}/>{names[tab]}</button>}
        {visible.map(item=><button key={item.id} aria-pressed={selected?.id===item.id} className="os-item" onClick={()=>perform(()=>show(item))}>
          <strong>{item.name}</strong>
          <span>{item.latest?'v'+item.latest.revision+' · '+item.latest.row_count.toLocaleString()+' '+t('rows','baris')+' · '+size(item.latest.bytes):item.kind==='pipeline'?'Spark · '+t('No output','Belum ada hasil'):connectorName(item.config.kind)}</span>
        </button>)}
        {!visible.length&&<p>{t('Nothing here yet.','Belum ada data.')}</p>}
      </aside>
      <section key={tab+(selected?.id||'new')+(latest?.revision||'')}>
        {!selected?<form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
          <h2>{names[tab]}</h2>
          {!writable?<p>{t('No data available for your access.','Belum ada data sesuai akses Anda.')}</p>
          :tab!=='connection'&&!parent?<><p>{tab==='dataset'?t('Create a connection first.','Buat koneksi terlebih dahulu.'):t('Import a dataset first.','Impor dataset terlebih dahulu.')}</p>
            <button className="su-back" type="button" onClick={()=>go(upstream)}>{sections[upstream].label}<ArrowRight size={15}/></button></>:<>
          <label>{t('Name','Nama')}<input required maxLength={80} autoComplete="off" name="name" placeholder={tab==='connection'?'Branch CSV':tab==='dataset'?'Daily Tracking':'Revenue by Branch'}/></label>
          {tab==='connection'?<>
            <label>{t('Source','Sumber')}<select value={source} onChange={e=>setSource(e.target.value)}>
              <option value="">CSV · {t('File upload','Unggah berkas')}</option>
              {catalog.sources?.map((s,i)=><option key={i} value={i}>{connectorName(s.kind)} · {s.ip} / {s.database}</option>)}
            </select></label>
            {sourceConfig?<><label>Username<input required name="username" autoComplete="off"/></label>
              <label>Password<input required type="password" name="password" autoComplete="new-password"/></label></>
              :<p>{t('Name this source, then upload a CSV when you create a dataset. SQL sources require local administrator setup.','Beri nama sumber ini, lalu unggah CSV saat membuat dataset. Sumber SQL perlu diatur oleh admin lokal.')}</p>}
          </>:<>
            <label>{sections[upstream].label}<select name="parent" value={parent?.id} onChange={e=>{setParent(e.target.value);setGroup('')}}>
              {parents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
            </select></label>
            {tab==='dataset'?csv?<CsvFile t={t}/>:<><label>Schema<input name="schema" required key={parent?.id} defaultValue={parent?.config.kind==='sqlserver'?'dbo':'public'}/></label>
              <label>{t('Table','Tabel')}<input name="table" required/></label></>
            :<div className="os-selects" key={parent?.id}>
              <label>{t('Group by','Kelompokkan')}<select name="group" required value={by} onChange={e=>setGroup(e.target.value)}>{fields.map(f=><option key={f.name}>{f.name}</option>)}</select></label>
              <label>{t('Calculation','Perhitungan')}<select name="method" value={calculation} onChange={e=>setMethod(e.target.value)}>
                <option value="sum" disabled={!metrics.length}>{t('Sum','Jumlahkan')}</option><option value="count">{t('Row count','Hitung baris')}</option></select></label>
              {calculation==='sum'&&<label>{t('Value','Nilai')}<select name="metric" required>{metrics.map(f=><option key={f.name}>{f.name}</option>)}</select></label>}
            </div>}
          </>}
          <button type="submit" data-studio="save" className="ol-primary">{submitText}<ArrowRight size={16}/></button>
          </>}
        </form>:<>
          <div className="os-bar"><h2>{selected.name}</h2>
            {tab==='connection'?next('dataset',names.dataset):tab==='dataset'&&next('pipeline',names.pipeline)}
          </div>
          {tab==='connection'?<>
            <p>{connectorName(selected.config.kind)} · {selected.config.database||t('Upload a file for each dataset.','Unggah berkas untuk setiap dataset.')}</p>
            <div className="os-children">{items.filter(a=>a.parent===selected.id).map(a=><button className="su-back" key={a.id} onClick={()=>go('dataset',a.id)}><Table2 size={16}/>{a.name}<ArrowRight size={15}/></button>)}</div>
          </>:<>
            <div className="os-inline">
              {parent&&<button className="su-link" onClick={()=>go(upstream,parent.id)}>{parent.name}</button>}
              {tab==='pipeline'&&<span>{selected.config.method==='count'?t('Row count','Jumlah baris'):selected.config.method+' '+selected.config.metric} · {selected.config.group}</span>}
              {selected.config.table&&<span>{selected.config.schema}.{selected.config.table}</span>}
              {tab==='pipeline'&&parent&&latest?.source_snapshot!==parent.latest?.id&&<small>{t('Newer input available','Sumber sudah diperbarui')}</small>}
            </div>
            {preview&&v&&<>
              <div className="os-bar">
                <div><small>PARQUET · {size(v.bytes)}</small><p>{v.row_count.toLocaleString()} {t('rows','baris')} · {v.fields.length} {t('columns','kolom')}</p></div>
                <button type="button" className="su-back" data-studio="analyze" onClick={()=>setAnalyzing(true)}>Analyze ↗</button>
                <label>{t('Version history','Riwayat versi')}
                  <select value={v.id} onChange={e=>{const version=e.target.value;void perform(()=>show(selected,version))}}>
                    {preview.history.map(h=><option key={h.id} value={h.id}>v{h.revision} · {new Date(h.created_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB</option>)}
                  </select></label>
              </div>
              <div className="os-preview"><table><thead><tr>{v.fields.map(f=><th key={f.name}>{f.name}<span>{f.type}</span></th>)}</tr></thead>
                <tbody>{preview.rows.map((row,i)=><tr key={i}>{row.map((c,j)=><td key={j}>{c??'—'}</td>)}</tr>)}</tbody></table></div>
              {v.row_count>20&&<p>{t('Showing the first 20 rows.','Menampilkan 20 baris pertama.')}</p>}
            </>}
            {selected.config.engine==='spark'&&catalog.routes.includes('ETL & Pipelines')?
              <button className="su-back" onClick={()=>setTool('spark')}>Spark Designer <ArrowRight size={16}/></button>:
              writable&&<form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
              {csv?<details><summary>{t('Import a new version','Impor versi baru')}</summary><p>{t('Upload the entire dataset. The previous version remains available in history.','Unggah dataset lengkap. Versi sebelumnya tetap tersedia di riwayat.')}</p><CsvFile t={t}/>
                <button data-studio="run" className="su-back" type="submit">{t('Publish new version','Terbitkan versi baru')}</button></details>:
              <button data-studio="run" className="su-back" type="submit"><Play size={15}/>{tab==='pipeline'?t('Run latest dataset','Jalankan dengan dataset terbaru'):t('Publish new version','Terbitkan versi baru')}</button>}
            </form>}
          </>}
        </>}
      </section>
    </fieldset>}
  </div>
}
