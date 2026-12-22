import {useId, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode} from 'react';
import {ChartNoAxesCombined, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen} from 'lucide-react';
import {ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, Check, ChevronLeft, ChevronRight, Columns3, Filter as FilterIcon, GripVertical, Hash, LoaderCircle, Plus, RotateCcw, Rows3, Search, Sigma, Table2, TableProperties, Type, X} from 'lucide-react';
import {nativeConnectionsBase,isNativePipelineOutput,type CatalogDataset} from './datasetCatalog';
import AnalysisActions,{type AnalysisItem} from './AnalysisActions';
import {restorePivotChart,savePivotChart,type LiveChart} from './pivotChartData';
import PivotTable from './PivotTable';
import {defaultPivotRatio} from './PivotSplit';
import {drill,type Contribution,type Ranking} from './pivotAnalysis';
import {dim,initial,isDate,isNumber,labels,layout,metric,requestAnalysis,spec,type Compare,
  type Config,type Field,type Meta,type Mode,type Pivot,type Sheet,type Sort} from './datasetAnalysis';
import './dataset-analyze.css';

type Text=ReturnType<typeof labels>;
type Loader=typeof requestAnalysis;
type Props={dataset:CatalogDataset;en:boolean;organizationLoader?:Loader};
type Zone='rows'|'columns'|'values'|'filters';
const dragType='application/x-studio-field';
const limits={rows:3,columns:2,values:3,filters:8};

