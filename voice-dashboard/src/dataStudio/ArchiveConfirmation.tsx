import { useEffect, useId, useRef, useState } from 'react';
import './archive-confirmation.css';

import LineageImpact from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
export default function ArchiveConfirmation({ kind, name, objectId, onCancel, onConfirm }: {
  kind: 'pipeline' | 'dataset' | 'koneksi';
  name: string; objectId?:string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [confirmation, setConfirmation] = useState('');
  const [checking,setChecking]=useState(lineageEnabled&&!!objectId);
  const confirmed = confirmation === 'DELETE'&&!checking;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function close(handler: () => void) {
    dialog.current?.close();
    handler();
  }

  return <dialog ref={dialog} className="studio-archive-confirmation" aria-labelledby={title}
    aria-describedby={description} onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); close(onCancel); }}>
    <h2 id={title}>Arsipkan {kind}?</h2>
    <p id={description}><strong>{name}</strong> akan dipindahkan ke Arsip dan dapat dipulihkan.</p>
    {lineageEnabled&&objectId&&<LineageImpact compact onChecking={setChecking} root={{kind:kind==='koneksi'?'connection':kind,id:objectId,name}}/>}
    <form onSubmit={event => {
      event.preventDefault();
      if (confirmed) close(onConfirm);
    }}>
      <label className="studio-archive-confirmation-field">
        <span>Ketik <strong>DELETE</strong> untuk mengonfirmasi.</span>
        <input type="text" value={confirmation} onChange={event => setConfirmation(event.target.value)}
          autoComplete="off" autoCapitalize="off" spellCheck={false}/>
      </label>
      <div className="studio-archive-confirmation-actions">
        <button type="button" className="u-dataset-action" onClick={() => close(onCancel)}>Batal</button>
        <button type="submit" className="u-dataset-action is-primary" disabled={!confirmed}>Arsipkan</button>
      </div>
    </form>
  </dialog>;
}
