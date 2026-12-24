import {calendarPoint, type PointFilter} from '../dashboardInteractions';
import {useState} from 'react';
import {ExpandablePanel} from './ExpandablePanel';
import {PieComparison} from './PieComparison';
import {PanelFullscreen} from './PanelFullscreen';
import {calendarData, profileSeries, supportsPanel3D, calendarAxes, calendarMonths, calendarWeeks} from './panelConfig';
import {Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import type {ChartProperties, ChartResultRow} from './chartTypes';
import type {CalendarConfig, ProfileConfig, PanelConfig, PanelPeriod, PanelViewer} from './panelConfig';

type PanelProps<T> = {
  pointFilter?:PointFilter; panel:T; title:string; rows:ChartResultRow[]; properties?:ChartProperties;
};
const format = (n:number) => n.toLocaleString('id-ID',{maximumFractionDigits:2});
const tip = {background:'#061423', color:'#e6fbff', border:'1px solid #22d3ee77',borderRadius:8,fontSize:11};

function CalendarBody({panel:p,rows,title,properties:props,pointFilter}:PanelProps<CalendarConfig>) {
  const monthly=props?.calendarGrain==='month';
  const year=monthly ? calendarMonths(rows,p.divisor) : null;
  const result=monthly ? null : calendarData(rows,p);
  const weekly=props?.calendarGrain==='week';
  const data=year?.data ?? (weekly ? calendarWeeks(result?.data ?? []) : result?.data ?? []);
  const {left,right}=calendarAxes(data);
  const selectTime = (label:unknown) => {
    if (!pointFilter) return;
    const index = data.findIndex(item=>String(item.day)===String(label));
    const month = year ? year.year+'-'+String(index+1).padStart(2,'0') : result?.period;
    if (index < 0 || !month) return;
    const point = calendarPoint(pointFilter.dimension, month, props?.calendarGrain ?? 'day', index);
    if (point) pointFilter.pick(point);
  };
  const fontSize=monthly ? 9 : 10;
  const axisWidth=(ticks:number[])=>Math.max(32,...ticks.map(t=>String(t).length*7+10));
  return <>
    <div className="cl-panel-head dd-move-handle">
      {props?.showTitle!==false && <strong>{title}</strong>}
      {!weekly && result && <span className="cl-month">{result.date}</span>}
      {p.summary && result && <span className="cl-summary" title="Rata-rata per hari yang memiliki data">
        {p.summary}: YTD <b>{result.ytd}</b> | {result.month.slice(0,3)} <b>{result.current}</b>
      </span>}
    </div>
    {props?.showLegend!==false && <div className="cl-series-legend">
      {[...p.bars,p.line].map((item,i)=><span key={i}><i style={{color:item.color}}/>{item.label}</span>)}
    </div>}
    {!result && !year ? <div className="cl-panel-empty">No data</div> : <div className="cl-calendar-chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} onClick={pointFilter ? state=>selectTime(state.activeLabel) : undefined} margin={{top:12,right:10,bottom:0,left:0}} barCategoryGap={monthly ? "24%" : "18%"} maxBarSize={weekly ? 64 : undefined} stackOffset="sign">
          {props?.showGrid!==false && <CartesianGrid strokeDasharray="3 4" stroke="#08749b" opacity={0.32} vertical={false}/>}
          <XAxis hide={props?.showXAxis===false} dataKey="day" minTickGap={monthly?2:5} tick={{fill:'var(--cl-cyan)',fontSize}} axisLine={{stroke:'#00cfff',opacity:0.38}} tickLine={false} tickMargin={6}/>
          <YAxis hide={props?.showYAxis===false} yAxisId="left" tick={{fill:'var(--cl-cyan)',fontSize}} axisLine={false} tickLine={false} width={axisWidth(left.ticks)} {...left}/>
          <YAxis hide={props?.showYAxis===false} yAxisId="right" orientation="right" tick={{fill:p.line.color,fontSize}} axisLine={false} tickLine={false} width={axisWidth(right.ticks)} {...right}/>
          {props?.showTooltip!==false && <Tooltip cursor={{fill:'#00d9ff13',stroke:'#00d9ff55',strokeDasharray:'3 3'}} contentStyle={tip}
            labelFormatter={day=>year
              ? day+' '+year.year+' · '+p.line.label+' YTD '+format(year.data.find(r=>r.day===day)?.ytd ?? 0)+' '+p.unit
              : day+' · '+result?.date} formatter={(v,name,item)=>[format(Number(v))+(item.dataKey==='line'?' '+p.unit:''),name]}/>}
          {p.bars.map((b,i)=><Bar key={i} dataKey={'bar'+i} name={b.label} yAxisId="left" stackId="bars" radius={[2,2,0,0]} fill={b.color} isAnimationActive={false}/>)}
          <Line yAxisId="right" type="monotone" name={p.line.label} dataKey="line" stroke={p.line.color} strokeWidth={monthly?1.8:2.2}
            dot={{r:3,fill:monthly?'#ff5050':p.line.color,stroke:monthly?'white':p.line.color,strokeWidth:1}} activeDot={{r:5,fill:p.line.color,stroke:'#fff'}} isAnimationActive={false}/>
        </ComposedChart>
      </ResponsiveContainer>
    </div>}
  </>;
}

function ProfileBody({panel:p,rows,title,properties:props,tab,setTab,pointFilter}:PanelProps<ProfileConfig>&{tab:number;setTab:(n:number)=>void}) {
  const g=p.groups[tab];
  const {bands,slices,total,unknown}=profileSeries(rows,p,tab);
  const selected=pointFilter?.active;
  const split=(index:number,preview=false)=>{
    const s=slices[index];
    if(s)(preview?pointFilter?.preview:pointFilter?.pick)?.({column:g.field,value:s.name,predicate:s.predicate});
  };
  const chooseBand=(index:number,label:string)=>pointFilter?.pick({
    column:pointFilter.dimension, value:label, predicate:{operator:'profile_band',value:(bands.length-index-1)+':'+p.breaks},
  });
  const percent=(n:number)=>(total?100*n/total:0).toFixed(1)+'%';
  return <>
    <div className="cl-panel-head dd-move-handle">
      {props?.showTitle!==false && <strong>{title}</strong>}<span>{p.subtitle}</span>
    </div>
    <div className="cl-profile-grid">
      <div className="cl-donut-side">
        <div className="cl-segments">{p.groups.map((group,i)=>
          <button type="button" key={i} aria-pressed={i===tab} onClick={()=>setTab(i)}>{group.label}</button>)}
        </div>
        <div className="cl-ring">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={slices} onMouseEnter={(_,i)=>split(i,true)} onMouseLeave={()=>pointFilter?.preview?.()} onClick={pointFilter ? (_,i)=>split(i) : undefined} innerRadius="61%" outerRadius="83%" paddingAngle={2} cornerRadius={5} startAngle={90}
                endAngle={-270} stroke="none" dataKey="value" isAnimationActive={false}>
                {slices.map(s=><Cell fill={s.color} opacity={selected?.column===g.field && selected.value!==s.name ? 0.32 : 1} key={s.color+s.name}/>)}
              </Pie>
              {props?.showTooltip!==false && <Tooltip contentStyle={tip} itemStyle={{color:'#e6fbff'}} formatter={v=>format(Number(v))}/>}
            </PieChart>
          </ResponsiveContainer>
          <div className="cl-ring-label"><span>Total</span><strong>{format(total)}</strong>{p.unit}</div>
        </div>
        {props?.showLegend!==false && <div className="cl-mix-legend">{slices.map((s,i)=>
          <span key={i} style={{color:s.color}} {...(pointFilter && {role:'button', tabIndex:0,
            'aria-label':s.name, 'aria-pressed':selected?.column===g.field && selected.value===s.name,
            onMouseEnter:()=>split(i,true),onMouseLeave:()=>pointFilter.preview?.(),onClick:()=>split(i), onKeyDown:(e:React.KeyboardEvent)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();split(i);}}})}>{s.short} {format(s.value)}<br/>({percent(s.value)})</span>)}</div>}
      </div>
      <div className="cl-bands">
        <div className="cl-bands-title"><strong>{p.distribution}</strong><span>Count / Share</span></div>
        {props?.showLegend!==false && <div className="cl-band-legend">{slices.map((s,i)=>
          <span key={i} style={{color:s.color}}>● {s.name}</span>)}</div>}
        {bands.map((band,i)=><div className="cl-band" key={i}
          {...(pointFilter && {role:'button', tabIndex:0, 'aria-pressed':selected?.column===pointFilter.dimension && selected.value===band.label,
            onClick:()=>chooseBand(i,band.label),onKeyDown:(e:React.KeyboardEvent)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();chooseBand(i,band.label);}}})}
          title={props?.showTooltip===false?undefined:slices.map((s,j)=>s.name+' '+format(band.values[j])).join(' · ')}>
          <div><strong>{band.label}</strong><b>{format(band.count)}</b><span>{percent(band.count)}</span></div>
          <div className="cl-track">{slices.map((s,j)=><i key={j} style={{color:s.color,width:percent(band.values[j])}}/>)}</div>
        </div>)}
      </div>
    </div>
    {(!total || !!unknown) && <small className="cl-panel-note">{unknown?format(unknown)+' di luar kategori':'No data'}</small>}
  </>;
}

