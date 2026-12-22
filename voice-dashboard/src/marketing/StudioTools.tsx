import { coreConfirm } from '../components/coreDialog';
import { useEffect, useState } from 'react';
import { CalendarClock, ChartNoAxesCombined, Check, CirclePause, Play, Plus, ShieldCheck, Workflow } from 'lucide-react';
import { SharedChart } from '../dataStudio/visualization/SharedChart';
import type { Catalog, Props } from './OrganizationStudio';

export const toolTabs=[
  {key:'spark',route:'ETL & Pipelines',label:'Spark Designer',icon:Workflow},
  {key:'schedule',route:'Scheduler',label:'Scheduler',icon:CalendarClock},
  {key:'check',route:'Data Forensics',label:'Data Forensics',icon:ShieldCheck},
  {key:'chart',route:'Chart Library',label:'Chart Library',icon:ChartNoAxesCombined},
] as const;
export type ToolKey=typeof toolTabs[number]['key'];
type T=Props['t'];
type Config={group?:string;method?:string;metric?:string;filter?:string;value?:string;style?:string;task?:string;keys?:string[];frequency?:string;time?:string;day?:string};
type Plan={id:string;name:string;kind:ToolKey;asset:string;config:Config;enabled:boolean;due?:string};
type Example={issue:string;key:string[];values?:{field:string;before:string;after:string}[];row?:number;first?:number;version?:number};
type Result={revision:number;rows:number;state?:string;error?:string;duplicates:number;missing:number;oldDuplicates:number;oldMissing:number;changed:number;added:number;removed:number;examples:Example[]};
type Job={id:string;plan?:string;asset:string;status:string;created_at:string;finished?:string;reviewed_at?:string;result?:Result};
export type Extra={plans:Plan[];routes:string[];runs:Job[]};
type Plot={revision:number;points:{label:string;value:number}[];total:number};
type Request=<R>(op:string,params?:Record<string,unknown>)=>Promise<R>;
type Inputs={data:Catalog;tool:ToolKey;t:T;busy:boolean;request:Request;perform:(fn:()=>Promise<void>)=>Promise<void>;update:(data:Catalog)=>void;open:(id:string)=>void};
const colors=['#62ddff','#79efbb','#a399ff','#ffc565','#e99dcd','#5a96ff'];
const stamp=(value:string)=>new Date(value).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'})+' WIB';
const fmt=(v:number)=>v.toLocaleString('id-ID',{maximumFractionDigits:3});
const wibDays=['Senin','Selasa','Rabu','Kamis','Jumat','Sabtu','Minggu'];

function PlotPanel({plot,style,t}:{plot:Plot;style?:string;t:T}){
  const kind=style==='pie'||style==='line'||style==='area'?style:'column';
  return <>
    <small>PARQUET · v{plot.revision} · {plot.total} {t('categories','kategori')}</small>
    <div className="os-plot"><SharedChart kind={kind} height={310}
      rows={plot.points.map(p=>({dimension:p.label,series:null,value:p.value}))}/></div>
    {plot.total>40&&<p>{t('Showing 40 categories only.','Hanya 40 kategori ditampilkan.')}</p>}
    <div className="os-legend">{plot.points.map(({label,value},i)=><span key={i}><i style={{background:colors[style==='pie'?i%colors.length:0]}}/>{label} <b>{fmt(value)}</b></span>)}</div>
  </>
}

