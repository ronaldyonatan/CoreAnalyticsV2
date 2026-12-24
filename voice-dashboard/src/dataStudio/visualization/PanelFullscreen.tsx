import {useContext} from 'react';
import {FullscreenDrill} from './ExpandablePanel';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import DailyRevenueChart from '../../components/DailyRevenueChart';
import DemographyChart from '../../components/DemographyChart';
import {useTheme} from '../../theme/ThemeContext';
import {Chart3DBoundary} from '../chart3d/Chart3DBoundary';
import {Profile3D,MultiPanel3D} from './MultiPanel3D';
import {fullscreenFilters, calendarAxes, calendarData, calendarMonths, calendarWeeks, profileBands} from './panelConfig';
import type {CalendarConfig, PanelPeriod, ProfileConfig, PieConfig} from './panelConfig';
import type {ChartProperties, ChartResultRow} from './chartTypes';

type Props = {
  panel:CalendarConfig|ProfileConfig|PieConfig; title:string; rows:ChartResultRow[]; properties?:ChartProperties;
  period?:PanelPeriod; tab:number; setTab:(tab:number)=>void; mode?:'2d'|'3d'; close:()=>void;
  renderFlat:(rows:ChartResultRow[])=>ReactNode;
};

function canRenderScene() {
  try {
    const context=document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!context;
  } catch {
    return false;
  }
}

