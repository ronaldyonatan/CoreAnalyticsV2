import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { Node } from '@tiptap/core';
import type { JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { AtSign, MessageCircle, Paperclip, Send } from 'lucide-react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import type { ProjectRecord } from './projectRecords';
import type { ProjectTask, TaskActor, TaskComment } from './projectTimeline';
import type { CommentPart, Mention, TaskAttachment } from './taskDetails';
import { attachFiles, canQueueComment, commentFiles, commentText, downloadAttachment, driveLinkType, fileSize, fileTypes } from './taskDetails';
import { adjacentKind, commentParts, commentTrigger, mentionResults } from './taskComments';
import type { MentionKind, MentionOption } from './taskComments';
import { driveCommand, GoogleDriveLink, ProjectMention, mentionCommands } from './taskReferences';
import { TaskDriveLink, type DriveRequest } from './TaskDriveLink';
import { MentionedBoard, TaskMentionPicker } from './TaskMentionPicker';
import type { BoardLink } from './TaskMentionPicker';
import './task-comments.css';

type Props = {
  options: MentionOption[]; task: ProjectTask; tasks: ProjectTask[]; records: ProjectRecord[]; actor: TaskActor;
  dirty: boolean; active: boolean; onSend: (comment: TaskComment) => void;
  onEditTask: (task: ProjectTask) => void; onOpenRecord: (record: ProjectRecord, origin: DOMRect) => void;
};

const InlineFile = Node.create({
  name: 'commentFile', inline: true, group: 'inline', atom: true,
  addAttributes: () => ({ file: { default: null, rendered: false } }),
  renderText: ({ node }) => node.attrs.file.name,
  renderHTML: ({ node }) => ['span', {
    class: 'ea-chat-file', contenteditable: 'false', title: node.attrs.file.name,
  }, ['span', node.attrs.file.name], ['button', {
    type: 'button', 'data-remove-file': node.attrs.file.id, 'aria-label': '× ' + node.attrs.file.name,
  }, '×']],
});

const extensions = [
  StarterKit.configure({
    blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false,
    heading: false, horizontalRule: false, italic: false, link: false, listItem: false,
    listKeymap: false, orderedList: false, strike: false, underline: false, trailingNode: false,
  }), ProjectMention, GoogleDriveLink, InlineFile,
];

function Composer({ options, en, onSend, focus }: {
  options: MentionOption[]; en: boolean; onSend: (text: string, parts: CommentPart[]) => void; focus: boolean;
}) {
  const t = (id: string, english: string) => en ? english : id;
  const fileInput = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [drag, setDrag] = useState(false);
  const [index, setIndex] = useState(0);
  const [scope, setScope] = useState<MentionKind>();
  const [dismissed, setDismissed] = useState(false);
  const [drive, setDrive] = useState<DriveRequest | null>(null);
  const editor = useEditor({
    extensions, autofocus: focus ? 'end' : false,
    editorProps: {
      attributes: { class: 'ea-chat-input', role: 'textbox', 'aria-multiline': 'true', 'aria-label': t('Tulis komentar','Write a comment') },
    },
    onUpdate: () => { setIndex(0); setDismissed(false); setError(''); },
    onBlur: () => setDismissed(true),
  });
  const state = useEditorState({ editor, selector: ({ editor: e }) => {
    if (!e) return null;
    const { $from, empty } = e.state.selection;
    const prefix = $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC');
    const trigger = empty ? commentTrigger(prefix, $from.pos) : null;
    const parts = commentParts(e.getJSON());
    return { trigger, text: commentText(parts), empty: e.isEmpty };
  } });
  const trigger = state?.trigger;
  const open = trigger && !dismissed;
  const commands = [
    { id: 'file', label: t('Lampirkan file', 'Attach file'), icon: Paperclip, keywords: 'attach file lampiran berkas' },
    driveCommand, ...mentionCommands(en),
  ] as const;
  const results = open && trigger.symbol === '@' ? mentionResults(options, trigger.query, scope, 'person') : null;
  const choices = trigger?.symbol === '/' ? commands
    .filter(item => (item.label + ' ' + item.keywords).toLowerCase().includes(trigger.query)) : [];
  const count = results ? results.items.length : choices.length;
  const current = index < count ? index : 0;
  const selectTab = (kind: MentionKind) => { setScope(kind); setIndex(0); };
  useEffect(() => {
    if (open) popup.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [open, current]);
  if (!editor || !state) return null;
  const invalid = state.text.length > 2000;
  function addFiles(files: File[], pos?: number) {
    if (!files.length) return;
    const existing = commentFiles(commentParts(editor!.getJSON()));
    try {
      const newFiles = attachFiles(existing, files).slice(existing.length);
      const content = newFiles.flatMap(file => [{ type: 'commentFile', attrs: { file } }, { type: 'text', text: ' ' }]);
      editor!.chain().focus().insertContentAt(pos ?? editor!.state.selection.from, content).run();
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      setError(code === 'count' ? t('Maksimal 20 lampiran per komentar.', 'Up to 20 attachments per comment.') :
        code === 'size' ? t('File harus berisi data. Batas 10 MB per file dan 30 MB per komentar.', 'Use non-empty files up to 10 MB each and 30 MB in total.') :
        t('Periksa nama dan tipe file. Format yang didukung ', 'Check file name and type. Supported formats ') + fileTypes.replaceAll(',', ', '));
    }
  }
  function insertSymbol(symbol: string) {
    const { $from } = editor!.state.selection;
    const prefix = $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC');
    setScope(undefined);
    editor!.chain().focus().insertContent({ type: 'text', text: (/\S$/.test(prefix) ? ' ' : '') + symbol }).run();
  }
  function choose(value: typeof choices[number]['id'] | Mention) {
    if (!trigger) return;
    const range = { from: trigger.from, to: trigger.to };
    if (value === 'file') {
      editor!.chain().focus().deleteRange(range).run();
      fileInput.current?.click();
    } else if (value === 'gdrive') {
      const origin = popup.current?.querySelector('[aria-selected=true]')?.getBoundingClientRect() ?? null;
      editor!.commands.deleteRange(range);
      setDrive({ position: range.from, origin });
    } else if (typeof value === 'string') {
      setScope(value === 'mention' ? undefined : value);
      editor!.chain().focus().insertContentAt(range, { type: 'text', text: '@' }).run();
    } else {
      setScope(undefined);
      editor!.chain().focus().insertContentAt(range, [
        { type: 'projectMention', attrs: value }, { type: 'text', text: ' ' },
      ]).run();
    }
  }
  function send() {
    const parts = commentParts(editor!.getJSON());
    const text = commentText(parts);
    if (text && text.length <= 2000) onSend(text, parts);
  }
  function onKey(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || (event.target as Element).closest('button')) return;
    if (event.key === '@' || event.key === '/') setScope(undefined);
    if (open && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setDismissed(true); return;
    }
    if (results && !trigger?.query && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault(); event.stopPropagation(); selectTab(adjacentKind(results.kind, event.key)); return;
    }
    if (open && count && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault(); event.stopPropagation();
      setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
      return;
    }
    if (event.shiftKey || (event.key !== 'Enter' && !(open && count && event.key === 'Tab'))) return;
    event.preventDefault(); event.stopPropagation();
    if (open && !event.metaKey && !event.ctrlKey) {
      if (results?.items[current]) choose(results.items[current].mention);
      else if (choices[current]) choose(choices[current].id);
      else setDismissed(true);
    } else send();
  }
  return <div className="ea-chat-composer" data-drag={drag || undefined}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDrag(true); } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Element)) setDrag(false); }}
    onDropCapture={event => {
      event.preventDefault(); event.stopPropagation(); setDrag(false);
      const pos = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
      addFiles(Array.from(event.dataTransfer.files), pos);
    }}>
    {results ? <div className="ea-chat-picker" data-mentions>
      <TaskMentionPicker {...results} current={current} searching={!!trigger?.query} en={en} onTab={selectTab} onChoose={choose} />
    </div> : open && <div className="ea-chat-picker" ref={popup} role="listbox" aria-label={t('Perintah','Commands')}>
      {choices.map(({ label, icon: Icon, id }, i) =>
        <button type="button" role="option" tabIndex={-1} aria-selected={current === i} key={id}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(id)}>
          <Icon /><span>{label}</span><small>/{id}</small>
        </button>)}
      {!choices.length && <small>{t('Tidak ada hasil. Esc untuk tutup.', 'No matches. Esc to dismiss.')}</small>}
    </div>}
    <div className="ea-chat-write" data-placeholder={state.empty ? t('Tulis komentar…  @ mention  / perintah', 'Write a comment…  @ mention  / commands') : undefined}
      onKeyDownCapture={onKey}
      onClick={event => {
        const id = (event.target as Element).closest<HTMLElement>('[data-remove-file]')?.dataset.removeFile;
        if (!id) return;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === 'commentFile' && node.attrs.file.id === id)
            editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        });
      }}
      onPasteCapture={event => {
        event.preventDefault(); event.stopPropagation();
        if (event.clipboardData.files.length) { addFiles(Array.from(event.clipboardData.files)); return; }
        const text = event.clipboardData.getData('text/plain');
        if (!text) return;
        const nodes: JSONContent[] = [];
        text.split(/\r?\n/).forEach((line, i) => {
          if (i) nodes.push({ type: 'hardBreak' });
          if (line) nodes.push({ type: 'text', text: line });
        });
        editor.chain().focus().insertContent(nodes).run();
      }}>
      <EditorContent editor={editor} />
    </div>
    {drive && <TaskDriveLink editor={editor} request={drive} en={en} onClose={() => setDrive(null)} />}
    {error && <p role="alert">{error}</p>}
    <div className="ea-chat-actions">
      <input hidden type="file" multiple accept={fileTypes} ref={fileInput} onChange={event => {
        addFiles(Array.from(event.target.files ?? [])); event.target.value = '';
      }} />
      <button type="button" title={t('Lampirkan file', 'Attach file')} aria-label={t('Lampirkan file', 'Attach file')} onClick={() => fileInput.current?.click()}><Paperclip /></button>
      <button type="button" title="Mention (@)" aria-label="Mention (@)" onClick={() => insertSymbol('@')}><AtSign /></button>
      <button type="button" title={t('Perintah (/)', 'Commands (/)')} aria-label={t('Perintah (/)', 'Commands (/)')} onClick={() => insertSymbol('/')}>/</button>
      {state.text.length > 1800 && <small data-invalid={invalid}>{state.text.length}/2000</small>}
      <button type="button" className="ea-primary" aria-label={t('Kirim komentar', 'Send comment')} title={t('Kirim (Enter) · Baris baru (Shift+Enter)', 'Send (Enter) · New line (Shift+Enter)')}
        disabled={!state.text || invalid} onClick={send}><Send /></button>
    </div>
  </div>;
}

