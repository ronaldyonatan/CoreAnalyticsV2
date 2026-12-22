import {useId,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {GripVertical} from 'lucide-react';
import type {labels} from './datasetAnalysis';

export const defaultPivotRatio=0.57;

type Props={
  children:ReactNode;chart?:ReactNode;copy:ReturnType<typeof labels>;
  preferred:RefObject<number>;
};

export default function PivotSplit({children,chart,copy:{t},preferred}:Props){
  const id=useId();
  const body=useRef<HTMLDivElement>(null);
  const divider=useRef<HTMLDivElement>(null);
  const drag=useRef<{pointer:number;offset:number}|null>(null);
  const [space,setSpace]=useState(0);
  const [ratio,setRatio]=useState(()=>preferred.current);
  const visible=!!chart;
  useLayoutEffect(()=>{
    if(!visible)return;
    const el=body.current!;
    const update=()=>setSpace(divider.current!.offsetWidth?el.clientWidth-divider.current!.offsetWidth:0);
    update();
    const observer=new ResizeObserver(update);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[visible]);

  // Clamp only the rendered width during a resize. Restore the preferred
  // proportion when the side panels close or full screen becomes available.
  const min=260;
  const max=Math.max(min,space-280);
  const clamp=(px:number)=>Math.min(max,Math.max(min,px));
  const width=clamp(space*ratio);
  const percent=(px:number)=>space?Math.round(100*px/space):0;
  function resize(px:number){
    if(!space)return;
    preferred.current=clamp(px)/space;
    setRatio(preferred.current);
  }
  function reset(){
    preferred.current=defaultPivotRatio;
    setRatio(preferred.current);
  }
  const hint=t('Geser untuk mengatur lebar. Klik dua kali untuk mengembalikan ukuran awal.','Drag to resize. Double-click to reset.');
  return <div ref={body} className="az-pivot-body" data-chart={visible}>
    <div id={id} className="az-scroll" data-pin="true" style={visible&&space?{flex:'0 0 '+width+'px'}:undefined}>
      {children}
    </div>
    {chart&&<>
      <div ref={divider} role="separator" className="az-divider" tabIndex={0} aria-controls={id}
        aria-orientation="vertical" aria-label={t('Lebar tabel pivot','Pivot table width')} title={hint}
        aria-valuemin={percent(min)} aria-valuemax={percent(max)} aria-valuenow={percent(width)}
        aria-valuetext={percent(width)+'% '+t('tabel','table')}
        onDoubleClick={reset}
        onPointerDown={e=>{
          if(e.button!==0||!e.isPrimary)return;
          const el=e.currentTarget;
          el.setPointerCapture(e.pointerId);
          el.focus({preventScroll:true});
          drag.current={pointer:e.pointerId,offset:e.clientX-el.getBoundingClientRect().left};
        }}
        onPointerMove={e=>{
          if(drag.current?.pointer!==e.pointerId)return;
          const el=body.current!;
          const rect=el.getBoundingClientRect();
          resize((e.clientX-rect.left-drag.current.offset)*el.clientWidth/rect.width);
        }}
        onLostPointerCapture={()=>{drag.current=null}}
        onKeyDown={e=>{
          const step=e.shiftKey?50:10;
          switch(e.key){
            case 'ArrowLeft':resize(width-step);break;
            case 'ArrowRight':resize(width+step);break;
            case 'Home':resize(min);break;
            case 'End':resize(max);break;
            case 'Enter':reset();break;
            default:return;
          }
          e.preventDefault();e.stopPropagation();
        }}>
        <GripVertical size={14} aria-hidden="true"/>
      </div>
      {chart}
    </>}
  </div>;
}