export default function DatasetAnalyze({dataset,en,organizationLoader}:Props){
  const load=organizationLoader??requestAnalysis;
  const copy=useMemo(()=>labels(en),[en]);
  const {t}=copy;
  const url=organizationLoader?dataset.dataset_id:nativeConnectionsBase+'/analyze/'+(isNativePipelineOutput(dataset)?'etl':'stored')+'/'+encodeURIComponent(dataset.dataset_id);
  const [meta,setMeta]=useState<Meta>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  function reload(){setMeta(undefined);setError('');setRevision(n=>n+1)}
  useEffect(()=>{
    const controller=new AbortController();
    load<Meta>(url,controller.signal).then(data=>{
      if(!controller.signal.aborted)setMeta(data);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[url,revision,load]);
  if(!error&&meta?.total&&meta.fields.length)return <Workbench organizationLoader={organizationLoader} key={url} dataset={dataset} url={url} meta={meta} copy={copy} reload={reload}/>;
  return <section className="analyze">
    {error?<div role="alert">{copy.messages[error]||t('Data belum dapat dibuka.','Unable to open dataset.')} <button onClick={reload}>{t('Coba lagi','Retry')}</button></div>:
      !meta?<div role="status">{t('Membaca daftar kolom…','Loading fields…')}</div>:
      <div role="status">{t('Belum ada data untuk dianalisis.','No data available to analyze.')}</div>}
  </section>;
}

function Workbench({dataset,url,meta,copy,reload,organizationLoader}:{organizationLoader?:Loader;dataset:CatalogDataset;url:string;meta:Meta;copy:Text;reload:()=>void}){
  const {t,number,units,aggs,ops}=copy;
  const panel=useRef<HTMLElement>(null);
  const screenButton=useRef<HTMLButtonElement>(null);
  const panelId=useId();
  const [fieldsOpen,setFieldsOpen]=useState(true);
  const [settingsOpen,setSettingsOpen]=useState(true);
  const fieldsLabel=fieldsOpen?t('Sembunyikan field','Hide fields'):t('Tampilkan field','Show fields');
  const settingsLabel=settingsOpen?t('Sembunyikan pengaturan','Hide settings'):t('Tampilkan pengaturan','Show settings');
  const [expanded,setExpanded]=useState(false);
  useEffect(()=>{
    const sync=()=>setExpanded(document.fullscreenElement===panel.current||panel.current?.popover==='manual');
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[]);
  async function toggleScreen(){
    const el=panel.current;
    if(!el)return;
    if(expanded){
      if(document.fullscreenElement===el)await document.exitFullscreen();
      else {
        el.hidePopover?.();
        el.removeAttribute('popover');
        setExpanded(false);
      }
      screenButton.current?.focus({preventScroll:true});
      return;
    }
    // Keep the same DOM and query state, including pending filters and drill history.
    if(document.fullscreenEnabled&&!document.fullscreenElement){
      try{await el.requestFullscreen();return}catch{/* Use the browser viewport instead. */}
    }
    if(!el.isConnected)return;
    if(el.showPopover){
      el.popover='manual';
      el.showPopover();
    }
    setExpanded(true);
    screenButton.current?.focus({preventScroll:true});
  }
  function screenKeys(e:KeyboardEvent<HTMLElement>){
    if(!expanded||!e.currentTarget.contains(e.target as Node))return;
    if(e.key==='Escape'){
      e.stopPropagation();
      if(document.fullscreenElement!==panel.current){e.preventDefault();void toggleScreen()}
    }
    if(e.key!=='Tab')return;
    const controls=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,.az-divider')).filter(el=>el.getClientRects().length>0);
    const first=controls[0],last=controls.at(-1);
    if(e.target===(e.shiftKey?first:last)){
      e.preventDefault();e.stopPropagation();(e.shiftKey?last:first)?.focus();
    }
  }
  const [config,setConfig]=useState(()=>initial(meta.fields));
  const [active,setActive]=useState<AnalysisItem>();
  const [mode,setMode]=useState<Mode>('sheet');
  const [search,setSearch]=useState('');
  const [pinned,setPinned]=useState(true);
  const [subtotals,setSubtotals]=useState(true);
  const [totals,setTotals]=useState(true);
  const [trail,setTrail]=useState<{config:Config;label:string}[]>([]);
  const [ranking,setRanking]=useState<Ranking>('none');
  const [share,setShare]=useState<Contribution>('none');
  const pivotRatio=useRef(defaultPivotRatio);
  const [showChart,setShowChart]=useState(true);
  const [selection,setSelection]=useState<LiveChart>({target:''});
  const [measure,setMeasure]=useState(0);
  const [drag,setDrag]=useState<Zone>();
  const [result,setResult]=useState<Sheet|Pivot>();
  const [error,setError]=useState('');
  const [request,setRequest]=useState(()=>spec('sheet',config));
  const byName=useMemo(()=>new Map(meta.fields.map(f=>[f.name,f])),[meta]);
  const changed=JSON.stringify(request)!==JSON.stringify(spec(mode,config));
  const busy=!result&&!error;
  const incomplete=config.filters.some(f=>f.op==='year'?!/^\d{4}$/.test(f.value):!['filled','null'].includes(f.op)&&!f.value);
  const comparison=config.compare;
  const dates=meta.fields.filter(isDate);
  const calendar=comparison?.name??[...config.columns,...config.rows].find(d=>isDate(byName.get(d.name)!))?.name??dates[0]?.name;
  const axes=layout(config);
  const comparing=mode==='pivot'&&!!comparison;
  const invalidDate=comparing&&config.filters.some(f=>f.name===calendar&&['ne','contains','null'].includes(f.op));
  const settings=comparing?{...config,...axes}:config;
  const effectiveShare=share==='parent'&&axes.rows.length<2?'column':share;
  const tooMany=comparing&&axes.rows.length>3;
  const invalid=tooMany||invalidDate||incomplete
    ||(mode==='sheet'?!config.fields.length:!config.values.length);

  useEffect(()=>{
    const controller=new AbortController();
    const load=organizationLoader??requestAnalysis;
    load<Sheet|Pivot>(url,controller.signal,{version:meta.version,spec:request})
      .then(data=>{if(!controller.signal.aborted)setResult(data)})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[request,meta.version,url,organizationLoader]);

  function run(next=config,view=mode){
    setConfig(next);setMode(view);setResult(undefined);setError('');setRequest(spec(view,next));
  }
  // Coalesce edits to the live pivot. Manual Apply still runs immediately.
  const live=mode==='pivot'&&showChart;
  useEffect(()=>{
    if(!live||!changed||invalid)return;
    const timer=setTimeout(()=>run(config,'pivot'),550);
    return ()=>clearTimeout(timer);
  },[live,changed,invalid,config]);

  function update(patch:Partial<Config>){
    const compare=patch.filters&&config.compare?{...config.compare,period:''}:config.compare;
    setConfig({...config,...patch,compare,page:1});
  }
  function changeComparison(compare?:Compare){
    const next={...config,compare,page:1};
    if(compare&&['row','grand'].includes(share))setShare('column');
    if(incomplete||!config.values.length||layout(next).rows.length>3||
        next.filters.some(f=>f.name===compare?.name&&['ne','contains','null'].includes(f.op)))setConfig(next);
    else run(next);
  }
  function goBack(index:number){
    setTrail(trail.slice(0,index));
    run(trail[index].config,'pivot');
  }
  function openDetail(r:number|null,c:number|null,label:string,axis?:'rows'|'columns'){
    if(result?.mode!=='pivot'||busy||changed)return;
    const next=drill(config,result,r,c,axis);
    if(!next.fields.length)next.fields=meta.fields.slice(0,30).map(f=>f.name);
    setTrail([...trail,{config,label}]);
    run(next,axis?'pivot':'sheet');
  }
  function switchTo(view:Mode){
    if(view===mode)return;
    if(incomplete||(view==='pivot'&&(layout(config).rows.length>3||config.filters.some(f=>f.name===comparison?.name&&['ne','contains','null'].includes(f.op))))||
      (view==='sheet'?!config.fields.length:!config.values.length))setMode(view);
    else run({...config,page:1},view);
  }
  function toggle(f:Field){
    const fields=config.fields.includes(f.name)?config.fields.filter(n=>n!==f.name):[...config.fields,f.name];
    if(fields.length<=30)update({fields,sort:config.sort&&fields.includes(config.sort.name)?config.sort:null});
  }
  function canAdd(zone:Zone,f:Field){
    if(settings[zone].length>=limits[zone])return false;
    if(comparing&&zone==='columns')return false;
    if(comparing&&zone==='rows')return f.name!==calendar&&!axes.rows.some(d=>d.name===f.name);
    return (zone!=='rows'&&zone!=='columns')||!config[zone].some(d=>d.name===f.name);
  }
  function add(zone:Zone,f:Field){
    if(!canAdd(zone,f))return;
    if(zone==='filters')update({filters:[...config.filters,{name:f.name,op:isDate(f)?'year':'eq',value:''}]});
    else if(zone==='values')update({values:[...config.values,metric(f)]});
    else if(comparing)update({rows:[...axes.rows,dim(f)],columns:axes.columns});
    else {
      const other=zone==='rows'?'columns':'rows';
      const previous=config[other].find(d=>d.name===f.name);
      update({[other]:config[other].filter(d=>d.name!==f.name),[zone]:[...config[zone],previous??dim(f)]});
    }
  }
  function patch(zone:Zone,index:number,values?:Record<string,string>){
    if(comparing&&zone==='rows'){
      const original=config.rows.includes(axes.rows[index])?'rows':'columns';
      index=config[original].indexOf(axes.rows[index]);
      zone=original;
    }
    const next=config[zone].flatMap((item,i)=>i!==index?[item]:values?[{...item,...values}]:[]);
    update({[zone]:next});
  }
  function drop(e:DragEvent,zone:Zone){
    e.preventDefault();setDrag(undefined);
    const f=byName.get(e.dataTransfer.getData(dragType));
    if(f)add(zone,f);
  }
  const sections={rows:t('Baris','Rows'),columns:t('Kolom','Columns'),values:t('Nilai','Values'),filters:t('Filter','Filters')};
  function zoneBox(zone:Zone,icon:ReactNode,children:ReactNode){
    const full=settings[zone].length>=limits[zone]||(comparing&&zone==='columns');
    const countRows=zone==='values'&&!config.values.some(v=>v.name===null);
    return <section className="az-zone" data-zone={zone} data-over={drag===zone}
      onDragOver={e=>{if(!full&&e.dataTransfer.types.includes(dragType)){e.preventDefault();setDrag(zone)}}}
      onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDrag(undefined)}}
      onDrop={e=>drop(e,zone)}>
      <div className="az-line">
        <strong>{icon}{sections[zone]} <small>{settings[zone].length}/{limits[zone]}</small></strong>
        {!full&&<label className="az-add" title={t('Tambah kolom','Add field')}>
          <Plus size={15}/><select aria-label={t('Tambah ke ','Add to ')+sections[zone]} value=""
            onChange={e=>{
              if(e.target.value==='count')update({values:[...config.values,{name:null,agg:'count'}]});
              else if(e.target.value)add(zone,meta.fields[Number(e.target.value)]);
            }}>
            <option value="" disabled>{sections[zone]}</option>
            {countRows&&<option value="count">{t('Jumlah baris','Row count')}</option>}
            {meta.fields.map((f,i)=>canAdd(zone,f)&&<option key={f.name} value={i}>{f.name}</option>)}
          </select>
        </label>}
      </div>
      {settings[zone].length?children:<small>{t('Tarik field atau klik +','Drop a field or click +')}</small>}
    </section>;
  }
  function chip(zone:Zone,i:number,name:string,children?:ReactNode){
    return <div className="az-chip" key={i}>
      <div className="az-line"><b title={name}>{name}</b>
        <button type="button" aria-label={t('Hapus ','Remove ')+name+' · '+sections[zone]} onClick={()=>patch(zone,i)}><X size={14}/></button>
      </div>{children}
    </div>;
  }
  const filterBox=zoneBox('filters',<FilterIcon size={15}/>,config.filters.map((f,i)=>{
    const field=byName.get(f.name)!;
    return chip('filters',i,f.name,<div className="az-filter">
      <select value={f.op} aria-label={t('Kondisi ','Condition ')+f.name} onChange={e=>patch('filters',i,{op:e.target.value,value:''})}>
        {Object.entries(ops).filter(([key])=>key==='year'?isDate(field):key!=='contains'||(!isDate(field)&&!isNumber(field))).map(([key,v])=><option key={key} value={key}>{v}</option>)}
      </select>
      {!['filled','null'].includes(f.op)&&<input type={f.op==='year'?'text':isDate(field)?'date':isNumber(field)?'number':'text'} step={isNumber(field)?'any':undefined}
        value={f.value} maxLength={f.op==='year'?4:256} inputMode={f.op==='year'?'numeric':undefined} aria-label={t('Nilai filter ','Filter value ')+f.name} placeholder={f.op==='year'?'YYYY':t('Nilai…','Value…')}
        onChange={e=>patch('filters',i,{value:e.target.value})}/>}
    </div>);
  }));
  const matches=meta.fields.filter(f=>f.name.toLowerCase().includes(search.trim().toLowerCase()));
  const present=result&&!changed&&result.mode===mode;
  const message=tooMany?t('Untuk perbandingan, pilih maksimal tiga dimensi selain tanggal pembanding.','Use at most three dimensions besides the comparison date.'):
    invalidDate?t('Gunakan filter tahun atau rentang tanggal untuk perbandingan.','Use a year or date range filter for comparison.'):
    invalid?t('Lengkapi filter dan pilih minimal satu nilai atau kolom.','Complete your filters and select at least one value or field.'):
    changed&&live?t('Memperbarui pivot dan grafik…','Updating pivot and chart…'):
    changed?t('Klik Terapkan untuk menghitung ulang.','Click Apply to recalculate.'):
    error?copy.messages[error]||t('Analisis belum dapat dijalankan. Coba lagi.','Unable to run analysis. Try again.'):
    busy?t('Mengolah data…','Analyzing…'):t('Tidak ada baris yang cocok.','No matching rows.');
  return <section ref={panel} className="analyze" data-expanded={expanded} onKeyDown={screenKeys}
    aria-label={'Analyze · '+dataset.dataset_name}>
    <div className="az-tools">
      <div className="az-modes">
        <button disabled={busy} aria-pressed={mode==='sheet'} onClick={()=>switchTo('sheet')}><Table2 size={16}/>Datasheet</button>
        <button disabled={busy} aria-pressed={mode==='pivot'} onClick={()=>switchTo('pivot')}><TableProperties size={16}/>Pivot Table</button>
      </div>
      <div className="az-panels" role="group" aria-label={t('Panel analisis','Analysis panels')}>
        <button type="button" title={fieldsLabel} aria-label={fieldsLabel} aria-controls={panelId+'-fields'}
          aria-expanded={fieldsOpen} onClick={()=>setFieldsOpen(open=>!open)}>
          {fieldsOpen?<PanelLeftClose size={17}/>:<PanelLeftOpen size={17}/>}
        </button>
        <button type="button" title={settingsLabel} aria-label={settingsLabel} aria-controls={panelId+'-settings'}
          aria-expanded={settingsOpen} onClick={()=>setSettingsOpen(open=>!open)}>
          {settingsOpen?<PanelRightClose size={17}/>:<PanelRightOpen size={17}/>}
        </button>
      </div>
      <span className="az-total">{expanded&&<b title={dataset.dataset_name}>{dataset.dataset_name}</b>}{present&&(config.filters.length>0||config.scope?.length||comparing)?number(result.matched)+' / ':''}{number(meta.total)} {t('baris','rows')} · {meta.fields.length} {t('kolom','fields')}</span>
      <AnalysisActions organizationLoader={organizationLoader} {...{url,copy,meta,dataset,busy,active}} ready={!!present&&!invalid}
        liveChart={live?selection:undefined}
        getPivotChart={p=>savePivotChart(config,p,selection,{
          visible:showChart,tableRatio:pivotRatio.current,fieldsOpen,settingsOpen
        })}
        pivot={present&&result.mode==='pivot'?result:undefined}
        view={{mode,config,ranking,measure:config.values[measure]?measure:0,share:effectiveShare,pinned,totals,subtotals}}
        select={(item,saved)=>{
          setActive(item);
          if(!saved)return;
          setTrail([]);setSearch('');setPinned(saved.pinned);setTotals(saved.totals);setSubtotals(saved.subtotals);
          setRanking(saved.ranking);setMeasure(saved.measure);setShare(saved.share);
          pivotRatio.current=saved.chart?.tableRatio??defaultPivotRatio;
          setSelection(restorePivotChart(saved.config,saved.chart));
          setShowChart(saved.chart?.visible??true);
          setFieldsOpen(saved.chart?.fieldsOpen??true);
          setSettingsOpen(saved.chart?.settingsOpen??true);
          run(saved.config,saved.mode);
        }}/>
      <button onClick={()=>{setActive(undefined);setSelection({target:''});setTrail([]);setRanking('none');setShare('none');setMeasure(0);setSearch('');setTotals(true);setSubtotals(true);setPinned(true);run(initial(meta.fields))}} disabled={busy}><RotateCcw size={14}/>Reset</button>
      <button className="az-apply" disabled={busy||invalid} onClick={()=>run()}>{busy?<LoaderCircle size={16} className="az-spin"/>:<Check size={16}/>}{t('Terapkan','Apply')}</button>
      <button ref={screenButton} type="button" className="az-fullscreen" aria-pressed={expanded} onClick={toggleScreen}>
        {expanded?<Minimize2 size={16}/>:<Maximize2 size={16}/>}
        {expanded?t('Keluar layar penuh','Exit full screen'):t('Layar penuh','Full screen')}
      </button>
    </div>
    {!!trail.length&&<nav className="az-trail" aria-label="Drill-down">
      <button disabled={busy} onClick={()=>goBack(0)}><ChevronLeft size={15}/>Pivot</button>
      {trail.map(({label},i)=><span key={i}><ChevronRight size={12}/>{i===trail.length-1?<b>{label}</b>:
        <button disabled={busy} onClick={()=>goBack(i+1)}>{label}</button>}</span>)}
      <button disabled={busy} className="az-back" onClick={()=>goBack(trail.length-1)}>{t('Kembali','Back')}</button>
    </nav>}
    <div className="az-layout" data-fields={fieldsOpen} data-settings={settingsOpen} data-drilled={!!trail.length}>
      <aside className="az-fields" id={panelId+'-fields'} hidden={!fieldsOpen}>
        <strong>{t('Field dataset','Dataset fields')}</strong>
        <label className="az-find"><Search size={15}/><input type="search" value={search} placeholder={t('Cari field','Search fields')} aria-label={t('Cari field','Search fields')} onChange={e=>setSearch(e.target.value)}/></label>
        <small>{mode==='sheet'?t('Pilih hingga 30 kolom.','Select up to 30 columns.'):t('Tarik ke pengaturan pivot.','Drag into the pivot settings.')}</small>
        <div className="az-items">
          {matches.map(f=>{
            const numeric=isNumber(f);
            const Icon=isDate(f)?CalendarDays:numeric?Hash:Type;
            const zone=numeric?'values':isDate(f)&&!comparing?'columns':'rows';
            const active=mode==='sheet'?config.fields.includes(f.name):[...settings.rows,...settings.columns,...config.values].some(x=>x.name===f.name);
            return <button key={f.name} type="button" draggable data-field={f.name} data-active={active}
              title={f.name+' · '+f.type+(mode==='pivot'?' → '+sections[zone]:'')}
              onDragStart={e=>{e.dataTransfer.setData(dragType,f.name);e.dataTransfer.effectAllowed='copy'}}
              onDragEnd={()=>setDrag(undefined)}
              onClick={()=>mode==='sheet'?toggle(f):add(zone,f)}>
              <GripVertical size={13}/><Icon size={14}/><span>{f.name}</span>{active&&<Check size={13}/>}
            </button>;
          })}
          {!matches.length&&<small>{t('Field tidak ditemukan','No fields found')}</small>}
        </div>
      </aside>
      <div className="az-result">
        {mode==='pivot'&&<div className="az-analysis">
          {!!calendar&&<select className="az-compare" disabled={busy} aria-label={t('Perbandingan','Comparison')} value={comparison?.unit??''}
            onChange={e=>changeComparison(e.target.value?{name:calendar,unit:e.target.value as Compare['unit'],period:''}:undefined)}>
            <option value="">{t('Bandingkan','Compare')}</option>
            <option value="year">YoY · {units.year}</option><option value="quarter">QoQ · {units.quarter}</option><option value="month">MoM · {units.month}</option>
          </select>}
          {comparison&&dates.length>1&&<select disabled={busy} aria-label={t('Tanggal pembanding','Comparison date')} value={calendar}
            onChange={e=>changeComparison({...comparison,name:e.target.value,period:''})}>
            {dates.map(f=><option key={f.name}>{f.name}</option>)}
          </select>}
          {comparison&&present&&result.mode==='pivot'&&result.comparison&&<select className="az-period" aria-label={t('Periode','Period')}
            value={comparison.period||result.comparison.periods[0]} onChange={e=>changeComparison({...comparison,period:e.target.value})}>
            {result.comparison.periods.map(p=><option key={p} value={p}>{copy.dimension(p,comparison)}</option>)}
          </select>}
          <select className="az-rank" disabled={!axes.rows.length} aria-label={t('Peringkat','Ranking')} value={ranking} onChange={e=>setRanking(e.target.value as Ranking)}>
            <option value="none">{t('Peringkat','Ranking')}</option>
            <option value="rank">{t('Semua peringkat','Rank all')}</option>
            <option value="top">Top 10</option><option value="bottom">Bottom 10</option>
          </select>
          {ranking!=='none'&&config.values.length>1&&<select aria-label={t('Dasar peringkat','Rank by')} value={config.values[measure]?measure:0}
            onChange={e=>setMeasure(Number(e.target.value))}>
            {config.values.map((v,i)=><option key={i} value={i}>{aggs[v.agg]} · {v.name??t('Baris','Rows')}</option>)}
          </select>}
          <select className="az-share" aria-label={t('Kontribusi','Contribution')} value={effectiveShare} onChange={e=>setShare(e.target.value as Contribution)}>
            <option value="none">{t('Kontribusi','Contribution')}</option>
            <option value="column">% {t('kolom','of column')}</option>
            {!comparison&&<option value="row">% {t('baris','of row')}</option>}
            {!comparison&&<option value="grand">% {t('total','of total')}</option>}
            {axes.rows.length>1&&<option value="parent">% {t('induk','of parent')}</option>}
          </select>
          <button type="button" className="az-toggle-chart" aria-pressed={showChart} onClick={()=>setShowChart(v=>!v)}
            title={showChart?t('Sembunyikan grafik','Hide chart'):t('Tampilkan grafik','Show chart')}>
            <ChartNoAxesCombined size={15}/>{t('Grafik','Chart')}
          </button>
        </div>}
        <div className="az-line az-options">
          {mode==='sheet'?<>
            <label><input type="checkbox" checked={pinned} onChange={e=>setPinned(e.target.checked)}/>{t('Bekukan kolom pertama','Freeze first column')}</label>
            <small>{t('Klik judul untuk mengurutkan','Click a heading to sort')}</small>
          </>:<>
            <label><input type="checkbox" checked={subtotals} onChange={e=>setSubtotals(e.target.checked)}/>Subtotal</label>
            <small>{t('Klik periode untuk menelusuri, angka untuk detail.','Click a period to drill down or a value for rows.')}</small>
            <label><input type="checkbox" checked={totals} onChange={e=>setTotals(e.target.checked)}/>Grand total</label>
          </>}
        </div>
        {!present||!result.matched?<div className="az-message" role={error?'alert':'status'}>
          {busy&&<LoaderCircle className="az-spin" size={23}/>}{message}
          {error==='ANALYZE_STALE'&&<button onClick={reload}>{t('Muat ulang','Reload')}</button>}
        </div>:result.mode==='sheet'?<SheetTable copy={copy} result={result} sort={config.sort} fields={byName} pinned={pinned}
          sortBy={sort=>run({...config,sort,page:1})} pageTo={page=>run({...config,page})}/>:
          <PivotTable preferred={pivotRatio} copy={copy} result={result} config={config} subtotals={subtotals} totals={totals}
            ranking={axes.rows.length?ranking:'none'} measure={config.values[measure]?measure:0}
            chart={showChart?{selection,change:setSelection,setMeasure}:undefined}
            share={effectiveShare} openDetail={openDetail}/>}
      </div>
      <aside className="az-settings" id={panelId+'-settings'} hidden={!settingsOpen}>
        <strong>{mode==='pivot'?t('Susunan pivot','Pivot layout'):t('Pengaturan','Settings')}</strong>
        {mode==='pivot'&&<>
          {(['rows','columns'] as const).map(zone=><div key={zone}>
            {zoneBox(zone,zone==='rows'?<Rows3 size={15}/>:<Columns3 size={15}/>,settings[zone].map((d,i)=>
              comparing&&zone==='columns'?<div className="az-chip" key={d.name}>
                <b>{d.name}</b><small>{units[d.unit]}</small>
              </div>:chip(zone,i,d.name,isDate(byName.get(d.name)!)&&<select aria-label={t('Periode ','Period ')+d.name} value={d.unit} onChange={e=>patch(zone,i,{unit:e.target.value})}>
                {Object.entries(units).map(([key,label])=><option key={key} value={key}>{label}</option>)}
              </select>)))}
          </div>)}
          {zoneBox('values',<Sigma size={15}/>,config.values.map((v,i)=>chip('values',i,v.name??t('Jumlah baris','Row count'),
            v.name!==null&&<select value={v.agg} aria-label={t('Perhitungan ','Calculation ')+v.name} onChange={e=>patch('values',i,{agg:e.target.value})}>
              {Object.entries(aggs).filter(([key])=>isNumber(byName.get(v.name!)!)||['count','distinct'].includes(key))
                .map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select>)))}
        </>}
        {filterBox}
        <small>{t('Filter berlaku di kedua tampilan. Data sumber tetap utuh.','Filters apply to both views. Source data stays unchanged.')}</small>
      </aside>
    </div>
  </section>;
}

function SheetTable({copy,result,fields,sort,pinned,sortBy,pageTo}:{
  copy:Text;result:Sheet;fields:Map<string,Field>;sort:Sort;pinned:boolean;sortBy:(s:Sort)=>void;pageTo:(p:number)=>void;
}){
  const {t,number,formatted}=copy;
  const {page,pages}=result;
  return <>
    <div className="az-scroll" data-pin={pinned}>
      <table aria-label="Datasheet">
        <thead><tr>{result.fields.map(name=>{
          const dir=sort?.name===name?sort.dir:null;
          const Icon=dir==='asc'?ArrowUp:dir==='desc'?ArrowDown:ArrowUpDown;
          return <th key={name} scope="col" aria-sort={dir==='asc'?'ascending':dir==='desc'?'descending':'none'}>
            <button onClick={()=>sortBy(dir==='desc'?null:{name,dir:dir?'desc':'asc'})}>{name}<Icon size={13}/></button>
          </th>;
        })}</tr></thead>
        <tbody>{result.rows.map((row,i)=><tr key={i}>{row.map((v,j)=>{
          const numeric=isNumber(fields.get(result.fields[j])!);
          return <td key={j} className={numeric?'az-num':''} title={v??'NULL'}>{v==null?<small>NULL</small>:numeric?formatted(v):v}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>
    <div className="az-page"><small>{result.truncated?t('Teks panjang disingkat','Long text shortened'):t('50 baris per halaman','50 rows per page')}</small>
      <button disabled={page<=1} onClick={()=>pageTo(page-1)} aria-label={t('Sebelumnya','Previous')}><ChevronLeft size={16}/></button>
      {number(page)} / {number(pages)}
      <button disabled={page>=pages} onClick={()=>pageTo(page+1)} aria-label={t('Berikutnya','Next')}><ChevronRight size={16}/></button>
    </div>
  </>;
}
