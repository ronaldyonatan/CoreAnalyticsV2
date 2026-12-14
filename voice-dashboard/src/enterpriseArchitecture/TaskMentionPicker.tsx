import { useEffect, useId, useRef } from 'react';
import { CalendarDays, CornerDownLeft, FileText, PenTool } from 'lucide-react';
import { Avatar } from '../dataStudio/OwnershipPicker';
import { taskStatuses } from './projectTimeline';
import { mentionKinds } from './taskComments';
import type { MentionKind, MentionOption } from './taskComments';
import type { Mention, Whiteboard } from './taskDetails';
import { EaFolderHeader } from './EaFolderHeader';
import { useEaDialogMotion } from './useEaDialogMotion';
import { BoardPreview } from './TaskWhiteboard';
import './task-mentions.css';

type Props = {
  en: boolean; kind: MentionKind; items: MentionOption[]; current: number; searching: boolean;
  onTab: (kind: MentionKind) => void;
  onChoose: (mention: Mention) => void;
};

export function TaskMentionPicker({ en, kind, items, current, searching, onTab, onChoose }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const labels = en
    ? { person: 'People', task: 'Tasks', document: 'Docs', meeting: 'Meetings', whiteboard: 'Whiteboards' }
    : { person: 'Orang', task: 'Task', document: 'Dokumen', meeting: 'Meeting', whiteboard: 'Whiteboard' };
  const statusNames = en ? { todo: 'Planned', doing: 'In progress', blocked: 'Blocked', done: 'Done' } : taskStatuses;
  const heading = searching ? (en ? 'Results' : 'Hasil pencarian') :
    kind === 'task' && items[0]?.recent ? (en ? 'Recent tasks' : 'Task terbaru') :
    kind === 'person' ? (en ? 'Project members' : 'Anggota proyek') :
    kind === 'task' ? (en ? 'Project tasks' : 'Task proyek') : labels[kind];
  const firstId = items[0]?.mention.id;
  useEffect(() => {
    const container = list.current;
    const option = container?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!container || !option) return;
    const { top, bottom } = option.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    if (!current) container.scrollTop = 0;
    else if (top < bounds.top) container.scrollTop -= bounds.top - top;
    else if (bottom > bounds.bottom) container.scrollTop += bottom - bounds.bottom;
  }, [current, kind, firstId]);
  return <div className="ea-mention-picker" onMouseDown={event => event.preventDefault()}>
    <div role="tablist" aria-label={en ? 'Mention categories' : 'Kategori mention'}>
      {mentionKinds.map(tab => <button key={tab} type="button" role="tab" tabIndex={-1}
        aria-selected={tab === kind} aria-controls={id} aria-label={labels[tab]} title={labels[tab]}
        onClick={() => onTab(tab)}>
        {tab === 'whiteboard' ? <PenTool /> : tab === 'meeting' ? <CalendarDays /> : labels[tab]}
      </button>)}
    </div>
    <div className="ea-mention-heading">{heading}<span>{items.length}</span></div>
    <div className="ea-mention-results" id={id} ref={list} role="listbox" aria-label={labels[kind]}>
      {items.map(({ mention, status, pic, picId, hint }, i) => {
        const statusName = status && statusNames[status];
        const title = [mention.label, statusName, pic, hint].filter(Boolean).join(' · ');
        return <button type="button" key={mention.id} tabIndex={-1} role="option" title={title}
          aria-label={title} aria-selected={current === i} onClick={() => onChoose(mention)}>
          {kind === 'person' ? <Avatar id={mention.id} name={mention.label} /> :
            kind === 'task' ? <i aria-hidden="true" data-status={status} /> :
            kind === 'document' ? <FileText /> : kind === 'meeting' ? <CalendarDays /> : <PenTool />}
          <span className="ea-mention-label">{mention.label}</span>
          {hint && <small>{hint}</small>}
          {pic && <Avatar id={picId || pic} name={pic} />}
          {current === i && <CornerDownLeft aria-hidden="true" />}
        </button>;
      })}
      {!items.length && <div className="ea-mention-empty">{searching ? (en ? 'No matches' : 'Tidak ada hasil') :
        (en ? 'No items in this category yet' : 'Belum ada item di kategori ini')}</div>}
    </div>
  </div>;
}

export type BoardLink = { board: Whiteboard; origin: DOMRect };

export function MentionedBoard({ link, onClose, en }: { link: BoardLink; onClose: () => void; en: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef(link.origin);
  const close = useEaDialogMotion(dialog, true, origin);
  return <dialog ref={dialog} className="ea-folder-dialog ea-mentioned-board" aria-label={link.board.title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(onClose); }}>
    <EaFolderHeader title={link.board.title} context="Whiteboard" closeLabel={en ? 'Close preview' : 'Tutup pratinjau'} onClose={() => close(onClose)} />
    <BoardPreview board={link.board} />
  </dialog>;
}
