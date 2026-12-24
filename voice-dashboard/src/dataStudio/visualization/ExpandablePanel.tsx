import {createPortal} from 'react-dom';
import {createContext,useContext,useRef, useState, type ReactNode} from 'react';
import './combined-panel.css';

import type {ChartConfig,ChartResult,ChartResultRow} from './chartTypes';

type DrillRenderer=(close:()=>void,show3D?:()=>void,preview?:{config?:ChartConfig;result?:ChartResult;month:string;ytd:boolean;rows:ChartResultRow[]})=>ReactNode;
export const PeriodView=createContext<((close:()=>void)=>ReactNode)|null>(null);
export const FullscreenDrill=createContext<DrillRenderer|null>(null);

export function ExpandablePanel({variant,title,height,children,fullscreen}:{
  fullscreen?:(close:()=>void)=>ReactNode;
  variant:string; title:string; height?:number; children:ReactNode;
}) {
  const periodView=useContext(PeriodView);
  const drill=useContext(FullscreenDrill);
  const dialog=useRef<HTMLDialogElement>(null);
  const [expanded,setExpanded]=useState<HTMLDialogElement|null>(null);
  function body(full:boolean) {
    return <div className={'cl-panel cl-'+variant} style={{'--panel-height':height ? height+'px' : '100%'} as React.CSSProperties}>
      <button type="button" data-folder-close={full?"":undefined} className="cl-expand" aria-label={(full?'Tutup ':'Perbesar ')+title}
        onClick={()=>{ if(full) dialog.current?.close(); else if (dialog.current) {dialog.current.showModal();setExpanded(dialog.current);} }}>
        <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d={full?'M4 4L16 16M4 16L16 4':'M8 3H3V8M3 3L8 8M12 3H17V8M17 3L12 8M3 12V17H8M3 17L8 12M17 12V17H12M17 17L12 12'}/>
        </svg>
      </button>
      {children}
    </div>;
  }
  // Keep the 3D scene outside grid transforms and the designer's button styling.
  const modal=<dialog ref={dialog} className="cl-panel-modal cl-chart-folder" aria-label={title} onKeyDown={e=>e.stopPropagation()} onClose={()=>setExpanded(null)}>
      <div className="cl-folder-tab">
        <span aria-hidden="true">◇</span><strong title={title}>{title}</strong>
        <button type="button" aria-label={'Tutup layar penuh '+title} onClick={()=>dialog.current?.close()}>×</button>
      </div>
      <div className="cl-folder-body">{expanded && (periodView ? periodView(()=>expanded.close()) : fullscreen ? fullscreen(()=>expanded.close()) : drill ? drill(()=>expanded.close()) : body(true))}</div>
    </dialog>;
  return <>{body(false)}{periodView || fullscreen || drill ? createPortal(modal,document.body) : modal}</>;
}
