import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Move, Plus, Scan } from 'lucide-react';
import type { layoutLineage } from './lineageLayout';

type Size = {width:number; height:number};
type Camera = {x:number; y:number; scale:number};
type Props = {
  scene:ReturnType<typeof layoutLineage>;
  anchor?:string;
  selection?:{x:number;y:number};
  size:Size;
  resize:(size:Size)=>void;
  fit:number;
  empty:boolean;
  disclosure:ReactNode;
  children:ReactNode;
};
const maxScale = 2.5;

// Keep camera updates local so moving the plane does not rebuild all cards and edges.
export default function LineageCanvas({scene,anchor,selection,size,resize,fit,empty,disclosure,children}:Props) {
  const stage = useRef<HTMLDivElement>(null);
  const hint = useId();
  const [camera,move] = useState<Camera|null>(null);
  const drag = useRef<{id:number; x:number; y:number}|null>(null);
  const dragged = useRef(false);
  const {x,y,scale} = camera ?? {x:0,y:0,scale:fit};
  // A collapsed diagram can have a much larger fit scale than the previous zoom.
  const minScale = Math.min(fit * .6,scale);
  const left = (size.width-scene.width*scale)/2+x;
  const top = (size.height-scene.height*scale)/2+y+scene.pad*scale;

  useLayoutEffect(()=>{
    const el=stage.current!;
    const measure=()=>resize({width:el.clientWidth,height:el.clientHeight});
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[resize]);
  // Reflow can move a card in both axes and change the padding for routed links.
  // Keep its screen centre fixed, including when a hidden selection closes the inspector.
  const previous=useRef({scene,size,left,top,scale});
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current={scene,size,left,top,scale};
    if(before.scene===scene)return;
    // After "Pas layar", continue fitting the viewport when entering/leaving fullscreen.
    if(!camera&&before.size!==size)return;
    const a=anchor&&before.scene.points.find(p=>p.node.key===anchor);
    const b=anchor&&scene.points.find(p=>p.node.key===anchor);
    if(!a||!b){move(null);return}
    const zoom=before.scale;
    const newLeft=before.left+(a.x-b.x)*zoom;
    const newTop=before.top+(a.y+a.height/2-b.y-b.height/2)*zoom;
    move({
      scale:zoom,
      x:newLeft-(size.width-scene.width*zoom)/2,
      y:newTop-(size.height-scene.height*zoom)/2-scene.pad*zoom,
    });
  });

  const pan = useCallback((dx:number,dy:number)=>{
    move(prev=>({x:(prev?.x??0)+dx,y:(prev?.y??0)+dy,scale:prev?.scale??fit}));
  },[fit]);

  // Coordinates are relative to the viewport centre. Keep the point under the cursor fixed.
  const zoom = useCallback((factor:number,px=0,py=0)=>{
    move(prev=>{
      const {x,y,scale}=prev??{x:0,y:0,scale:fit};
      const next=Math.min(maxScale,Math.max(minScale,scale*factor));
      if(next===scale)return prev;
      return {scale:next,x:px+(x-px)*next/scale,y:py+(y-py)*next/scale};
    });
  },[fit,minScale]);

  useLayoutEffect(()=>{
    const el=stage.current!;
    if(empty)return;
    function wheel(e:WheelEvent){
      if(!e.deltaY)return;
      e.preventDefault();
      const box=el.getBoundingClientRect();
      const unit=e.deltaMode===1?16:e.deltaMode===2?box.height:1;
      const delta=Math.max(-1,Math.min(1,e.deltaY*unit*(e.ctrlKey ? .01 : .002)));
      zoom(2**-delta,((e.clientX-box.left)/box.width-.5)*el.clientWidth,
        ((e.clientY-box.top)/box.height-.5)*el.clientHeight);
    }
    // React's delegated wheel listener is passive. Only intercept scrolling inside the diagram.
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>el.removeEventListener('wheel',wheel);
  },[zoom,empty]);

  function stopDrag(id:number){
    if(drag.current?.id!==id)return;
    drag.current=null;
    stage.current?.removeAttribute('data-dragging');
  }

  return <div className="lf-frame"
    data-detail-left={selection&&left+selection.x*scale>size.width/2}
    data-detail-top={selection&&top+selection.y*scale>size.height/2}>
    <div className="lf-stage" ref={stage} role="group" aria-label="Diagram aliran data" aria-describedby={hint} tabIndex={0}
      onFocus={e=>{
        if(e.target===e.currentTarget||!e.target.matches(':focus-visible'))return;
        const box=e.currentTarget.getBoundingClientRect(),rect=e.target.getBoundingClientRect();
        if(rect.left<box.left||rect.right>box.right||rect.top<box.top||rect.bottom>box.bottom)
          pan((box.left+box.right-rect.left-rect.right)/2,(box.top+box.bottom-rect.top-rect.bottom)/2);
      }}
      onKeyDown={e=>{
        if(empty||e.ctrlKey||e.metaKey||e.altKey)return;
        const step=50;
        if(e.key==='+'||e.key==='=')zoom(1.25);
        else if(e.key==='-')zoom(.8);
        else if(e.key==='0')move(null);
        else if(e.key.startsWith('Arrow'))pan(e.key==='ArrowLeft'?step:e.key==='ArrowRight'?-step:0,
          e.key==='ArrowUp'?step:e.key==='ArrowDown'?-step:0);
        else return;
        e.preventDefault();e.stopPropagation();
      }}
      onPointerDown={e=>{
        if(empty||e.button!==0||drag.current)return;
        dragged.current=false;
        // Capture on the button itself so a stationary click still opens its detail or branch.
        const target=(e.target as Element).closest('button')??e.currentTarget;
        target.setPointerCapture(e.pointerId);
        drag.current={id:e.pointerId,x:e.clientX,y:e.clientY};
      }}
      onPointerMove={e=>{
        const d=drag.current;
        if(d?.id!==e.pointerId)return;
        const dx=e.clientX-d.x,dy=e.clientY-d.y;
        if(!dragged.current){
          if(Math.hypot(dx,dy)<5)return;
          dragged.current=true;
          e.currentTarget.dataset.dragging='true';
        }
        const el=e.currentTarget,box=el.getBoundingClientRect();
        pan(dx*el.clientWidth/box.width,dy*el.clientHeight/box.height);
        d.x=e.clientX;d.y=e.clientY;
      }}
      onPointerUp={e=>stopDrag(e.pointerId)}
      onPointerCancel={e=>stopDrag(e.pointerId)}
      onLostPointerCapture={e=>stopDrag(e.pointerId)}
      onClickCapture={e=>{
        if(dragged.current&&e.detail>0){e.preventDefault();e.stopPropagation()}
      }}>
      {empty?<p className="lf-empty">Tidak ada objek yang cocok.</p>:
        <div className="lf-plane" style={{width:scene.width,height:scene.height-scene.pad,
          transform:'translate('+left+'px,'+top+'px) scale('+scale+')'}}>{children}</div>}
    </div>
    <div className="lf-tools">
      {disclosure}
      <span id={hint}><Move size={14}/> Gulir untuk zoom · Seret untuk menggeser · Klik untuk detail</span>
      <div className="lf-zoom" role="group" aria-label="Zoom diagram">
        <button type="button" disabled={empty||scale<=minScale} title="Perkecil (−)" aria-label="Perkecil" onClick={()=>zoom(.8)}><Minus size={16}/></button>
        <output>{Math.round(scale*100)}%</output>
        <button type="button" disabled={empty||scale>=maxScale} title="Perbesar (+)" aria-label="Perbesar" onClick={()=>zoom(1.25)}><Plus size={16}/></button>
        <button type="button" disabled={empty} title="Tampilkan seluruh diagram (0)" className="lf-fit" onClick={()=>move(null)}><Scan size={16}/> Pas layar</button>
      </div>
    </div>
  </div>
}
