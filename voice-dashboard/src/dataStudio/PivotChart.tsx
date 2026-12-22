import {useLayoutEffect,useRef,useState} from 'react';
import {ChartNoAxesCombined} from 'lucide-react';
import {layout,type Config,type Pivot,type labels} from './datasetAnalysis';
import {chartShape} from './analysisChart';
import type {Contribution} from './pivotAnalysis';
import {chartColumn,liveKind,pivotPoints,type LiveChart,type AxisLabel} from './pivotChartData';
import {CHART_GROUPS,CHART_KINDS,defaultChartProperties,type ChartKind} from './visualization/chartTypes';
import {SharedChart} from './visualization/SharedChart';

export type ChartControls={selection:LiveChart;change:(value:LiveChart)=>void;setMeasure:(index:number)=>void};
type Props=ChartControls&{
  copy:ReturnType<typeof labels>;config:Config;result:Pivot;measure:number;share:Contribution;
  rr:AxisLabel[];cc:AxisLabel[];
};

export default function PivotChart({copy,config,result,rr,cc,measure,share,selection,change,setMeasure}:Props){
  const {t,aggs}=copy;
  const viewport=useRef<HTMLDivElement>(null);
  const [height,setHeight]=useState(280);
  useLayoutEffect(()=>{
    const el=viewport.current!;
    const observer=new ResizeObserver(()=>setHeight(el.clientHeight));
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  const kind=liveKind(config,selection.kind);
  const {key,index}=chartColumn(config,result,selection);
  const {points,asPercent,aggregate,bySeries}=pivotPoints(config,result,rr,cc,measure,share,kind,index);
  const {rows,columns}=layout(config);
  const {slice}=chartShape(kind,config);
  const categoryCount=new Set(points.map(r=>r.dimension)).size;
  const seriesCount=new Set(points.map(r=>r.series)).size;
  const metric=(i:number)=>aggs[config.values[i].agg]+' · '+(config.values[i].name??t('Baris','Rows'));
  const title=(asPercent?'% · ':'')+metric(measure);
  const horizontal=kind==='bar'||kind==='lollipop';
  const target=Number(selection.target);
  const props=defaultChartProperties();
  props.legendPosition='top';
  props.showLegend=bySeries||kind==='donut'||kind==='pie';
  props.numberFormat=asPercent?'percent':'compact';
  if(kind==='progress'||kind==='bullet')props.gaugeTarget=target;
  const needsPositive=['pie','donut','pareto','waffle','funnel','treemap'];
  const warning=!points.length?t('Tidak ada nilai untuk grafik ini.','No values for this chart.'):
    points.length>1200?t('Gunakan peringkat atau filter untuk memperkecil grafik.','Use ranking or filters to reduce the chart size.'):
    (kind==='progress'||(kind==='bullet'&&selection.target))&&(!Number.isInteger(target)||target<=0||target>1e9)?
      t('Masukkan target bulat dari 1 hingga 1.000.000.000.','Enter a whole target from 1 to 1,000,000,000.'):
    needsPositive.includes(kind)&&(!points.some(p=>Number(p.value)>0)||points.some(p=>Number(p.value)<0))?
      t('Pilih grafik batang untuk nilai negatif atau total nol.','Use bars for negative values or a zero total.'):'';
  const minWidth=['column','grouped','stacked','stacked100','composed','combo','waterfall','pareto','cumulative_bar','variance'].includes(kind)
    ?Math.min(12000,90+categoryCount*Math.max(42,kind.startsWith('stacked')?0:seriesCount*11)):0;
  const plotHeight=horizontal?Math.max(height,85+categoryCount*Math.max(25,seriesCount*12)):height;
  return <section className="az-live" aria-label={t('Grafik pivot','Pivot chart')}>
    <div className="az-live-tools">
      <strong title={title}><ChartNoAxesCombined size={16}/><span>{title}</span></strong>
      <select className="az-live-kind" aria-label={t('Jenis grafik pivot','Pivot chart type')} value={kind}
        onChange={e=>change({...selection,kind:e.target.value as ChartKind})}>
        {CHART_GROUPS.map(group=>{
          const kinds=group.kinds.filter(k=>!chartShape(k,config).source&&liveKind(config,k)===k);
          return kinds.length>0&&<optgroup key={group.name} label={group.name}>{kinds.map(k=>
            <option key={k} value={k}>{CHART_KINDS.find(item=>item.value===k)?.name}</option>)}</optgroup>;
        })}
      </select>
      {config.values.length>1&&<select value={measure} aria-label={t('Nilai grafik','Chart measure')} onChange={e=>setMeasure(+e.target.value)}>
        {config.values.map((_,i)=><option key={i} value={i}>{metric(i)}</option>)}
      </select>}
      {slice&&<select className="az-live-column" aria-label={t('Kolom grafik','Chart column')} value={index} onChange={e=>change({...selection,columnKey:key(+e.target.value)})}>
        {result.columnKeys.map((col,j)=>{
          const window=result.comparison?.windows[j];
          return <option value={j} key={j}>{window?window.start+' – '+window.end:col.length?col.map((v,i)=>copy.dimension(v,columns[i])).join(' / '):'Grand total'}</option>;
        })}
      </select>}
      {(kind==='progress'||kind==='bullet')&&<input aria-label="Target" type="number" min={1} max={1e9} placeholder="Target"
        value={selection.target} onChange={e=>change({...selection,target:e.target.value})}/>}
    </div>
    <div className="az-plot" ref={viewport} data-kind={kind}>
      {warning?<div className="az-message" role="status">{warning}</div>:
        <div style={{minWidth}}>
          <SharedChart kind={kind} rows={points} title={title} properties={props} height={plotHeight} compact/>
        </div>}
    </div>
    <small>{aggregate?t('Total seluruh baris yang lolos filter','Total across all filtered rows'):
      (rows.length?rows:columns).map(d=>d.name).join(' / ')+' · '+categoryCount+' '+t('kategori','categories')}</small>
  </section>;
}
