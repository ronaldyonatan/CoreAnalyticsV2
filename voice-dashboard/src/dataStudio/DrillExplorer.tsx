import {useEffect,useEffectEvent,useRef,useState} from 'react';
import {requestAnalysis,isDate,isNumber,type Meta,type Pivot,type Sheet,type Field,type Scope} from './datasetAnalysis';
import {nativeConnectionsBase} from './datasetCatalog';
import {defaultChartProperties} from './visualization/chartTypes';
import {calendarData,calendarMonths,supportsPanel3D} from './visualization/panelConfig';
import {Chart3DFullscreen,isChart3DSupported} from './chart3d/Chart3DFullscreen';
import {calendarPoint,type ChartPoint} from './dashboardInteractions';
import type {ChartConfig,ChartResult,SavedChart} from './visualization/chartTypes';
import {SharedChart} from './visualization/SharedChart';
import './drill-explorer.css';

const kinds=['column','bar','line','area','donut','pie','table'] as const;
type Level={name:string;unit:string;title:string;kind:typeof kinds[number];agg:string;measure:string};
export type Exploration={levels:Level[];fields:string[]};
export type AnalysisLoader=typeof requestAnalysis;
const units={raw:'Nilai asli',year:'Tahun',quarter:'Kuartal',month:'Bulan',day:'Hari'};
function periodEnd(start:string,unit:string){
  const d=new Date(start+'T00:00:00Z');
  if(unit==='day')return start;
  d.setUTCMonth(d.getUTCMonth()+(unit==='year'?12:unit==='quarter'?3:1),0);
  return d.toISOString().slice(0,10);
}

type Props={inline?:boolean;show3D?:()=>void;active?:ChartPoint;title:string;config:ChartConfig;columns:Field[];data?:ChartResult;path?:Exploration;
  aggregate?:(query:ChartConfig,signal:AbortSignal)=>Promise<ChartResult>;catalog:SavedChart[];save?:(p:Exploration)=>void;close:()=>void;load?:AnalysisLoader};
