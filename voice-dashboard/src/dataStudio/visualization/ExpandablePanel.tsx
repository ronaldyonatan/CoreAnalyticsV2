import {createPortal} from 'react-dom';
import {useRef, useState, type ReactNode} from 'react';
import './combined-panel.css';

export function ExpandablePanel({variant,title,height,children,fullscreen}:{
  fullscreen?:(close:()=>void)=>ReactNode;
  variant:string; title:string; height?:number; children:ReactNode;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [expanded,setExpanded]=useState<HTMLDialogElement|null>(null);
  function body(full:boolean) {
    return <div className={'cl-panel cl-'+variant} style={{'--panel-height':height ? height+'px' : '100%'} as React.CSSProperties}>
      <button type="button" className="cl-expand" aria-label={(full?'Tutup ':'Perbesar ')+title}
        onClick={()=>{ if(full) dialog.current?.close(); else if (dialog.current) {dialog.current.showModal();setExpanded(dialog.current);} }}>
        <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d={full?'M4 4L16 16M4 16L16 4':'M8 3H3V8M3 3L8 8M12 3H17V8M17 3L12 8M3 12V17H8M3 17L8 12M17 12V17H12M17 17L12 12'}/>
        </svg>
      </button>
      {children}
    </div>;
  }
  // Keep the 3D scene outside grid transforms and the designer's button styling.
  const modal=<dialog ref={dialog} className="cl-panel-modal" aria-label={title} onKeyDown={e=>e.stopPropagation()} onClose={()=>setExpanded(null)}>
      {expanded && (fullscreen ? fullscreen(()=>expanded.close()) : body(true))}
    </dialog>;
  return <>{body(false)}{fullscreen ? createPortal(modal,document.body) : modal}</>;
}
