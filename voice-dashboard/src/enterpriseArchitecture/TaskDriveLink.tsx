import { useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { EaFolderHeader } from './EaFolderHeader';
import { driveLinkType } from './taskDetails';
import { useEaDialogMotion } from './useEaDialogMotion';
import './task-drive-link.css';

export type DriveRequest = { position: number; origin: DOMRect | null };

export function TaskDriveLink({ editor, request, en, onClose }: {
  editor: Editor; request: DriveRequest; en: boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const origin = useRef(request.origin);
  const close = useEaDialogMotion(dialog, true, origin);
  useLayoutEffect(() => { input.current?.focus(); }, []);
  const [value, setValue] = useState('');
  const [label, setLabel] = useState('');
  const url = value.trim();
  const app = driveLinkType(url);
  const cancel = () => close(() => { onClose(); editor.commands.focus(); });
  function insert() {
    if (!app) { input.current?.focus(); return; }
    const attrs = { url, label: label.trim() || app };
    close(() => {
      onClose();
      editor.chain().focus().insertContentAt(request.position, [
        { type: 'driveLink', attrs }, { type: 'text', text: ' ' },
      ]).run();
    });
  }
  return <dialog className="ea-folder-dialog task-drive-dialog" ref={dialog} aria-label="Google Drive"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
        event.preventDefault(); insert();
      }
    }}>
    <EaFolderHeader title="Google Drive" closeLabel={en ? 'Close' : 'Tutup'} onClose={cancel} />
    <div className="task-drive-body">
      <label>{en ? 'Share link' : 'Tautan berbagi'}
        <input ref={input} inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://drive.google.com/…"
          value={value} onChange={event => setValue(event.target.value)} aria-invalid={!!url && !app} />
      </label>
      {url && !app && <small role="alert">{en ? 'Paste a Google Drive file or folder share link.' :
        'Tempel tautan berbagi file atau folder Google Drive.'}</small>}
      <label>{en ? 'Display name (optional)' : 'Nama tampilan (opsional)'}
        <input value={label} maxLength={160} placeholder={app || 'Google Drive'} onChange={event => setLabel(event.target.value)} />
      </label>
      <small>{en ? 'Access follows the sharing settings in Google Drive.' : 'Akses mengikuti izin berbagi di Google Drive.'}</small>
      <div className="task-drive-actions">
        <button type="button" onClick={cancel}>{en ? 'Cancel' : 'Batal'}</button>
        <button type="button" className="ea-primary" disabled={!app} onClick={insert}>{en ? 'Insert link' : 'Sisipkan tautan'}</button>
      </div>
    </div>
  </dialog>;
}
