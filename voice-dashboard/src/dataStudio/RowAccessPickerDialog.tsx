import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/** Keep the policy table one line tall; use the native dialog for focus and Escape. */
export default function RowAccessPickerDialog({ title, summary, disabled = false, children, trigger, iconOnly = false }: {
  title: string; summary: string; disabled?: boolean; children: ReactNode; trigger?: ReactNode; iconOnly?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && !disabled) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open, disabled]);
  return <>
    <button type="button" className={`datasets-action dataset-pdp-picker-trigger${iconOnly ? ' dataset-pdp-avatar-trigger' : ''}`} title={summary} aria-label={summary} disabled={disabled} onClick={() => setOpen(true)} aria-haspopup="dialog">{trigger || <span className="dataset-pdp-picker-summary">{summary}</span>}</button>
    <dialog ref={dialog} className="dataset-pdp-picker-dialog" aria-labelledby={heading} onCancel={event => { event.preventDefault(); event.stopPropagation(); }} onClose={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="dataset-pdp-picker-body">
        <header><h3 id={heading}>{title}</h3><button type="button" className="datasets-action" onClick={() => dialog.current?.close()}>Selesai</button></header>
        {open && !disabled && children}
        <p className="dataset-pdp-picker-hint">Pilihan masuk ke draft. Klik Simpan policy pada tabel untuk menyimpan.</p>
      </div>
    </dialog>
  </>;
}