function History({jobs,t,review}:{jobs:Job[];t:T;review:(id:string)=>void}){
  const titles:Record<string,string>={changes:t('Changes detected','Perubahan ditemukan'),invalid:t('Check row keys','Periksa kunci baris'),baseline:t('First version','Versi pertama'),clean:t('No changes','Tidak ada perubahan'),queued:t('Queued','Dalam antrean'),running:t('Running','Berjalan'),failed:t('Failed','Gagal'),done:t('Completed','Selesai')};
  const issues:Record<string,string>={missing:t('Empty key','Kunci kosong'),duplicate:t('Duplicate','Ganda'),added:t('Added','Baru'),removed:t('Removed','Hilang'),changed:t('Changed','Berubah')};
  return <div className="os-history"><small>{t('RUN HISTORY','RIWAYAT PROSES')}</small>
    {!jobs.length&&<p>{t('No runs yet.','Belum ada proses.')}</p>}
    {jobs.map((job,i)=>{
      const r=job.result;
      return <details key={job.id} open={!i} data-run={job.status}>
        <summary><strong data-state={r?.state||job.status}>{titles[r?.state||job.status]}</strong> · {stamp(job.created_at)}</summary>
        {r?.error?<p role="alert">{r.error} · {t('Check access, input and fields.','Periksa izin, data sumber dan kolom.')}</p>:r?<div>
          <p>v{r.revision} · {fmt(r.rows)} {t('rows','baris')} {job.finished&&' · '+stamp(job.finished)}</p>
          {r.state==='baseline'&&<p>{t('A second version is needed to compare changes.','Perbandingan memerlukan versi kedua.')}</p>}
          {r.state==='invalid'&&<p>{t('Comparison stopped. Duplicate or empty keys','Perbandingan dihentikan. Kunci ganda atau kosong')} · v{r.revision} {r.duplicates+r.missing} {r.revision>1&&' · v'+(r.revision-1)+' '+(r.oldDuplicates+r.oldMissing)}</p>}
          {r.changed!=null&&<div className="os-legend">{[r.added,r.changed,r.removed].map((n,k)=><span key={k}>{issues[['added','changed','removed'][k]]} <b>{fmt(n)}</b></span>)}</div>}
          {r.examples?.length>0&&<div className="os-diffs">
            <small>{t('Up to 10 examples · 5 fields per row','Maks. 10 contoh · 5 kolom per baris')}</small>
            {r.examples.map((e,j)=><p key={j}><b>{issues[e.issue]}</b> · {e.key.join(' / ')}
              {e.row&&' · v'+e.version+' #'+e.row+(e.first?' ↔ #'+e.first:'')}
              {e.values?.map(d=><span key={d.field}>{d.field} · {d.before} → {d.after}</span>)}</p>)}
          </div>}
          {r.state&&job.reviewed_at?<p>✓ {t('Reviewed','Ditinjau')} · {stamp(job.reviewed_at)}</p>:
            r.state&&<button className="su-back" onClick={()=>review(job.id)}><Check size={15}/>{t('Mark reviewed','Tandai ditinjau')}</button>}
        </div>:<p>{t('Updates automatically. You can close this window.','Status diperbarui otomatis. Jendela ini boleh ditutup.')}</p>}
      </details>
    })}
  </div>
}