export default function TaskCommentThread({ options, task, tasks, records, actor, dirty, active, onEditTask, onOpenRecord, onSend }: Props) {
  const en = useSpotlightLanguage().language === 'en';
  const t = (id: string, english: string) => en ? english : id;
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [linkedBoard, setLinkedBoard] = useState<BoardLink | null>(null);
  useEffect(() => {
    if (list.current && active) list.current.scrollTop = list.current.scrollHeight;
  }, [active, task.comments?.length]);
  function download(file: TaskAttachment) {
    setError('');
    downloadAttachment(file).catch(() => setError(t('Lampiran tidak dapat diunduh.', 'Unable to download attachment.')));
  }
  function renderPart(part: CommentPart, i: number) {
    if (typeof part === 'string') return part;
    if (part.kind === 'file') return <button key={i} type="button" className="ea-chat-file"
      title={t('Unduh ', 'Download ') + part.file.name} onClick={() => download(part.file)}>
      <Paperclip /><span>{part.file.name}</span><small>{fileSize(part.file.size)}</small>
    </button>;
    if (part.kind === 'gdrive') return driveLinkType(part.url)
      ? <a key={i} className="task-drive-link" href={part.url} title={part.url} target="_blank" rel="noopener noreferrer">{part.label}</a>
      : <span key={i}>{part.label}</span>;
    if (part.kind === 'person') return <span key={i} className="ea-chat-tag">@{part.label}</span>;
    if (part.kind === 'whiteboard') {
      const board = options.find(item => item.board?.id === part.id)?.board;
      return <button key={i} type="button" className="ea-chat-tag" onClick={event => {
        if (board) { setError(''); setLinkedBoard({ board, origin: event.currentTarget.getBoundingClientRect() }); }
        else setError(t('Whiteboard sudah tidak tersedia.', 'Whiteboard is no longer available.'));
      }}>@{board?.title || part.label}</button>;
    }
    const target = part.kind === 'task' ? tasks.find(item => item.id !== task.id && item.id === part.id) : undefined;
    const record = records.find(item => item.id === part.id && item.kind === part.kind);
    return <button key={i} type="button" className="ea-chat-tag" onClick={event => {
      setError('');
      if (target && dirty) setError(t('Simpan perubahan sebelum membuka task lain.', 'Save your changes before opening another task.'));
      else if (target) onEditTask(target);
      else if (record) onOpenRecord(record, event.currentTarget.getBoundingClientRect());
      else setError(t('Item ini sudah tidak tersedia.', 'This item is no longer available.'));
    }}>@{target?.name || record?.title || part.label}</button>;
  }
  return <div className="ea-chat-thread">
    <div className="ea-task-side-list" role="log" ref={list} aria-label={t('Komentar', 'Comments')}>
      {task.comments?.length ? task.comments.map(item => {
        const date = new Date(item.at);
        return <article className="ea-task-comment" key={item.id}>
          <header><strong>{item.author}</strong><time dateTime={item.at}>
            {Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(en ? 'en-GB' : 'id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
          </time></header>
          <p>{item.parts?.length ? item.parts.map(renderPart) : item.text}</p>
        </article>;
      }) : <div className="ea-chat-empty"><MessageCircle />
        <strong>{t('Mulai diskusi', 'Start a conversation')}</strong>
        <span>{t('Ketik @ untuk menyebut orang atau menautkan item proyek.', 'Type @ to mention a person or link a project item.')}</span>
      </div>}
    </div>
    {error && <p role="alert">{error}</p>}
    {linkedBoard && <MentionedBoard link={linkedBoard} en={en} onClose={() => setLinkedBoard(null)} />}
    <Composer key={version} options={options} en={en} focus={version > 0} onSend={(text, parts) => {
      if (!canQueueComment(tasks, parts)) {
        setError(t('Tunggu hingga unggahan sebelumnya selesai, lalu kirim lagi.', 'Wait for the previous upload, then send again.'));
        return;
      }
      onSend({ id: crypto.randomUUID(), author: actor.name, authorId: actor.id, at: new Date().toISOString(), text,
        ...(parts.some(part => typeof part !== 'string') && { parts }) });
      // A fresh undo stack cannot reinsert attachments from a sent message.
      setError(''); setVersion(last => last + 1);
    }} />
  </div>;
}
