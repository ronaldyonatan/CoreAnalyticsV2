import { coreConfirm } from '../components/coreDialog';
import { useLayoutEffect, useRef } from 'react';
import { PopupVoiceToggle } from '../components/VoiceCommandToggle';
import type { KeyboardEvent, MutableRefObject, ReactNode } from 'react';

type Props = { title:string; glyph:string; onClose:()=>void; children:ReactNode; origin?:DOMRect | null; originRef?:MutableRefObject<DOMRect | null>; busy?:boolean; dirty?:boolean; closeRequestRef?:MutableRefObject<(() => void) | null>; className?:string };
/** Same folder opening/closing geometry used by the Data Studio workspace. */
export default function FolderShell({title,glyph,onClose,children,origin,originRef,busy=false,dirty=false,closeRequestRef,className}:Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const animation = useRef<Animation | null>(null);
  const closing = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);
  const motionAllowed = () => document.documentElement.dataset.performance !== 'static' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const transformToOrigin = () => {
    const target = dialog.current?.getBoundingClientRect();
    const source = originRef?.current ?? origin;
    if (!source || !target || !target.width || !target.height) return 'translateY(12px) scale(.985)';
    return `translate(${source.left + source.width / 2 - (target.left + target.width / 2)}px, ${source.top + source.height / 2 - (target.top + target.height / 2)}px) scale(${Math.max(.05,Math.min(1,source.width/target.width))}, ${Math.max(.05,Math.min(1,source.height/target.height))})`;
  };
  useLayoutEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    const el=dialog.current;
    if (el && motionAllowed()) animation.current=el.animate([{transform:transformToOrigin(),opacity:.7},{transform:'translate(0,0) scale(1,1)',opacity:1}],{duration:240,easing:'cubic-bezier(.22,.68,.16,1)'});
    return () => {animation.current?.cancel();if(timer.current!==null) window.clearTimeout(timer.current); if(previousFocus.current?.isConnected) previousFocus.current.focus();};
    // Geometry is captured once when the folder opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const requestClose = async () => {
    if (busy || closing.current) return;
    const editing = dialog.current?.querySelector('.management-overlay');
    if ((dirty || editing) && !await coreConfirm('Tutup menu dan buang perubahan yang belum tersimpan?')) return;
    if (!dialog.current) return;
    const el=dialog.current;
    if (!el || !motionAllowed()) {onClose(); return;}
    closing.current=true; animation.current?.cancel();
    const current=el.animate([{transform:'translate(0,0) scale(1,1)',opacity:1},{transform:transformToOrigin(),opacity:.35}],{duration:180,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'});
    animation.current=current;
    const finish=()=>{if (!closing.current || animation.current!==current) return;closing.current=false;onClose();};
    current.onfinish=finish; timer.current=window.setTimeout(finish,280);
  };
  useLayoutEffect(() => {
    if (!closeRequestRef) return;
    closeRequestRef.current = requestClose;
    return () => { closeRequestRef.current = null; };
  });
  const onKeyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
    if(event.target instanceof Element && event.target.closest('dialog[open]'))return;
    if(event.key==='Escape') { if (event.target instanceof Element && event.target.closest('[role="dialog"]') !== dialog.current) return; event.preventDefault();event.stopPropagation();requestClose();return; }
    if(event.key!=='Tab') return;
    const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? []).filter(el=>el.getClientRects().length>0);
    if(!controls.length){event.preventDefault();return;}const first=controls[0],last=controls[controls.length-1];
    if(event.shiftKey&&(document.activeElement===first||!dialog.current?.contains(document.activeElement))){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  };
  return <div className="studio-window-overlay"><div ref={dialog} className={`studio-window${className ? ` ${className}` : ''}`} data-aurora-deck="v5" role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}><header className="studio-window-header"><div className="studio-window-heading"><span className="studio-window-glyph lobby-folder-glyph" aria-hidden="true">{glyph}</span><h2>{title}</h2></div><PopupVoiceToggle /><button ref={close} type="button" className="studio-window-close" aria-label="Tutup dan kembali ke Lobby" disabled={busy} onClick={requestClose}>×</button></header><div className="studio-window-content lobby-folder-content">{children}</div></div></div>;
}