export function PanelFullscreen({panel,rows,title,properties,period,tab,setTab,mode,close,renderFlat}:Props) {
  const drill=useContext(FullscreenDrill);
  const {isStaticTheme}=useTheme();
  const [webgl]=useState(canRenderScene);
  const [three,setThree]=useState(!isStaticTheme && properties?.fullscreen3d!==false);
  const [preview,setPreview]=useState<{month:string;ytd:boolean;rows:ChartResultRow[]}>();
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  const data=preview?.rows ?? rows;
  const calendar=panel.type==='calendar_combo' && properties?.calendarGrain!=='month' ? calendarData(data,panel) : null;
  const monthly=panel.type==='calendar_combo' && properties?.calendarGrain==='month' ? calendarMonths(data,panel.divisor) : null;
  const month=preview?.month ?? period?.month ?? calendar?.period ?? (panel.type==='calendar_combo' ? data.find(r=>r.series==='year')?.dimension : undefined);
  const ytd=preview?.ytd ?? false;
  const year=month?.slice(0,4) ?? '';
  const selectedMonth=month ? Number(month.slice(5)) : undefined;
  const changePeriod=async (number:number, cumulative:boolean)=>{
    if (!period) return;
    const next=year+'-'+String(number).padStart(2,'0');
    request.current?.abort();
    setError('');
    if (next===period.month && !cumulative) {
      setPreview(undefined);
      setPending(false);
      return;
    }
    const controller=new AbortController();
    request.current=controller;
    setPending(true);
    try {
      const nextRows=await period.load(next,cumulative,controller.signal);
      if (!controller.signal.aborted) setPreview({month:next,ytd:cumulative,rows:nextRows});
    } catch {
      if (!controller.signal.aborted) setError('Periode gagal dimuat. Data sebelumnya tetap ditampilkan.');
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  };

  const flat=(notice?:string)=>drill&&!mode?<>{drill(close,notice?undefined:()=>setThree(true),preview)}</>:<div className={'cl-panel cl-flat-full cl-'+panel.type}>
    {!mode && <div className="cl-panel-actions">
      {!notice && <button type="button" onClick={()=>setThree(true)}>3D</button>}
      <button type="button" aria-label={'Tutup '+title} data-folder-close="" onClick={close}>×</button>
    </div>}
    {notice && <small role="status">{notice}</small>}
    {preview && <small>{preview.month}{ytd?' · YTD':''}</small>}
    {renderFlat(data)}
  </div>;
  if (mode ? mode==='2d' : !three) return flat();
  if (!webgl) return flat('WebGL 2 tidak tersedia. Grafik ditampilkan dalam 2D.');
  const controls=!mode && <button type="button" className="cl-flat-switch" onClick={()=>setThree(false)}>{drill?'2D Drill':'2D'}</button>;
  const filters=fullscreenFilters(panel.type,properties);
  const common={
    isLoaded:true, isFullscreen:true, selectedYear:year, selectedMonth, isPeriodLoading:pending,
    onExpand:close, onMonthChange:period && filters.month ? (m:number)=>void changePeriod(m,ytd) : undefined,
  };
  let scene:ReactNode;
    const periodControls=period&&selectedMonth&&(filters.month||filters.ytd)?
      <div className="cl-slice-period" role="group" aria-label="Periode grafik">
        {filters.month?<label>Bulan <select aria-label="Bulan grafik" value={selectedMonth} disabled={pending}
          onChange={e=>void changePeriod(Number(e.target.value),ytd)}>
          {['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'].map((name,i)=>
            <option key={name} value={i+1}>{name} {year}</option>)}
        </select></label>:<span>{month}</span>}
        {filters.ytd&&<button type="button" aria-pressed={ytd} disabled={pending}
          onClick={()=>void changePeriod(selectedMonth,!ytd)}>{ytd?'✓ YTD':'YTD'}</button>}
      </div>:null;
  if (panel.type==='pie' || panel.type==='donut') {
    scene=<MultiPanel3D panel={panel} rows={data} title={title} controls={<>{periodControls}{controls}</>} close={close} pieStyle={properties?.pie3dStyle ?? 'bars'}/>;
  } else if (panel.type==='calendar_combo' && properties?.calendarGrain && properties.calendarGrain!=='day') {
    const points=properties.calendarGrain==='month' ? monthly?.data : calendar ? calendarWeeks(calendar.data) : undefined;
    if (!points) return flat('Tidak ada data untuk periode ini.');
    scene=<MultiPanel3D panel={panel} rows={data} points={points} title={title} controls={controls} close={close}/>;
  } else if (panel.type==='calendar_combo') {
    if (!calendar) return flat('Tidak ada data untuk periode ini.');
    // The legacy scene draws bars above zero. Never mask refunds in a positive-only view.
    if (calendar.data.some(d=>d.bar0<0 || d.bar1<0 || d.line<0)) return flat('Nilai negatif ditampilkan dalam grafik 2D.');
    scene=<DailyRevenueChart {...common}
      dailyData={calendar.data.map(d=>({day:d.day,adm:d.bar0,sur:d.bar1,rev:d.line}))}
      presentation={{title:title.replace(/\s+on$/i,''),controls,bars:panel.bars,line:panel.line,unit:panel.unit,axes:calendarAxes(calendar.data)}}/>;
  } else if (panel.type==='profile_mix') {
    const groups=panel.groups.filter(g=>'values' in g);
    if(groups.length!==2||panel.groups.length!==2){
      scene=<Profile3D {...{panel,tab,setTab,title}} rows={data} controls={<>{periodControls}{controls}</>}/>;
    }else{
    const second=profileBands(data,panel,1);
    const bands=profileBands(data,panel,0).map((b,i)=>({
      label:b.label,male:b.first,female:b.second,newPatient:second[i].first,returningPatient:second[i].second,
    }));
    scene=<DemographyChart {...common} ytdActive={ytd}
      onYtdToggle={period && filters.ytd && selectedMonth ? ()=>void changePeriod(selectedMonth,!ytd) : undefined}
      donutMode={tab===0?'gender':'patient_type'} onDonutModeChange={value=>setTab(value==='gender'?0:1)}
      presentation={{title,controls,bands,groups,subtitle:panel.subtitle,distribution:panel.distribution}}/>;
    }
  } else return flat('Jenis chart belum didukung.');
  return <Chart3DBoundary fallback={flat('Tampilan 3D tidak tersedia. Grafik ditampilkan dalam 2D.')}>
    <div className="cl-panel-scene daily-tracking-expanded-chart" aria-busy={pending}>
      {scene}
      {error && <div role="alert">{error}</div>}
    </div>
  </Chart3DBoundary>;
}