export default function DrillExplorer({inline,show3D,active,title,config,columns,data,path,catalog,save,close,load,aggregate}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState<Exploration>(()=>({levels:path?.levels??[],fields:aggregate?[]:path?.fields??[]}));
  const [editing,setEditing]=useState(!!save);
  const [three,setThree]=useState(false);
  const direct=useRef(false);
  const can3D=config.panel?supportsPanel3D(config.panel,config.properties):isChart3DSupported(config.chart_type);
  function tablePoint():ChartPoint|undefined{
    if(active)return active;
    if(config.panel?.type!=='calendar_combo')return {column:'',value:'Semua'};
    if(!data)return;
    if(config.properties?.calendarGrain==='month'){
      const y=calendarMonths(data.rows,config.panel.divisor)?.year;
      if(y)return {column:config.dimension,value:y,period:{from:y+'-01-01',to:(Number(y)+1)+'-01-01'}};
      return;
    }
    const month=calendarData(data.rows,config.panel)?.period;
    if(month)return calendarPoint(config.dimension,month,'month',0);
  }
  function showTable(){
    if(!point){
      const p=tablePoint();
      if(!p)return;
      direct.current=true;
      setPoint(p);
    }
    setThree(false);setResult(undefined);setError('');setPage(1);setDetail(true);
  }
  const [full,setFull]=useState(false);
  const [point,setPoint]=useState<ChartPoint>();
  const [trail,setTrail]=useState<Scope[]>([]);
  const [detail,setDetail]=useState(false);
  const [page,setPage]=useState(1);
  const [search,setSearch]=useState('');
  const [field,setField]=useState('');
  const [needle,setNeedle]=useState('');
  const [limited,setLimited]=useState(false);
  const [error,setError]=useState('');
  const [meta,setMeta]=useState<Meta>();
  const [result,setResult]=useState<Sheet|Pivot>();
  const drag=useRef(-1);
  const crumbs=useRef<HTMLElement>(null);
  useEffect(()=>{
    const nav=crumbs.current;
    if(nav)nav.scrollLeft=nav.scrollWidth;
  },[point,trail]);
  const {levels,fields}=draft;
  const level=levels[trail.length];
  const root=!point;
  const url=load?config.dataset_id:nativeConnectionsBase+'/analyze/'+(config.dataset_kind==='STORED'?'stored':'etl')+'/'+encodeURIComponent(config.dataset_id);
  const [retry,setRetry]=useState(0);
  const queryKey=JSON.stringify(config);
  // Fullscreen providers create new objects on dashboard renders. Only query changes
  // should restart a read, not hover, layout or animation updates.
  const currentQuery=useEffectEvent(()=>({config,aggregate,read:load??requestAnalysis}));
  const sourceMode=aggregate?'aggregate':load?'organization':'native';
  useEffect(()=>{if(inline)return;const el=dialog.current!;el.showModal();return ()=>el.close()},[inline]);
  useEffect(()=>{
    if(editing||!point)return;
    const controller=new AbortController(),signal=controller.signal;
    setResult(undefined);setError('');
    const {config,aggregate,read}=currentQuery();
    let timer:number|undefined;
    async function run(){
      if(aggregate){
        if(!level||detail||level.unit!=='raw'||level.agg==='distinct')throw Error('FIELD');
        const filters=config.filters.slice();
        if(point?.period)filters.push({column:point.column,operator:'gte',value:point.period.from},{column:point.column,operator:'lt',value:point.period.to});
        else if(point?.column)filters.push({column:point.column,...(point.predicate??{operator:'eq',value:point.value})});
        for(const item of trail){
          if(item.value==null||item.value==='(NULL)')throw Error('FIELD');
          filters.push({column:item.name,operator:'eq',value:item.value});
        }
        const r=await aggregate({...config,filters,measure:level.measure,aggregation:level.agg as ChartConfig['aggregation'],
          panel:undefined,series:'',dimension:level.name,chart_type:level.kind,limit:250,sort:'dimension_asc'},signal);
        if(signal.aborted||r.is_sample)throw Error('INCOMPLETE');
        setLimited(r.truncated);
        setResult({mode:'pivot',matched:0,columnKeys:[[]],rowKeys:r.rows.map(row=>[row.dimension]),
          cells:r.rows.map(row=>[[row.value==null?null:String(row.value)]])});
        return;
      }
      if(!meta){const m=await read<Meta>(url,signal);if(!signal.aborted)setMeta(m);return}
      const filters=config.filters.map(f=>({name:f.column,op:f.operator==='neq'?'ne':f.operator==='contains'?'chart_contains':f.operator,value:f.value}));
      if(point?.period)filters.push({name:point.column,op:'gte',value:point.period.from},{name:point.column,op:'lt',value:point.period.to});
      else if(point?.column)filters.push({name:point.column,op:point.predicate?.operator??'eq',value:point.predicate?.value??point.value});
      if(detail&&needle)filters.push({name:field||fields[0],op:'contains',value:needle});
      if(filters.some(f=>!meta.fields.some(c=>c.name===f.name)))throw Error('FIELD');
      const spec=detail?{mode:'sheet',fields,page,sort:null,filters,scope:trail}
        :{mode:'pivot',rows:[{name:level.name,unit:level.unit}],columns:[],values:[{name:level.measure||null,agg:level.agg}],filters,scope:trail};
      const res=await read<Sheet|Pivot>(url,signal,{version:meta.version,spec});
      if(!signal.aborted)setResult(res);
    }
    function attempt(n:number){
      void run().catch(e=>{
        if(signal.aborted)return;
        if(e.message==='ANALYZE_BUSY'&&n<3){
          timer=window.setTimeout(()=>attempt(n+1),600*2**n);
          return;
        }
        setError(e.message==='ANALYZE_BUSY'?'Layanan data sedang sibuk. Coba lagi sebentar lagi.':
      e.message==='ANALYZE_STALE'?'Versi dataset berubah. Muat ulang rincian.':
      e.message==='ANALYZE_LIMIT'?'Kategori terlalu banyak. Persempit filter atau pilih tingkat lain.':
      e.message==='ANALYZE_DENIED'||e.message==='FORBIDDEN'?'Akses analisis dataset diperlukan.':e.message==='FIELD'?'Filter memakai kolom yang tidak tersedia pada data sumber.':
      'Rincian tidak dapat dibuka. Periksa kolom, izin dataset, dan versi data lalu coba lagi.')});
    }
    timer=window.setTimeout(()=>attempt(0),100);
    return ()=>{window.clearTimeout(timer);controller.abort()};
  },[editing,point,trail,detail,meta,url,sourceMode,page,needle,field,level,fields,queryKey,retry]);
  function reset(){direct.current=false;setThree(false);setTrail([]);setPoint(undefined);setDetail(false);setPage(1);setSearch('');setNeedle('');setField('');setResult(undefined);setError('')}
  function start(p:ChartPoint){
    if(p.value==='(NULL)'||(!levels.length&&!fields.length))return;
    setThree(false);setPoint(p);setDetail(!levels.length);setError('');
  }
  function back(n:number){
    if(direct.current||n<0){reset();return}
    setError('');setResult(undefined);setDetail(false);setTrail(trail.slice(0,n));setPage(1);setNeedle('');setSearch('');
  }
  function select(value:string|null){
    if(aggregate && (value===null||value==='(NULL)'))return;
    if(!levels[trail.length+1]&&!fields.length)return;
    const next:Scope={name:level.name,value};
    if(value&&level.unit!=='raw')next.end=periodEnd(value,level.unit);
    setResult(undefined);setTrail([...trail,next]);setDetail(!levels[trail.length+1]);
  }
  function patch(i:number,change:Partial<Level>){setDraft({...draft,levels:levels.map((l,j)=>j===i?{...l,...change}:l)})}
  function move(i:number,j:number){
    if(i<0||j<0||j>=levels.length||i===j)return;
    const next=levels.slice();next.splice(j,0,...next.splice(i,1));setDraft({...draft,levels:next});
  }
  const available=catalog.filter(c=>c.config.dataset_id===config.dataset_id&&c.config.dataset_kind===config.dataset_kind&&
    !c.config.panel&&!c.config.series&&!c.config.filters.length&&kinds.some(k=>k===c.config.chart_type)&&columns.some(f=>f.name===c.config.dimension));
  function add(name:string,chart?:SavedChart){
    const c=chart?.config;
    const base=!config.panel&&config.measure&&columns.some(f=>f.name===config.measure)?config:undefined;
    setDraft({...draft,levels:[...levels,{name,title:chart?.name??name,unit:'raw',kind:kinds.find(k=>k===c?.chart_type)??'column',
      agg:c?.aggregation??base?.aggregation??'count',measure:c?.measure??base?.measure??''}]});
  }
  const rows=result?.mode==='pivot'?result.rowKeys.flatMap((key,i)=>key.length?[{dimension:key[0]??'(NULL)',series:null,value:Number(result.cells[i][0]?.[0]??0)}]:[]):[];
  const valid=levels.every(l=>l.title.trim()&&columns.some(f=>f.name===l.name)&&(!l.measure?l.agg==='count':columns.some(f=>f.name===l.measure)));
  const content=<>
    {!inline&&<div className="dx-tab"><span aria-hidden="true">◇</span> Drill Path
      <button aria-label="Tutup Drill Path" onClick={close}>×</button></div>}
    <header><div><small>COREANALYTICS　 /　 {editing?'DESIGNER':inline?'2D Drill':'EXPLORE'}</small><h2 title={title}>{title}</h2></div>
      {save&&<button disabled={editing&&(!valid||!data||!levels.length&&!fields.length)} onClick={()=>{reset();setEditing(!editing)}}>{editing?'Pratinjau':'Edit Drill Path'}</button>}
      {inline?(show3D&&<button onClick={show3D}>3D</button>):<button onClick={()=>setFull(!full)}>{full?'Perkecil':'⛶ Layar penuh'}</button>}</header>
    {editing&&save?<><section><h3>01　Grafik utama　/　{title}</h3>
      <p>Pilih titik pada grafik untuk masuk ke tingkat berikutnya. Filter dashboard tetap berlaku.</p>
      {levels.map((l,i)=><article key={i} draggable onDragStart={()=>drag.current=i} onDragEnd={()=>drag.current=-1} onDragOver={e=>e.preventDefault()} onDrop={()=>move(drag.current,i)}>
        <strong>⠿　{String(i+2).padStart(2,'0')}</strong>
        <input aria-label="Judul tingkat" maxLength={128} value={l.title} onChange={e=>patch(i,{title:e.target.value})}/>
        <select aria-label="Dimensi" value={l.name} onChange={e=>patch(i,{name:e.target.value,unit:'raw'})}>{columns.map(f=><option key={f.name}>{f.name}</option>)}</select>
        {!aggregate&&columns.some(f=>f.name===l.name&&isDate(f))&&<select aria-label="Periode" value={l.unit} onChange={e=>patch(i,{unit:e.target.value})}>{Object.entries(units).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select>}
        <select aria-label="Jenis grafik" value={l.kind} onChange={e=>patch(i,{kind:e.target.value as Level['kind']})}>{kinds.map(k=><option key={k} value={k}>{k==='table'?'Tabel ringkasan':k}</option>)}</select>
        <select aria-label="Agregasi" value={l.agg} onChange={e=>patch(i,{agg:e.target.value,measure:''})}>{['count','distinct','sum','avg','min','max'].filter(k=>!aggregate||k!=='distinct').map(k=><option key={k}>{k}</option>)}</select>
        <select aria-label="Metrik" value={l.measure} onChange={e=>patch(i,{measure:e.target.value})}><option value="">{l.agg==='count'?'Semua baris':'Pilih metrik'}</option>{columns.filter(f=>['count','distinct'].includes(l.agg)||isNumber(f)).map(f=><option key={f.name}>{f.name}</option>)}</select>
        <button disabled={!i} onClick={()=>move(i,i-1)}>↑</button><button disabled={i===levels.length-1} onClick={()=>move(i,i+1)}>↓</button>
        <button onClick={()=>setDraft({...draft,levels:levels.filter((_,j)=>j!==i)})}>Hapus</button>
      </article>)}
      <nav><select aria-label="Tambah tingkat" disabled={levels.length>=8} value="" onChange={e=>add(e.target.value)}><option value="">＋ Buat tingkat dari kolom</option>{columns.map(f=><option key={f.name}>{f.name}</option>)}</select>
      <select aria-label="Chart Library" disabled={!available.length||levels.length>=8} value="" onChange={e=>{const c=available.find(x=>x.chart_id===e.target.value)!;add(c.config.dimension,c)}}><option value="">＋ Salin dari Chart Library</option>{available.map(c=><option key={c.chart_id} value={c.chart_id}>{c.name}</option>)}</select></nav>
      <p>Maksimal 8 tingkat. Library menyalin dimensi, metrik dan jenis grafik sederhana tanpa filter dari dataset yang sama.</p>
      {aggregate&&<p>Sumber ini hanya mendukung grafik agregat. Gunakan dataset tersimpan dengan izin Analyze untuk membuka baris detail.</p>}
      {!aggregate&&<><h3>Tabel data mentah　/　{fields.length} kolom</h3>
      <p>Pilih hingga 30 kolom untuk menampilkan baris asli tanpa agregasi. Tanpa tingkat grafik tambahan, klik kategori langsung membuka tabel. Kosongkan pilihan untuk menonaktifkannya.</p>
      <nav>{columns.length<=30&&<button onClick={()=>setDraft({...draft,fields:columns.map(f=>f.name)})}>Pilih semua kolom</button>}
        <button onClick={()=>setDraft({...draft,fields:[]})}>Kosongkan</button></nav>
      <div className="dx-fields">{columns.map(f=><label key={f.name}><input type="checkbox" checked={fields.includes(f.name)} disabled={fields.length>=30&&!fields.includes(f.name)} onChange={e=>setDraft({...draft,fields:e.target.checked?[...fields,f.name]:fields.filter(n=>n!==f.name)})}/>{f.name}</label>)}</div></>}
    </section><footer><button onClick={close}>Batal</button><button disabled={!valid} onClick={()=>save(draft)}>Terapkan jalur</button></footer></>:
    <><nav ref={crumbs} aria-label="Jalur drill"><button onClick={reset}>Awal</button>{point&&<button disabled={direct.current||!levels.length} onClick={()=>back(0)}>› {point.value}</button>}
      {trail.map((t,i)=><button key={i} disabled={i+1===levels.length} onClick={()=>back(i+1)}>› {t.value??'Kosong'}</button>)}</nav>
    <section className={three?'dx-scene':undefined} key={root?'root':detail?'detail':trail.length}>
    {root&&three&&data?(config.panel?
      <SharedChart kind={config.chart_type} title={title} rows={data.rows} panel={config.panel} properties={config.properties} panelViewer={{mode:'3d',close:()=>setThree(false)}}/>:
      <Chart3DFullscreen kind={config.chart_type} rows={data.rows} title={title} height={Math.min(490,Math.max(240,window.innerHeight-250))} properties={{...defaultChartProperties(),...config.properties}}/>):
    root?<><p>Klik kategori pada grafik untuk menelusuri {levels[0]?.title??'detail data'}.</p>
      {data&&<SharedChart kind={config.chart_type} title={title} rows={data.rows} panel={config.panel} properties={config.properties} truncated={data.truncated} height={410}
        pointFilter={{dimension:config.dimension,pick:start,active}} onSelectDimension={value=>start({column:config.dimension,value})}/>}
      {!!levels.length&&config.panel?.type!=='calendar_combo'&&<button onClick={()=>start(active??{column:'',value:'Semua'})}>Lanjut dengan semua data terfilter →</button>}</>:
    error?<><p role="alert">{error}</p><button onClick={()=>{setMeta(undefined);setRetry(n=>n+1)}}>Muat ulang rincian</button></>:!result?<p role="status">Memuat rincian…</p>:<>
      <h3>{detail?'Tabel data mentah':level.title}　·　{aggregate?rows.length+' kategori'+(limited?' (dibatasi)':''):result.matched.toLocaleString('id-ID')+' baris sumber'}</h3>
      {result.mode==='pivot'?<>
        <p>{level.agg} · {level.measure||'Semua baris'}　/　{level.name}</p>
        {!rows.length&&<p>Tidak ada kategori untuk pilihan ini.</p>}
        {!!rows.length&&<SharedChart kind={level.kind} title={level.title} rows={rows} height={340} onSelectDimension={v=>{if(v!=='(NULL)')select(v)}}/>}
        {(fields.length>0||levels[trail.length+1])&&<select aria-label="Telusuri kategori" value="" onChange={e=>select(result.rowKeys[Number(e.target.value)][0])}><option value="">Pilih kategori untuk lanjut</option>{result.rowKeys.map((k,i)=>k.length?<option key={i} value={i}>{k[0]??'Kosong'}</option>:null)}</select>}
      </>:<>
        <p>{result.fields.length} dari {meta?.fields.length} kolom dataset · Baris asli tanpa agregasi. Kolom diatur di Dashboard Designer.</p>
        <form onSubmit={e=>{e.preventDefault();setPage(1);setNeedle(search.trim())}}>
        <select aria-label="Kolom pencarian" value={field||fields[0]} onChange={e=>{setField(e.target.value);setPage(1);setSearch('');setNeedle('')}}>{fields.map(n=><option key={n}>{n}</option>)}</select>
        <input aria-label="Cari detail" placeholder="Cari dalam kolom…" maxLength={256} value={search} onChange={e=>setSearch(e.target.value)}/><button>Cari</button></form>
        <div className="dx-table"><table><thead><tr><th>No.</th>{result.fields.map(n=><th key={n}>{n}</th>)}</tr></thead><tbody>{result.rows.map((r,i)=><tr key={i}><td>{(result.page-1)*50+i+1}</td>{r.map((v,j)=><td key={j}>{v??'—'}</td>)}</tr>)}</tbody></table></div>
        {result.truncated&&<p>Sebagian teks panjang dipotong.</p>}
        <nav><button disabled={page<=1} onClick={()=>setPage(page-1)}>← Sebelumnya</button>{result.page} / {result.pages}<button disabled={page>=result.pages} onClick={()=>setPage(page+1)}>Berikutnya →</button></nav>
      </>}
    </>}
    </section><footer>{!root&&<button onClick={()=>back(detail&&level?trail.length:trail.length-1)}>← Kembali</button>}
      {!inline&&root&&can3D&&data&&<><button aria-pressed={!three} onClick={()=>setThree(false)}>2D · Drill</button><button aria-pressed={three} onClick={()=>setThree(true)}>3D</button></>}
      {!detail&&!!fields.length&&(root?!!data&&!!tablePoint():!!result)&&<button onClick={showTable}>Tabel data mentah</button>}</footer></>}
  </>;
  if(inline)return <div className="dd-explore dx-inline" aria-label="2D Drill">{content}</div>;
  return <dialog className="dd-explore" ref={dialog} aria-label="Drill Path" data-full={full} onCancel={close} onKeyDown={e=>e.stopPropagation()}>{content}</dialog>
}