export function CombinedPanel({panel,rows,title,properties,height,period,viewer,pointFilter}:PanelProps<PanelConfig>&{
  height:number; period?:PanelPeriod; viewer?:PanelViewer;
}) {
  const [requestedTab,setTab]=useState(()=>panel.type==='profile_mix'
    ? Math.max(0,panel.groups.findIndex(g=>g.field===pointFilter?.active?.column)) : 0);
  const tab=panel.type==="profile_mix"?Math.min(requestedTab,panel.groups.length-1):0;
  const content=(data:ChartResultRow[])=>panel.type==='calendar_combo'
    ? <CalendarBody panel={panel} title={title} rows={data} pointFilter={pointFilter} properties={properties}/>
    : panel.type==='profile_mix'
      ? <ProfileBody panel={panel} title={title} rows={data} pointFilter={pointFilter} properties={properties} tab={tab} setTab={setTab}/>
      : <PieComparison panel={panel} rows={data} pointFilter={pointFilter} title={title} properties={properties}/>;
  const fullscreen=supportsPanel3D(panel,properties)
    ? (close:()=>void)=><PanelFullscreen panel={panel} title={title} rows={rows} properties={properties}
        tab={tab} setTab={setTab} close={close} period={period} mode={viewer?.mode} renderFlat={content}/>
    : undefined;
  if (viewer && fullscreen) return fullscreen(viewer.close);
  return <ExpandablePanel variant={panel.type} title={title} height={height} fullscreen={fullscreen}>
    {content(rows)}
  </ExpandablePanel>;
}
