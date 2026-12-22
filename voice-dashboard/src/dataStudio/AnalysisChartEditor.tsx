import {useEffect,useState} from 'react';
import {chartColumn,liveKind,type LiveChart} from './pivotChartData';
import {chartPlan,chartFields,chartShape,selectKind,matchesPivot,type ChartChoice} from './analysisChart';
import {labels,layout,requestAnalysis,type Config,type Meta,type Pivot} from './datasetAnalysis';
import {CHART_GROUPS,CHART_KINDS,chartQuerySpec,type ChartConfig,type ChartKind,type ChartResult} from './visualization/chartTypes';
import {SharedChart} from './visualization/SharedChart';
import {panelIssue} from './visualization/panelConfig';
import {PanelEditor} from './visualization/PanelEditor';

export type ChartPreview={config:ChartConfig;data:ChartResult};
type Props={
  id:string;etl:boolean;meta:Meta;config:Config;pivot:Pivot;measure:number;
  copy:ReturnType<typeof labels>;name:string;saving:boolean;
  liveChart?:LiveChart;preview?:ChartPreview;setPreview:(value?:ChartPreview)=>void;
};

export default function AnalysisChartEditor({id,etl,meta,config,pivot,measure,copy,name,saving,preview,setPreview,liveChart}:Props){
  const {t,aggs}=copy;
  const [choice,setChoice]=useState(()=>{
    const {rows,columns}=layout(config);
    const kind=liveChart?liveKind(config,liveChart.kind):rows.length&&columns.length?'grouped':rows.length||columns.length?'column':'kpi';
    const initial=selectKind(kind,meta,config,pivot,config.values[measure]?measure:0);
    if(liveChart){
      initial.column=chartColumn(config,pivot,liveChart).index;
      initial.target=liveChart.target;
    }
    return initial;
  });
  const {kind,index,column,field,panel,grain,target}=choice;
  const {source,slice}=chartShape(kind,config);
  const [error,setError]=useState('');
  function change(values:Partial<ChartChoice>){
    setPreview(undefined);setError('');setChoice({...choice,...values});
  }
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    async function load(){
      const {cfg,expected,config:scope}=chartPlan(id,etl,meta,config,pivot,choice);
      const issue=panelIssue(cfg,meta.fields);
      if(issue){setError(issue);return}
      const data=await requestAnalysis<ChartResult>('/voice-api/api/studio/native-chart-query',signal,chartQuerySpec(cfg));
      if(signal.aborted)return;
      // The date picker accepts an arbitrary range and never lists query rows.
      if(data.truncated&&choice.kind!=='filter_date')throw Error('truncated');
      if(data.is_sample||!data.rows.length)throw Error('empty');
      if(expected&&!matchesPivot(scope,expected,choice.index,data))throw Error('mismatch');
      const type=choice.kind;
      const categories=new Set(data.rows.map(r=>r.dimension)).size;
      if(type==='combo'&&new Set(data.rows.map(r=>r.series)).size<2)throw Error('combo');
      if(['slope','variance'].includes(type)&&categories<2)throw Error('two');
      if(type==='radar'&&categories<3)throw Error('radar');
      const positive=['stacked100','area100','pie','donut','treemap','funnel','waffle','pareto'];
      if((positive.includes(type)&&!data.rows.some(r=>Number(r.value)>0))||
          ([...positive,'progress','radar','radial'].includes(type)&&data.rows.some(r=>Number(r.value)<0)))throw Error('positive');
      setPreview({config:cfg,data});
    }
    const timer=setTimeout(()=>load().catch(e=>{
      if(signal.aborted)return;
      const messages:Record<string,string>={
        distinct:t('Hitung unik belum tersedia untuk grafik ini. Pilih nilai lain.','Choose a measure other than distinct count.'),
        limit:t('Kurangi filter atau tingkat drill-down.','Reduce filters or drill depth.'),
        mismatch:t('Hasil grafik berbeda dari pivot. Muat ulang atau persempit filter.','Chart differs from pivot. Reload or narrow the filters.'),
        truncated:t('Lebih dari 250 titik. Persempit filter.','Over 250 points. Narrow the filters.'),
        series:t('Tambahkan field di Baris dan Kolom Pivot Table untuk membuat beberapa seri.','Add fields to both Rows and Columns in the pivot.'),
        category:t('Tambahkan field di Baris atau Kolom Pivot Table.','Add a field to Rows or Columns.'),
        combo:t('Pilih kolom pivot yang menghasilkan minimal dua seri.','Choose a pivot column with two or more series.'),
        two:t('Grafik ini membutuhkan minimal dua kategori.','This chart needs at least two categories.'),
        radar:t('Radar membutuhkan minimal tiga kategori.','Radar needs at least three categories.'),
        target:t('Isi target berupa bilangan bulat 1 hingga 1.000.000.000.','Enter an integer target from 1 to 1,000,000,000.'),
        field:t('Dataset tidak memiliki field yang sesuai untuk jenis ini.','This dataset has no compatible field.'),
        empty:t('Tidak ada hasil lengkap. Periksa periode dan filter.','No complete result. Check period and filters.'),
        positive:t('Periksa nilai negatif atau total nol. Pilih ukuran yang sesuai.','Check negative values or zero totals. Choose a compatible measure.'),
        DATA_STUDIO_FORBIDDEN:t('Anda perlu akses Chart Library.','Chart Library access required.')
      };
      setError(messages[e.message]||copy.messages[e.message]||t('Pratinjau gagal. Periksa pengaturan grafik.','Preview failed. Check the chart settings.'));
    }),choice.panel||choice.target?300:0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[choice,id,etl,meta,config,pivot,copy,setPreview,t]);

  return <>
    <div className="az-pair">
      <label>{t('Jenis chart','Chart type')}
        <select className="az-kind" disabled={saving} value={kind} onChange={e=>change(selectKind(e.target.value as ChartKind,meta,config,pivot,index))}>
          {CHART_GROUPS.map(group=><optgroup key={group.name} label={group.name}>
            {group.kinds.map(k=><option key={k} value={k}>{CHART_KINDS.find(item=>item.value===k)?.name||k}</option>)}
          </optgroup>)}
        </select>
      </label>
      {source?<label>{kind==='profile_mix'?t('Distribusi angka','Numeric distribution'):kind==='filter_dropdown'?t('Kategori','Category'):t('Tanggal','Date')}
        <select disabled={saving} value={field} onChange={e=>change({field:e.target.value})}>
          {chartFields(kind,meta).map(f=><option key={f.name}>{f.name}</option>)}
        </select></label>:<label>{t('Nilai','Measure')}<select disabled={saving} value={index} onChange={e=>change({index:Number(e.target.value)})}>
          {config.values.map((v,i)=><option key={i} value={i}>{aggs[v.agg]} · {v.name??t('Baris','Rows')}</option>)}</select></label>}
      {slice&&<label>{pivot.comparison?t('Periode','Period'):t('Kolom pivot','Pivot column')}
        <select className="az-slice" disabled={saving} value={column} onChange={e=>change({column:Number(e.target.value)})}>
          {pivot.columnKeys.map((key,i)=>{
            const w=pivot.comparison?.windows[i];
            return <option key={i} value={i}>{w?w.start+' – '+w.end:key.length?key.map(v=>v??'(NULL)').join(' / '):'Total'}</option>;
          })}
        </select></label>}
      {(kind==='progress'||kind==='bullet')&&<label>Target {kind==='bullet'&&t('(opsional)','(optional)')}
        <input className="az-target" disabled={saving} type="number" min={1} max={1e9} value={target} onChange={e=>change({target:e.target.value})}/></label>}
      {kind==='calendar_combo'&&<label>{t('Interval','Interval')}<select disabled={saving} value={grain} onChange={e=>change({grain:e.target.value as ChartChoice['grain']})}>
        <option value="day">{t('Harian','Daily')}</option><option value="week">{t('Mingguan','Weekly')}</option><option value="month">{t('Bulanan','Monthly')}</option>
      </select></label>}
    </div>
    {source&&<small>{t('Menggunakan field dataset dengan filter pivot. Pengaturan ini menentukan isi kartu.','Uses dataset fields with pivot filters. These settings determine card content.')}</small>}
    {panel&&<fieldset disabled={saving} className="az-custom"><PanelEditor panel={panel} columns={meta.fields} issue="" monthly={grain==='month'} change={panel=>change({panel})}/></fieldset>}
    {error?<p role="alert">{error}</p>:preview?<div className="az-preview">
      {kind==='filter_dropdown'?<label>{field}<select>{preview.data.rows.map((r,i)=><option key={i}>{r.dimension}</option>)}</select></label>:
       kind==='filter_date'?<div className="az-pair"><label>{t('Dari','From')}<input type="date"/></label><label>{t('Sampai','To')}<input type="date"/></label></div>:
       <SharedChart kind={kind} title={name} panel={panel} rows={preview.data.rows} height={panel?380:270} compact properties={preview.config.properties}/>}
    </div>:<p role="status">{t('Menyiapkan pratinjau…','Preparing preview…')}</p>}
    {kind.startsWith('filter_')&&<small>{t('Pratinjau saja. Atur target filter di Dashboard Designer.','Preview only. Set filter targets in Dashboard Designer.')}</small>}
    {!source&&<small>{t('Chart mengikuti data terbaru dengan filter pivot, tanpa peringkat atau persentase kontribusi.','Chart uses live data and pivot filters without rankings or contribution percentages.')}</small>}
    {pivot.comparison&&!slice&&<small>{t('Periode tetap','Fixed periods')} · {pivot.comparison.windows.map(w=>w.start+' – '+w.end).join(' / ')}</small>}
  </>;
}