export default function StudioTools({data,tool,t,busy,request,perform,update,open}:Inputs){
  const spark=tool==='spark', chart=tool==='chart', schedule=tool==='schedule';
  const plans:Plan[]=spark?data.assets.filter(a=>a.kind==='pipeline'&&a.config.engine==='spark').map(a=>({id:a.id,kind:'spark',name:a.name,config:a.config,asset:a.parent!,enabled:true})):data.plans.filter(p=>p.kind===tool);
  const [id,select]=useState(plans[0]?.id||'');
  const [source,setSource]=useState('');
  const [task,setTask]=useState('run');
  const [filter,setFilter]=useState('');
  const [group,setGroup]=useState('');
  const [method,setMethod]=useState('sum');
  const [weekly,setWeekly]=useState(false);
  const [plot,setPlot]=useState<Plot>();
  const [plotError,setPlotError]=useState(false);
  const selected=plans.find(p=>p.id===id);
  const canCheck=data.routes.includes('Data Forensics');
  const check=tool==='check'||schedule&&task==='check';
  const options=data.assets.filter(a=>a.latest&&(!spark||a.kind==='dataset')&&(!schedule||check||
    (a.kind==='pipeline'?data.allowed.includes('dataset'):data.allowed.includes('connection')&&a.config.table)));
  const input=selected?data.assets.find(a=>a.id===selected.asset):options.find(a=>a.id===source)||options[0];
  const fields=input?.latest?.fields||[];
  const numeric=fields.filter(f=>/^(u?int|float|double|decimal)/.test(f.type));
  const by=group||fields.find(f=>!numeric.includes(f))?.name||fields[0]?.name;
  const metrics=numeric.filter(f=>f.name!==by);
  const calc=metrics.length?method:'count';
  const output=data.assets.find(a=>a.id===id)?.latest;
  const jobs=data.runs.filter(r=>spark?!r.plan&&r.asset===id:r.plan===id);
  const pending=jobs.some(r=>['queued','running'].includes(r.status));
  const config=selected?.config;
  const title=toolTabs.find(x=>x.key===tool)!.label;
  const days=t('EN','ID')==='EN'?['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']:wibDays;
  useEffect(()=>{
    if(!selected||chart||busy||(!pending&&!schedule))return;

    const handle=setTimeout(()=>void perform(async()=>{
      const next=await request<Catalog>('list');
      update(next);
    }),pending?3000:15000);
    return ()=>clearTimeout(handle);
  },[data,id,busy]);
  useEffect(()=>{
    let live=true;
    setPlot(undefined);setPlotError(false);
    if(chart&&selected) request<Plot>('chart',{id}).then(v=>{if(live)setPlot(v)}).catch(()=>{if(live)setPlotError(true)});
    return ()=>{live=false};
  },[data,id]);
  function run(op:string,params:Record<string,unknown>){
    void perform(async()=>{
      const result=await request<{id:string}>(op,params);
      const next=await request<Catalog>('list');
      update(next);
      if(op==='save'||op==='spark')select(result.id);
      if(op==='remove')select('');
    });
  }
  function reset(){setSource('');setGroup('');setFilter('');setMethod('sum')}
  function submit(form:HTMLFormElement){
    const values=new FormData(form);
    const params:Record<string,unknown>={kind:tool,keys:values.getAll('keys')};
    values.forEach((v,k)=>{if(k!=='keys')params[k]=v});
    run(spark?'spark':'save',params);
  }

  return <fieldset disabled={busy} className="os-grid os-tools">
    <aside>
      <button className="su-back" data-tool-new={tool} onClick={()=>{select('');reset();setTask('run');setWeekly(false)}}><Plus size={15}/>{t('New','Buat baru')}</button>
      {plans.map(p=><button className="os-item" key={p.id} data-plan={p.kind} aria-pressed={p.id===id} onClick={()=>select(p.id)}>
        <strong>{p.name}</strong><span>{schedule?(p.enabled?p.config.time+' WIB':t('Paused','Dijeda')):p.config.style||p.config.keys?.join(' · ')||p.config.method+' · '+p.config.group}</span>
      </button>)}
    </aside>
    <section key={id}>
      {!selected?<form onSubmit={e=>{e.preventDefault();submit(e.currentTarget)}}>
        <h2>{title}</h2>
        {schedule&&<label>{t('Action','Tindakan')}<select name="task" value={task} onChange={e=>{reset();setTask(e.target.value)}}>
          <option value="run">{t('Run pipeline or refresh SQL table','Jalankan pipeline atau perbarui tabel SQL')}</option>
          {canCheck&&<option value="check">Data Forensics</option>}
        </select></label>}
        {!input?<p>{t('No eligible source. Check access and publish a dataset or pipeline first.','Belum ada sumber yang sesuai. Periksa akses dan terbitkan dataset atau pipeline dahulu.')}</p>:<>
          <label>{t('Name','Nama')}<input name="name" required maxLength={80} placeholder={title}/></label>
          <label>{t('Source','Sumber')}<select name="asset" value={input.id} onChange={e=>{reset();setSource(e.target.value)}}>
            {options.map(o=><option value={o.id} key={o.id}>{o.name} · {o.kind} · v{o.latest?.revision}</option>)}</select></label>
          {spark&&<>
            <div className="os-flow"><span>{input.name}</span>→<span>{filter||t('All rows','Semua baris')}</span>→<span>{calc} · {by}</span>→<span>Parquet</span></div>
            <div className="os-selects"><label>{t('Filter by','Filter kolom')}<select name="filter" value={filter} onChange={e=>setFilter(e.target.value)}>
              <option value="">{t('All rows','Semua baris')}</option>{fields.map(f=><option key={f.name}>{f.name}</option>)}
            </select></label>{filter&&<label>{t('Equals','Sama dengan')}<input name="value" required maxLength={150}/></label>}</div>
          </>}
          {(spark||chart)&&<div className="os-selects">
            <label>{t('Group by','Kelompokkan')}<select name="group" value={by} onChange={e=>setGroup(e.target.value)}>{fields.map(f=><option key={f.name}>{f.name}</option>)}</select></label>
            <label>{t('Calculation','Perhitungan')}<select name="method" value={calc} onChange={e=>setMethod(e.target.value)}>
              {(spark?['sum','count','avg','min','max']:['sum','count']).map(m=><option key={m} value={m} disabled={!metrics.length&&m!=='count'}>{m.toUpperCase()}</option>)}
            </select></label>
            {calc!=='count'&&<label>{t('Value','Nilai')}<select name="metric">{metrics.map(f=><option key={f.name}>{f.name}</option>)}</select></label>}
          </div>}
          {chart&&<label>{t('Chart type','Jenis grafik')}<select name="style"><option value="bar">Bar</option><option value="line">Line</option><option value="area">Area</option><option value="pie">Pie</option></select></label>}
          {check&&<>
            <p>{t('Select columns that identify one row. Compare the last two published versions. This audit does not block publication.','Pilih kombinasi kolom yang mengenali satu baris. Bandingkan dua versi terbitan terakhir. Audit ini tidak menahan penerbitan data.')}</p>
            <div key={input.id} className="os-keys">{fields.map(f=><label key={f.name} className="ol-check"><input type="checkbox" value={f.name} name="keys"/>{f.name}</label>)}</div>
          </>}
          {schedule&&<div className="os-selects">
            <label>{t('Frequency','Frekuensi')}<select name="frequency" onChange={e=>setWeekly(e.target.value==='weekly')}>
              <option value="daily">{t('Daily','Harian')}</option><option value="weekly">{t('Weekly','Mingguan')}</option></select></label>
            {weekly&&<label>{t('Day','Hari')}<select name="day">{days.map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>}
            <label>{t('Time','Jam')} · WIB<input type="time" required name="time" defaultValue="07:00"/></label>
          </div>}
          <button className="ol-primary" type="submit" data-save={tool}>{chart||schedule?t('Save','Simpan'):t('Save & run','Simpan & jalankan')}</button>
        </>}
      </form>:<>
        <div className="os-bar"><h2>{selected.name}</h2><small>{title}</small></div>
        <div className="os-flow"><span>{input?.name} · v{input?.latest?.revision}</span>
          {config?.filter&&<>→<span>{config.filter} = {config.value}</span></>}
          {config?.method&&<>→<span>{config.method.toUpperCase()} {config.metric} · {config.group}</span></>}
          {config?.keys&&<>→<span>Data Forensics · {config.keys.join(' + ')}</span></>}
          {spark&&<>→<span>Parquet {output&&'v'+output.revision}</span></>}
        </div>
        {schedule&&<p>{config?.frequency==='weekly'?days[Number(config.day)]:t('Daily','Harian')} · {config?.time} WIB · {selected.enabled?t('Next run','Berikutnya')+' '+stamp(selected.due!):t('Paused','Dijeda')}</p>}
        {chart?<>
          {plot?<PlotPanel plot={plot} style={config?.style} t={t}/>:<p>{plotError?t('Unable to load chart.','Grafik gagal dimuat.'):t('Loading…','Memuat…')}</p>}
          <button className="su-link" onClick={async ()=>{if(await coreConfirm(t('Delete this chart?','Hapus grafik ini?')))run('remove',{id})}}>{t('Delete chart','Hapus grafik')}</button>
        </>:<>
          <div className="os-inline">
            <button className="ol-primary" data-tool-run disabled={pending||spark&&!input} onClick={()=>spark?run('spark',{asset:id}):run('execute',{id})}><Play size={15}/>{t('Run now','Jalankan sekarang')}</button>
            {schedule&&<button className="su-back" onClick={()=>run('toggle',{id})}><CirclePause size={15}/>{selected.enabled?t('Pause','Jeda'):t('Resume','Aktifkan')}</button>}
            {spark&&output&&<button className="su-back" onClick={()=>open(id)}>{t('View output','Lihat hasil')}</button>}
          </div>
          <History jobs={jobs} t={t} review={job=>run('review',{id:job})}/>
        </>}
      </>}
    </section>
  </fieldset>
}
