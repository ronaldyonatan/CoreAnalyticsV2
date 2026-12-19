import {useEffect,useState} from 'react';
import {dashboardApi} from '../dataStudio/dashboardPersistence';
import type {ChartResult,SavedChart} from '../dataStudio/visualization/chartTypes';
import type {Deck} from './decks';
import {sameSource,selection,type Filters,type Source} from './filters';

type Field={name:string;type:string};
const date=(field:Field)=>/^(date|datetime|datetime2|smalldatetime|datetimeoffset|timestamp)(?:\b|\()/i.test(field.type);
const validYear=(value:string)=>!value||(/^[1-9]\d{3}$/.test(value)&&Number(value)<=9998);
type Actions={apply:(f?:Filters)=>void;close:()=>void};

function Values({initial,fields,apply,close,quarterly=false}:Actions&{initial:Filters;fields?:Field[];quarterly?:boolean}){
  const [f,set]=useState(initial);
  const [options,setOptions]=useState<{values:string[];truncated:boolean}>();
  const [failed,fail]=useState(false);
  const ready=validYear(f.year)&&(!f.quarter||!!f.year)&&(!quarterly||!!f.quarter);
  useEffect(()=>{
    let active=true;
    setOptions(undefined);fail(false);
    if(!f.branchField||!ready)return;
    const body={dataset_id:f.dataset_id,dataset_kind:f.dataset_kind,dimension:f.branchField,
      measure:'',series:'',aggregation:'count',chart_type:'filter_dropdown',sort:'dimension_asc',
      limit:250,filters:selection({...f,branch:''})};
    const timer=setTimeout(()=>dashboardApi<ChartResult>('/native-chart-query','POST',body).then(result=>{
      if(!active)return;
      if(result.is_sample)throw Error('SAMPLE');
      const values=[...new Set(result.rows.map(r=>r.dimension).filter(s=>typeof s==='string'&&s.trim()&&s!=='(NULL)'&&s.length<=256))];
      setOptions({values,truncated:result.truncated});
    }).catch(()=>{if(active)fail(true)}),180);
    return ()=>{active=false;clearTimeout(timer)};
  },[f.dataset_id,f.dataset_kind,f.branchField,f.year,f.quarter,f.dateField,f.yearOnly,ready]);
  return <>
    {fields&&<>
      <label>Kolom tanggal atau tahun<select value={f.dateField} onChange={e=>{
        const field=fields.find(c=>c.name===e.target.value);
        set({...f,dateField:field?.name||'',yearOnly:!!field&&!date(field),quarter:undefined,year:field?f.year:'',branch:''});
      }}><option value="">Tanpa tahun</option>
        {fields.filter(c=>c.name!==f.branchField).map(c=><option value={c.name} key={c.name}>{c.name} · {date(c)?'Tanggal':'Tahun'}</option>)}
      </select></label>
      <label>Kolom cabang<select value={f.branchField} onChange={e=>set({...f,branchField:e.target.value,branch:''})}>
        <option value="">Tanpa cabang</option>{fields.filter(c=>c.name!==f.dateField&&!date(c)).map(c=><option key={c.name}>{c.name}</option>)}
      </select></label>
    </>}
    {f.dateField&&<label>Tahun<input inputMode="numeric" maxLength={4} value={f.year} placeholder="Semua tahun"
      onChange={e=>set({...f,year:e.target.value,branch:''})}/></label>}
    {f.dateField&&!f.yearOnly&&<label>Periode<select aria-label="Periode laporan" value={f.quarter??''}
      onChange={e=>set({...f,quarter:Number(e.target.value)||undefined,branch:''})}>
      <option value="" disabled={quarterly}>{quarterly?'Pilih kuartal':'Setahun penuh'}</option>
      {['Jan–Mar','Apr–Jun','Jul–Sep','Okt–Des'].map((v,i)=><option key={v} value={i+1}>Q{i+1} ({v})</option>)}
    </select></label>}
    {!ready&&<small role="alert">{quarterly&&!f.quarter?'Laporan ini memerlukan kolom tanggal dan kuartal.':'Masukkan 4 digit tahun untuk periode ini.'}</small>}
    {f.branchField&&<label>Cabang<select value={f.branch} disabled={!options&&!f.branch} onChange={e=>set({...f,branch:e.target.value})}>
      <option value="">{ready&&!options&&!failed?'Memuat cabang…':'Semua cabang'}</option>
      {f.branch&&!options?.values.includes(f.branch)&&<option value={f.branch}>{f.branch} · tersimpan</option>}
      {options?.values.map(s=><option key={s}>{s}</option>)}
    </select></label>}
    {failed&&<small role="alert">Daftar cabang tidak tersedia. Periksa kolom dan akses dataset.</small>}
    {options?.truncated&&<small>Daftar dibatasi 250 nilai.</small>}
    {options&&!options.values.length&&<small>Tidak ada cabang pada periode ini.</small>}
    <div className="pd-row">
      <button type="button" onClick={close}>Batal</button>
      <button type="button" className="pd-primary" disabled={!ready||(!f.dateField&&!f.branchField)}
        onClick={()=>apply(f)}>Terapkan</button>
    </div>
  </>;
}

function Mapping({source,initial,...actions}:Actions&{source:Source;initial?:Filters}){
  const [fields,setFields]=useState<Field[]>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    let live=true;
    dashboardApi<{columns:Field[]}>('/native-chart-query/datasets/'+encodeURIComponent(source.dataset_id)+'/columns?kind='+source.dataset_kind)
      .then(r=>{if(live)setFields(r.columns)}).catch(()=>{if(live)setError(true)});
    return ()=>{live=false};
  },[source.dataset_id,source.dataset_kind]);
  if(error)return <small role="alert">Kolom dataset tidak dapat dimuat.</small>;
  if(!fields)return <small>Memuat kolom…</small>;
  const period=fields.find(c=>date(c)&&/transactiondate|tanggaltransaksi/i.test(c.name))||fields.find(date)||fields.find(c=>/^(year(no)?|tahun)$/i.test(c.name));
  const branch=fields.find(c=>/^(healthcarename|branch_?name|cabang|namacabang|branch)$/i.test(c.name));
  const defaults:Filters={dataset_id:source.dataset_id,dataset_kind:source.dataset_kind,
    dateField:period?.name||'',yearOnly:!!period&&!date(period),branchField:branch?.name||'',year:'',branch:''};
  return <Values {...actions} fields={fields} initial={initial&&sameSource(source,initial)?initial:defaults}/>;
}

