import {useEffect, useMemo, useRef, useState} from 'react';
import {parseTemplate, renderTemplate, TEMPLATE_LIMIT} from './htmlTemplate';

export default function TemplateEditor({html, bound, onCancel, onApply}:{
  html:string; bound:string[]; onCancel:()=>void; onApply:(source:string, names:string[])=>void;
}) {
  const [source,setSource] = useState(html);
  const [slot,setSlot] = useState('');
  const [view,setView] = useState('');
  const code = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el=dialog.current!;
    el.showModal();
    return () => el.close();
  },[]);
  const parsed = useMemo(() => parseTemplate(source),[source]);
  const removed = bound.filter(s => !parsed.slots.includes(s));
  const addSlot = () => {
    const el = code.current!;
    const markup = `<div data-slot="${slot}"></div>`;
    el.setRangeText(markup,el.selectionStart,el.selectionEnd,'end');
    setSource(el.value); setSlot(''); el.focus();
  };
  return <dialog className="dd-html-dialog" ref={dialog} aria-label="Edit HTML Template"
    onCancel={e => {e.preventDefault(); onCancel();}} onKeyDown={e => e.stopPropagation()}>
    <div className="dd-folder-heading"><strong>HTML Template</strong><button type="button" aria-label="Tutup editor HTML" onClick={onCancel}>×</button></div>
    <div className="dd-html-dialog-title"><strong>Edit template</strong>
      <button type="button" onClick={onCancel}>Batal</button>
      <button type="button" className="dd-apply-html" disabled={!!parsed.error || !source.trim()} onClick={() => onApply(source,parsed.slots)}>Terapkan</button>
    </div>
    <div className="dd-html-tools">
      <input aria-label="Nama slot" placeholder="Nama slot" maxLength={48} value={slot} onChange={e=>setSlot(e.target.value.trim())}/>
      <button type="button" disabled={!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(slot) || parsed.slots.includes(slot)} onClick={addSlot}>＋ Sisipkan slot</button>
      <small>Letakkan kursor di posisi yang diinginkan. Setelah diterapkan, tarik chart atau filter ke slot di kanvas. Untuk template tanpa slot, tambahkan <code>data-expand="Judul"</code> di elemen terluar agar bisa diperbesar.</small>
    </div>
    <textarea ref={code} aria-label="Kode HTML" spellCheck={false} value={source} maxLength={TEMPLATE_LIMIT}
      onChange={e => setSource(e.target.value)}/>
    <div className="dd-html-preview-title"><strong>Pratinjau tata letak</strong>
      {parsed.views.length > 1 && <select value={view} aria-label="Pratinjau tampilan" onChange={e=>setView(e.target.value)}>
        {parsed.views.map(name=><option key={name}>{name}</option>)}
      </select>}
      <small>HTML dan CSS inline. JavaScript, event HTML, dan sumber eksternal tidak dijalankan.</small>
    </div>
    {parsed.error ? <div role="alert" className="dd-error">{parsed.error}</div> :
      <div className="dd-html-preview daily-tracking-root">{renderTemplate(parsed, name =>
        <span className="dd-slot-placeholder">{name}</span>, view)}</div>}
    {!parsed.error && removed.length > 0 && <small role="status">Chart dari slot {removed.join(', ')} akan dikembalikan ke bawah kanvas.</small>}
  </dialog>;
}
