import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import {ChartColumn,RefreshCw} from 'lucide-react';
import {SharedChart} from '../dataStudio/visualization/SharedChart';
import {type SavedChart,type ChartResult} from '../dataStudio/visualization/chartTypes';
import {dashboardApi} from '../dataStudio/dashboardPersistence';
import {fit,type Slide,type Item,type ChartView} from './decks';

import {loadExhibit,Report,type Exhibit} from './Quarterly';
import {renderText,sameSource,type Filters} from './filters';

function LibraryChart({id,filters,view="original"}:{id:string;filters?:Filters;view?:ChartView}){
  const [result,setResult]=useState<Exhibit>();
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let live=true;
    setResult(undefined);setError('');
    async function fetchChart(){
      const chart=await dashboardApi<SavedChart>('/native-charts/'+encodeURIComponent(id));
      if(!live)return;
      const exhibit=await loadExhibit(chart,view,filters);
      if(live)setResult(exhibit);
    }
    const notices:Record<string,string>={
      FILTER_LIMIT:'Maksimal 8 kondisi per grafik. Kurangi filter.',
      PERIOD:'Pilih tahun dan kuartal di menu Filter.',
      MONTHLY:'Pilih grafik Monthly Revenue & YTD untuk tampilan ini.',
      SCOPE:'Hubungkan filter presentasi ke dataset grafik ini.',
      AMOUNT:'Pilih grafik jumlah Amount per kategori.'
    };
    fetchChart().catch(e=>{if(live)setError(notices[e.message]||'Grafik tidak tersedia. Periksa filter, akses grafik dan dataset.')});
    return ()=>{live=false};
  },[id,retry,filters,view]);
  if(error)return <div className="pd-status">{error}<button type="button" onClick={()=>setRetry(n=>n+1)}>Coba lagi</button></div>;
  if(!result)return <div role="status" className="pd-status"><RefreshCw size={19}/> Memuat grafik…</div>;
  if(result.view!=='original')return <Report {...result}/>;
  return <Plot {...result} outside={!!filters&&!sameSource(result.chart.config,filters)}/>;
}
function Plot({chart,data,outside}:{chart:SavedChart;data:ChartResult;outside:boolean}){
  const ref=useRef<HTMLDivElement>(null);
  const [height,setHeight]=useState(0);
  useLayoutEffect(()=>{
    setHeight(ref.current!.clientHeight);
    const observer=new ResizeObserver(([entry])=>setHeight(Math.floor(entry.contentRect.height)));
    observer.observe(ref.current!);
    return ()=>observer.disconnect();
  },[]);
  const {config}=chart;
  return <div className="pd-plot">
    <strong>{outside&&<span className="pd-outside">Di luar filter</span>}{chart.name}{data.is_sample?' · Sampel':''}{data.truncated?' · Hasil terbatas':''}</strong>
    <div ref={ref}>{height>0&&(data.rows.length?<SharedChart title={chart.name} rows={data.rows}
      kind={config.chart_type} properties={config.properties} height={height} compact={height<260}
      truncated={data.truncated} panel={config.panel}/>:<p>Belum ada data untuk grafik ini.</p>)}</div>
  </div>;
}

type Editing={selected:number;select:(index:number)=>void;change:(index:number,item:Item)=>void};
export function Stage({slide,edit,mini=false,filters}:{slide:Slide;edit?:Editing;mini?:boolean;filters?:Filters}){
  const frame=useRef<HTMLDivElement>(null);
  const [scale,setScale]=useState(0);
  const drag=useRef<{index:number;item:Item;startX:number;startY:number;resize:boolean}|null>(null);
  useLayoutEffect(()=>{
    setScale(Math.min(frame.current!.clientWidth/1280,frame.current!.clientHeight/720));
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      setScale(Math.min(width/1280,height/720));
    });
    observer.observe(frame.current!);
    return ()=>observer.disconnect();
  },[]);
  function start(e:PointerEvent<HTMLDivElement>,index:number,item:Item){
    if(!edit||e.button!==0)return;
    e.stopPropagation();
    edit.select(index);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={index,item,startX:e.clientX,startY:e.clientY,resize:(e.target as HTMLElement).classList.contains('pd-handle')};
  }
  function move(e:PointerEvent){
    const state=drag.current;
    if(!state||!edit||!scale)return;
    const {index,item,startX,startY,resize}=state;
    const dx=(e.clientX-startX)/scale,dy=(e.clientY-startY)/scale;
    edit.change(index,fit(item,resize?{w:item.w+dx,h:item.h+dy}:{x:item.x+dx,y:item.y+dy}));
  }
  return <div className="pd-fit" ref={frame} onPointerDown={()=>edit?.select(-1)}>
    {scale>0&&<div className="pd-slide" style={{transform:'translate(-50%,-50%) scale('+scale+')'}}>
      {slide.items.map((item,i)=><div key={i} className={'pd-element'+(edit?' editable':'')+(edit?.selected===i?' chosen':'')}
        style={{left:item.x,top:item.y,width:item.w,height:item.h}}
        onPointerDown={e=>start(e,i,item)} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null}}
        onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}}>
        <div className="pd-content">
          {item.kind==='text'?<div style={{color:item.color,fontSize:item.size,fontWeight:item.bold?700:400,textAlign:item.align,whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.17}}>{renderText(item.text,filters)}</div>:
            item.kind==='image'?<img src={item.src} alt="" draggable={false}/>:mini?<div className="pd-status"><ChartColumn size={92}/></div>:<LibraryChart key={JSON.stringify([item.chartId,filters,item.view])} id={item.chartId} filters={filters} view={item.view}/>}
        </div>
        {edit?.selected===i&&<span className="pd-handle"/>}
      </div>)}
    </div>}
  </div>;
}
