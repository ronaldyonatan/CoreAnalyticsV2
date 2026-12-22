import {useLayoutEffect, useRef, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Activity, RefreshCw, X} from 'lucide-react';

type Props={
  title:string; en:boolean; close:()=>void; children:ReactNode;
  className:string; refresh?:()=>void; loading?:boolean;
};

export default function HealthFolder({title,en,close,children,className,refresh,loading}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return createPortal(<dialog className={'dhc '+className} ref={dialog} aria-label={title}
    onCancel={event=>{event.preventDefault();event.stopPropagation();close()}} onKeyDown={event=>event.stopPropagation()}>
    <header className="dhc-tab">
      <strong><Activity size={17} aria-hidden="true"/>{title}</strong>
      <div className="dhc-sync">
        {refresh&&<button type="button" aria-label={en?'Refresh health':'Muat ulang status'} onClick={refresh} disabled={loading}>
          <RefreshCw size={15} className={loading?'dhc-spin':''}/>
        </button>}
        <button type="button" onClick={close} aria-label={en?'Close':'Tutup'}><X size={17}/></button>
      </div>
    </header>
    {children}
  </dialog>,document.body);
}