export function FilterEditor({deck,apply,close}:Actions&{deck:Deck}){
  const [charts,setCharts]=useState<SavedChart[]>();
  const [error,setError]=useState(false);
  const [id,select]=useState('');
  useEffect(()=>{
    let live=true;
    dashboardApi<SavedChart[]>('/native-charts').then(rows=>{if(live)setCharts(rows)}).catch(()=>{if(live)setError(true)});
    return ()=>{live=false};
  },[]);
  const ids=new Set(deck.slides.flatMap(s=>s.items.flatMap(i=>i.kind==='chart'?[i.chartId]:[])));
  const used=charts?.filter(c=>ids.has(c.chart_id))||[];
  const chosen=used.find(c=>c.chart_id===id)||used.find(c=>deck.filters&&sameSource(c.config,deck.filters))||used[0];
  const related=used.filter(c=>chosen&&sameSource(c.config,chosen.config)).length;
  return <div className="pd-filters">
    <strong>Filter presentasi</strong>
    <small>Pilih grafik acuan. Semua slide yang memakai dataset ini akan mengikuti pilihan Anda. Filter asli grafik tetap berlaku.</small>
    {!ids.size?<small>Tambahkan grafik melalui Chart Library terlebih dahulu.</small>:
      error?<small role="alert">Daftar grafik tidak dapat dimuat.</small>:!charts?<small>Memuat grafik…</small>:!chosen?<small>Grafik tidak tersedia.</small>:<>
        <label>Grafik acuan<select value={chosen.chart_id} onChange={e=>select(e.target.value)}>
          {used.map(c=><option key={c.chart_id} value={c.chart_id}>{c.name}</option>)}
        </select></label>
        <small>{related} dari {ids.size} grafik terhubung. Simpan presentasi untuk menyimpan pilihan awal.</small>
        <Mapping key={chosen.chart_id} source={chosen.config} initial={deck.filters} apply={apply} close={close}/>
      </>}
    {deck.filters&&<button type="button" onClick={()=>apply(undefined)}>Hapus filter presentasi</button>}
  </div>;
}

export function SessionFilters({initial,apply,close,quarterly}:Actions&{initial:Filters;quarterly:boolean}){
  return <div className="pd-filters pd-session" role="group" aria-label="Filter sesi">
    <strong>Filter sesi</strong>
    <small>Hanya berlaku selama presentasi ini. Jika periode berubah, pilih kembali cabang.</small>
    <Values initial={initial} apply={apply} close={close} quarterly={quarterly}/>
  </div>;
}
