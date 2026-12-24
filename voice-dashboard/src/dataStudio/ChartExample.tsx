import ExecutiveKpi from './ExecutiveKpi'
import { defaults, section, type Part } from './executiveModel'
import { SharedChart } from './visualization/SharedChart'
import { blankPanel, piePanel } from './visualization/panelConfig'
import { defaultChartProperties, emptyConfig, type ChartConfig, type ChartKind, type ChartResultRow } from './visualization/chartTypes'

const values = [42,68,53,84,65,93]
const months = ['Jan','Feb','Mar','Apr','Mei','Jun']
const row = (dimension:string,value:number,series:string|null=null): ChartResultRow => ({dimension,value,series})
const indicators = ['Kualitas','Kecepatan','Kepuasan','Produktivitas']
const scores = indicators.flatMap((metric,i) =>
  [4,3,5,2,3,4,1,5].map((score,j)=>row('Unit '+(j+1), 1+(score-1+i*j)%5, metric)))

function exampleRows(kind:ChartKind, comparison:boolean) {
  if (kind==='calendar_combo') return Array.from({length:30},(_,i)=>{
    const day='2026-06-'+String(i+1).padStart(2,'0')
    const value=values[i%6]+i
    return [row(day,value,'bar0'), row(day,16+i%7,'bar1'), row(day,Math.round(value*1.6)+i%5,'line')]
  }).flat()
  if (kind==='profile_mix') return ['0a','0b','1a','1b'].flatMap((series,i)=>
    [0,1,2,3].map(j=>row(String(j),values[(i+j*2)%6],series)))
  if (kind==='kpi') return [row('Total',12840)]
  if (kind==='funnel') return ['Kunjungan','Minat','Penawaran','Pesanan'].map((label,i)=>row(label,[940,620,375,215][i]))
  if (comparison) return ['m0','m1'].flatMap((series,j)=>values.slice(0,4).map((_,i)=>row('Area '+(i+1),values[i+j],series)))
  if (['grouped','stacked','stacked100','area100','slope','heatmap','combo','composed','radar','table'].includes(kind))
    return months.flatMap((label,i)=>[row(label,values[i],'Tim A'),row(label,values[5-i]-10,'Tim B')])
  return values.map((value,i)=>row(months[i],kind==='pareto'?[93,84,68,65,53,42][i]:value))
}

// Example values are private to this preview. Never feed the analyzer's query or save state.
export function ChartExample({config,title}:{config:ChartConfig;title:string}){
  const kind=config.chart_type
  const rules=config.properties?.intelligence
  if(rules){
    const demo=defaults()
    demo.unit='unit'
    demo.layout={...demo.layout,heading:'',filter:false,sky:false,
      sections:rules.layout.sections.map(s=>({...section(s.kind),width:s.width,fold:false}))}
    return <ExecutiveKpi details={false} config={{...emptyConfig(),chart_type:'table',properties:{...defaultChartProperties(),intelligence:demo}}}
      result={{rows:scores,columns:[],source_kind:'DIRECT',is_sample:false,truncated:false}}/>
  }
  if(kind==='filter_dropdown'||kind==='filter_date')return <div className="ca-filter-card-preview">
    <label><span>{kind==='filter_dropdown'?'Wilayah':'Periode'}</span>
      {kind==='filter_dropdown'?<select aria-label="Contoh wilayah"><option>Semua wilayah</option><option>Barat</option><option>Timur</option></select>
        :config.properties?.dateMode==='month'?<input type="month" defaultValue="2026-06" aria-label="Contoh bulan"/>:
        <div className="ca-filter-date-fields"><input type="date" defaultValue="2026-06-01" aria-label="Contoh awal"/> hingga <input type="date" defaultValue="2026-06-30" aria-label="Contoh akhir"/></div>}
    </label></div>
  const comparison=!!config.panel&&(kind==='pie'||kind==='donut')
  const panel=comparison?piePanel(kind):blankPanel(kind)
  return <SharedChart kind={kind} panel={panel} title={title+' · Data contoh'} rows={exampleRows(kind,comparison)}
    properties={{...defaultChartProperties(),gaugeTarget:100}} height={340}/>
}

export const partDescriptions:Record<Part,string>={
  story:'Ringkasan otomatis',orb:'Persentase pencapaian',dist:'Jumlah per status',
  cards:'Kartu per indikator',single:'Satu indikator',matrix:'Rincian per unit'
}
