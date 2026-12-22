import { useRef, useState, type ReactNode } from 'react';
import { GripVertical, RotateCcw, X } from 'lucide-react';

type Props = {nodeKey:string; label:string; children:ReactNode; onClose?:()=>void};
type Point = {x:number; y:number};
const percent = (offset:number, room:number) =>
  room>0 ? Math.max(0,Math.min(100,offset/room*100)) : 0;

export default function LineageDetail({nodeKey,label,children,onClose}:Props) {
  const panel=useRef<HTMLDivElement>(null);
  const drag=useRef<(Point & {pointer:number})|null>(null);
  const [position,setPosition]=useState<Point|null>(null);
  if(!onClose)return <div key={nodeKey} className="impact-detail" aria-live="polite">
    <small>{label}</small>{children}
  </div>;

  // Store fractions of the available travel so the handle stays reachable after a resize.
  function place(left:number,top:number) {
    const el=panel.current!;
    const bounds=el.parentElement!.getBoundingClientRect();
    const rect=el.getBoundingClientRect();
    setPosition({
      x:percent(left-bounds.left,bounds.width-rect.width),
      y:percent(top-bounds.top,bounds.height-rect.height),
    });
  }
  function stop(pointer:number) {
    if(drag.current?.pointer===pointer)drag.current=null;
  }
  const reset=()=>setPosition(null);
  const hint='Seret atau gunakan tombol panah untuk memindahkan panel. Klik dua kali untuk kembali ke posisi otomatis.';
  return <div className="lf-detail-layer">
    <div ref={panel} className="impact-detail" style={position?{
      left:position.x+'%',top:position.y+'%',
      transform:'translate(-'+position.x+'%, -'+position.y+'%)',
    }:undefined}>
      <div className="lf-detail-bar">
        <div className="lf-detail-grip" tabIndex={0} role="group" aria-label={'Geser panel detail. '+hint} title={hint}
          onPointerDown={e=>{
            if(e.button!==0||!e.isPrimary)return;
            const rect=panel.current!.getBoundingClientRect();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current={pointer:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
          }}
          onPointerMove={e=>{
            const d=drag.current;
            if(d?.pointer===e.pointerId)place(e.clientX-d.x,e.clientY-d.y);
          }}
          onPointerUp={e=>stop(e.pointerId)}
          onPointerCancel={e=>stop(e.pointerId)}
          onLostPointerCapture={e=>stop(e.pointerId)}
          onDoubleClick={reset}
          onKeyDown={e=>{
            const step=e.shiftKey?50:10;
            const {left,top}=panel.current!.getBoundingClientRect();
            switch(e.key){
              case 'ArrowLeft':place(left-step,top);break;
              case 'ArrowRight':place(left+step,top);break;
              case 'ArrowUp':place(left,top-step);break;
              case 'ArrowDown':place(left,top+step);break;
              case 'Home':reset();break;
              default:return;
            }
            e.preventDefault();e.stopPropagation();
          }}>
          <GripVertical size={17} aria-hidden="true"/><small>{label}</small>
        </div>
        {position&&<button type="button" className="lf-detail-reset" aria-label="Posisi otomatis" title="Posisi otomatis" onClick={reset}><RotateCcw size={15}/></button>}
        <button type="button" aria-label="Tutup detail" className="lf-close" onClick={onClose}><X size={16}/></button>
      </div>
      <div key={nodeKey} className="lf-detail-body" aria-live="polite">{children}</div>
    </div>
  </div>
}
