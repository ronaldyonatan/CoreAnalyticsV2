import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Node } from '@tiptap/core';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { driveCommand, GoogleDriveLink, ProjectMention, mentionCommands } from './taskReferences';
import { TaskDriveLink, type DriveRequest } from './TaskDriveLink';
import { adjacentKind, boardReferences, mentionResults } from './taskComments';
import type { MentionKind, MentionOption } from './taskComments';
import { MentionedBoard, TaskMentionPicker } from './TaskMentionPicker';
import type { BoardLink } from './TaskMentionPicker';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import {
  AtSign, Bold, ChevronDown, Code, File, Heading2, Italic,
  List, ListChecks, ListOrdered, Maximize2, Minimize2, Paperclip, PenTool, Redo2, Strikethrough, Table2, Trash2, Underline, Undo2, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { readNavigation, writeNavigation } from '../navigationSession';
import type { ProjectRecord } from './projectRecords';
import type { ProjectTask } from './projectTimeline';
import { attachFiles, boardBlock, boardsInDocument, downloadAttachment, fileSize, fileTypes, spreadsheetTable, taskDocument } from './taskDetails';
import type { Mention, TaskDetails, Whiteboard } from './taskDetails';
import { BoardPreview, TaskWhiteboard } from './TaskWhiteboard';
import './task-details.css';

type Props = {
  options: MentionOption[]; projectId: string; userId?: string; dialogReady: boolean;
  task: ProjectTask; tasks: ProjectTask[]; records: ProjectRecord[]; dirty: boolean;
  onChange: (change: TaskDetails & { description?: string }) => void;
  onEditTask: (task: ProjectTask) => void;
  onOpenRecord: (record: ProjectRecord, origin: DOMRect) => void;
};
type Choice = { keywords?: string; label: string; type: string; icon: LucideIcon; run: () => void };
type Menu = { kind: '@' | '/'; top: number; left: number; space: number; above: boolean; typed: boolean };
const BoardContext = createContext<{
  boards: Whiteboard[];
  edit: (value: Whiteboard, origin: DOMRect) => void;
  remove: (id: string, name: string, run: () => void) => ReactNode;
} | null>(null);

function InlineBoard({ node, deleteNode, selected }: NodeViewProps) {
  const access = useContext(BoardContext);
  const board = access?.boards.find(item => item.id === node.attrs.id);
  if (!access || !board) return <NodeViewWrapper contentEditable={false} />;
  return <NodeViewWrapper contentEditable={false} className="task-inline-board" data-selected={selected}>
    <div className="task-board-heading">
      <PenTool aria-hidden="true" /><strong title={board.title}>{board.title}</strong>
      <button type="button" onClick={event => access.edit(board, event.currentTarget.getBoundingClientRect())}>Edit</button>
      {access.remove(board.id, board.title, deleteNode)}
    </div>
    <button type="button" className="task-board-preview" aria-label={'Edit whiteboard · ' + board.title}
      onClick={event => access.edit(board, event.currentTarget.getBoundingClientRect())}>
      <BoardPreview board={board} />
    </button>
  </NodeViewWrapper>;
}

const WhiteboardBlock = Node.create({
  name: 'taskWhiteboard', group: 'block', atom: true,
  addAttributes: () => ({ id: { default: '', rendered: false } }),
  renderHTML: () => ['div', 'Whiteboard'],
  addNodeView: () => ReactNodeViewRenderer(InlineBoard),
});

const extensions = [
  StarterKit.configure({ heading: { levels: [1,2,3] }, link: false }),
  TaskList, TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: true, lastColumnResizable: false, cellMinWidth: 64 } }), ProjectMention, GoogleDriveLink, WhiteboardBlock,
];

export default function TaskDetailsEditor({ options, projectId, userId, dialogReady, task, tasks, records, dirty, onChange, onEditTask, onOpenRecord }: Props) {
  const en = useSpotlightLanguage().language === 'en';
  const t = (id: string, english: string) => en ? english : id;
  const label = t('Rincian pekerjaan', 'Task details');
  const region = useRef<HTMLDivElement>(null);
  const [fileInput, setFileInput] = useState<HTMLInputElement | null>(null);
  const [boardButton, setBoardButton] = useState<HTMLButtonElement | null>(null);
  const [restored] = useState(() => {
    const saved = readNavigation<{ projectId: string; taskId: string; boardId?: string; expanded?: boolean }>('ea-whiteboard', userId);
    return saved?.projectId === projectId && saved.taskId === task.id ? saved : null;
  });
  const [expanded, setExpanded] = useState(restored?.expanded === true);
  const [board, setBoard] = useState<{ value: Whiteboard; origin: DOMRect | null; insertAt?: number } | null>(() => {
    const value = task.whiteboards?.find(item => item.id === restored?.boardId);
    return value ? { value, origin: null } : null;
  });
  useEffect(() => {
    writeNavigation('ea-whiteboard', userId, { projectId, taskId: task.id, boardId: board?.value.id, expanded });
  }, [userId, projectId, task.id, board, expanded]);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [scope, setScope] = useState<MentionKind>();
  const [linkedBoard, setLinkedBoard] = useState<BoardLink | null>(null);
  const [drive, setDrive] = useState<DriveRequest | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [removeId, setRemoveId] = useState('');
  const boards = task.whiteboards ?? [];
  const files = task.attachments ?? [];
  // Keep detached drawings available for editor undo, but only save referenced ones.
  const library = useRef(boards);
  const [initialDocument] = useState(() => taskDocument(task));
  const editor = useEditor({
    extensions, content: initialDocument,
    editorProps: { attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, class: 'task-prose' } },
    onUpdate: ({ editor: e }) => {
      setError('');
      const details = e.getJSON();
      onChange({ details, description: e.getText({ blockSeparator: '\n' }).trim(),
        ...(library.current.length > 0 && { whiteboards: boardsInDocument(details, library.current) }) });
    },
  });
  const selection = useEditorState({ editor, selector: ({ editor: e }) => ({
    active: ['heading','bold','italic','underline','strike','code','bulletList','orderedList','taskList','table'].filter(name => e?.isActive(name)),
    empty: e?.isEmpty, undo: e?.can().undo(), redo: e?.can().redo(),
  }) });
  if (!editor) return null;
  const toggleSize = () => {
    setMenu(null);
    setExpanded(value => !value);
    editor.commands.focus();
  };
  const active = (name: string) => selection?.active.includes(name);
  function addFiles(selected: File[]) {
    if (!selected.length) return;
    try {
      onChange({ attachments: attachFiles(files, selected) }); setError('');
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      setError(code === 'count' ? t('Maksimal 20 lampiran per task.', 'Up to 20 attachments per task.') :
        code === 'size' ? t('Gunakan file berisi data, maksimal 10 MB per file dan 30 MB per simpan.', 'Choose non-empty files up to 10 MB each and 30 MB per save.') :
        t('Periksa nama dan format file. Format yang didukung ', 'Check the file name and format. Supported formats ') + fileTypes.replaceAll(',', ', '));
    }
  }
  function openBoard() {
    if (boards.length >= 10) { setError(t('Maksimal 10 papan per task.', 'Up to 10 boards per task.')); return; }
    const origin = boardButton?.getBoundingClientRect() ?? null;
    setBoard({ value: { id: crypto.randomUUID(), title: 'Whiteboard ' + (boards.length+1), shapes: [] },
      origin, insertAt: editor!.state.selection.from });
  }
  function applyBoard(value: Whiteboard) {
    if (!editor || !board) return;
    if (board.insertAt !== undefined) {
      library.current = [...library.current, value];
      // Leave a text cursor after the diagram. A selected atom would otherwise
      // be replaced by the first character typed into an empty description.
      const { parent, parentOffset } = editor.state.doc.resolve(board.insertAt);
      const block = boardBlock(value.id);
      const withParagraph = [block, { type: 'paragraph' }];
      const content = parent.isTextblock && parentOffset < parent.content.size ? block : withParagraph;
      editor.chain().focus().insertContentAt(board.insertAt, content).run();
      if (!boardsInDocument(editor.getJSON(), [value]).length) {
        // A restricted block (for example code) may not accept a drawing here.
        editor.commands.insertContentAt(editor.state.doc.content.size, withParagraph);
      }
    } else {
      library.current = library.current.map(item => item.id === value.id ? value : item);
      const details = editor.getJSON();
      onChange({ details, whiteboards: boardsInDocument(details, library.current) });
    }
    setBoard(null);
  }
  function openMenu(kind: Menu['kind'], button?: HTMLElement) {
    const bounds = region.current!.getBoundingClientRect();
    const at = button?.getBoundingClientRect() ?? editor!.view.coordsAtPos(editor!.state.selection.from);
    const below = window.innerHeight - at.bottom - (expanded ? 14 : 86);
    const aboveSpace = at.top - (expanded ? 12 : 52);
    const above = below < 330 && aboveSpace > below;
    const menuWidth = 20 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    setScope(undefined);
    setMenu({ kind, typed: !button, above, space: Math.max(145, above ? aboveSpace : below),
      top: (above ? at.top - 6 : at.bottom + 6) - bounds.top,
      left: Math.max(0, Math.min(at.left - bounds.left, bounds.width - menuWidth - 2)) });
    setQuery(''); setIndex(0); setError('');
  }
  function insertMention(mention: Mention) {
    setMenu(null);
    editor!.chain().focus().insertContent([{ type: 'projectMention', attrs: mention }, { type: 'text', text: ' ' }]).run();
  }
  const insertActions: Choice[] = [
    { label: t('Tabel', 'Table'), type: '3 × 3', icon: Table2, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: 'Whiteboard', type: '', icon: PenTool, run: () => openBoard() },
    { label: t('Lampiran', 'Attach'), type: '/file · 10 MB', icon: Paperclip, run: () => fileInput?.click() },
  ];
  const [checklist, heading, bullets, numbered, codeBlock]: Choice[] = [
    { label: 'Checklist', type: '', icon: ListChecks, run: () => editor.chain().focus().toggleTaskList().run() },
    { label: t('Judul', 'Heading'), type: 'H2', icon: Heading2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: t('Daftar', 'List'), type: '', icon: List, run: () => editor.chain().focus().toggleBulletList().run() },
    { label: t('Daftar bernomor', 'Numbered list'), type: '', icon: ListOrdered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: t('Blok kode', 'Code block'), type: '', icon: Code, run: () => editor.chain().focus().toggleCodeBlock().run() },
  ];
  const mentionActions = mentionCommands(en).map(({ id, label, keywords, icon }) => ({
    label, keywords, type: '/' + id, icon, run: () => {
      if (menu) setMenu({ ...menu, kind: '@', typed: false });
      setScope(id === 'mention' ? undefined : id);
      setQuery(''); setIndex(0);
    },
  }));
  const driveAction: Choice = { ...driveCommand, type: '/gdrive', run: () => {
    const menu = document.activeElement?.closest('.task-command');
    const source = menu?.querySelector('button:hover') ?? menu?.querySelector('[data-active=true]');
    setDrive({ position: editor.state.selection.from, origin: source?.getBoundingClientRect() ?? null });
  } };
  const commands: Choice[] = [...insertActions, driveAction, ...mentionActions, checklist, heading, bullets, numbered, codeBlock];
  const choices = menu?.kind !== '/' ? [] : commands
    .filter(item => (item.label + ' ' + item.type + ' ' + (item.keywords ?? '')).toLowerCase().includes(query.trim().toLowerCase()));
  const results = menu?.kind === '@' ? mentionResults([
    ...options.filter(item => item.ownerTaskId !== task.id),
    ...boardReferences(boards, task.name, task.id),
  ], query, scope, 'task') : null;
  const count = results ? results.items.length : choices.length;
  const selectTab = (kind: MentionKind) => { setScope(kind); setIndex(0); };
  const choose = (item: Choice) => { setMenu(null); item.run(); };
  function shortcut(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || (event.key !== '@' && event.key !== '/')) return;
    const { $from, empty } = editor!.state.selection;
    if (!empty || $from.parent.type.spec.code || editor!.isActive('code') || ($from.parentOffset && !/\s$/.test($from.parent.textBetween(0, $from.parentOffset)))) return;
    event.preventDefault(); event.stopPropagation(); openMenu(event.key);
  }
  function follow(button: HTMLElement) {
    const { id, kind } = button.dataset;
    if (kind === 'whiteboard') {
      const own = boards.find(item => item.id === id);
      const origin = button.getBoundingClientRect();
      if (own) { setBoard({ value: own, origin }); return; }
      const other = options.find(item => item.ownerTaskId !== task.id && item.board?.id === id)?.board;
      if (other) { setLinkedBoard({ board: other, origin }); return; }
    } else if (kind === 'task') {
      const target = tasks.find(item => item.id === id && id !== task.id);
      if (target && dirty) { setError(t('Simpan perubahan sebelum membuka task lain.', 'Save your changes before opening another task.')); return; }
      if (target) { onEditTask(target); return; }
    } else {
      const target = records.find(item => item.id === id && item.kind === kind);
      if (target) { onOpenRecord(target, button.getBoundingClientRect()); return; }
    }
    setError(t('Item ini sudah tidak tersedia.', 'This item is no longer available.'));
  }
  const format = [
    ['bold', Bold, t('Tebal','Bold'), () => editor.chain().focus().toggleBold().run()],
    ['italic', Italic, t('Miring','Italic'), () => editor.chain().focus().toggleItalic().run()],
    ['underline', Underline, t('Garis bawah','Underline'), () => editor.chain().focus().toggleUnderline().run()],
    ['strike', Strikethrough, t('Coret','Strike'), () => editor.chain().focus().toggleStrike().run()],
    ['bulletList', List, bullets.label, bullets.run], ['orderedList', ListOrdered, numbered.label, numbered.run],
    ['taskList', ListChecks, 'Checklist', checklist.run],
  ] as const;
  const remove = (id: string, name: string, run: () => void) => removeId !== id ?
    <button type="button" aria-label={t('Lepas ', 'Remove ') + name} onClick={() => setRemoveId(id)}><X /></button> :
    <><button type="button" onClick={() => { run(); setRemoveId(''); }}>{t('Lepas', 'Remove')}</button>
      <button type="button" onClick={() => setRemoveId('')}>{t('Batal','Cancel')}</button></>;
  return <section className="ea-task-description task-details" data-task-auxiliary data-expanded={expanded || undefined} aria-label={label}
    onKeyDown={event => {
      if (expanded && event.key === 'Escape' && !board && !linkedBoard && !drive && !menu && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        toggleSize();
      }
    }}>
    <div className="task-details-caption">
      <span>{label}</span>
      <small>{t('Ketik / untuk menu atau @ untuk menautkan', 'Type / for commands or @ to mention')}</small>
      <button type="button" autoFocus={restored?.expanded && !restored.boardId} aria-pressed={expanded} onClick={toggleSize}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        {expanded ? t('Keluar layar penuh', 'Exit fullscreen') : t('Layar penuh', 'Fullscreen')}
      </button>
    </div>
    <div className="task-editor" ref={region} data-drag={dragging}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Element)) setDragging(false); }}
      onDropCapture={event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault(); event.stopPropagation(); setDragging(false); addFiles(Array.from(event.dataTransfer.files));
      }}
      onPasteCapture={event => {
        if (event.clipboardData.files.length) {
          event.preventDefault(); event.stopPropagation(); addFiles(Array.from(event.clipboardData.files)); return;
        }
        if (!(event.target as Element).closest('.task-prose') || editor.isActive('table') || editor.isActive('codeBlock')) return;
        const table = spreadsheetTable(event.clipboardData.getData('text/plain'));
        if (table) {
          event.preventDefault(); event.stopPropagation();
          editor.chain().focus().insertContent(table).run();
        }
      }}>
      <div className="task-tools-sticky">
      <div className="task-tools" role="group" aria-label={t('Format dan sisipkan', 'Format and insert')} onMouseDown={event => event.preventDefault()}>
        <div className="task-tool-group">
          <button type="button" title="Undo" aria-label="Undo" disabled={!selection?.undo} onClick={() => editor.chain().focus().undo().run()}><Undo2 /></button>
          <button type="button" title="Redo" aria-label="Redo" disabled={!selection?.redo} onClick={() => editor.chain().focus().redo().run()}><Redo2 /></button>
        </div>
        <div className="task-tool-group">
          <button type="button" title={heading.label} aria-label={heading.label} aria-pressed={active('heading')} onClick={heading.run}><Heading2 /></button>
          {format.map(([key, Icon, name, run]) => <button key={key} type="button" title={name} aria-label={name} aria-pressed={active(key)} onClick={run}><Icon /></button>)}
        </div>
        <div className="task-tool-group task-insert">
          <button type="button" title="Mention" onClick={event => openMenu('@', event.currentTarget)}><AtSign /> Mention</button>
          {insertActions.map(({ label: name, icon: Icon, run }) => <button key={name} ref={Icon === PenTool ? setBoardButton : undefined} type="button" onClick={run}><Icon /> {name}</button>)}
          <button type="button" aria-label={t('Menu lainnya', 'More commands')} onClick={event => openMenu('/', event.currentTarget)}><ChevronDown /></button>
        </div>
        <input hidden type="file" ref={setFileInput} multiple accept={fileTypes} onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
      </div>
      {active('table') && <div className="task-tools task-table-tools" onMouseDown={event => event.preventDefault()}>
        <button type="button" onClick={() => editor.chain().focus().addRowAfter().run()}>+ {t('Baris','Row')}</button>
        <button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()}>+ {t('Kolom','Column')}</button>
        <button type="button" onClick={() => editor.chain().focus().deleteRow().run()}>− {t('Baris','Row')}</button>
        <button type="button" onClick={() => editor.chain().focus().deleteColumn().run()}>− {t('Kolom','Column')}</button>
        <button type="button" onClick={() => editor.chain().focus().toggleHeaderRow().run()}>Header</button>
        <button type="button" onClick={() => editor.chain().focus().mergeOrSplit().run()}>{t('Gabung / pisah','Merge / split')}</button>
        <button type="button" onClick={() => editor.chain().focus().deleteTable().run()}><Trash2 /> {t('Hapus tabel','Delete table')}</button>
      </div>}
      </div>
      <div className="task-text" data-placeholder={selection?.empty ? t('Tambahkan rincian pekerjaan…', 'Add task details…') : undefined}
        onKeyDownCapture={shortcut} onClick={event => {
          const target = (event.target as Element).closest<HTMLElement>('.task-mention');
          if (target) { event.preventDefault(); follow(target); }
        }}>
        <BoardContext.Provider value={{ boards, remove, edit: (value, origin) => setBoard({ value, origin }) }}>
          <EditorContent editor={editor} />
        </BoardContext.Provider>
      </div>
      {menu && <div className="task-command" data-mentions={!!results || undefined} style={{ maxHeight: menu.space, top: menu.top, left: menu.left, transform: menu.above ? 'translateY(-100%)' : undefined }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}>
        <input autoFocus type="search" aria-label={menu.kind === '@' ? 'Mention' : 'Menu'} value={query}
          placeholder={scope ? ({
            task: t('Ketik nama task…','Type a task name…'), person: t('Ketik nama orang…','Type a name…'),
            document: t('Cari dokumen…','Find a document…'), meeting: t('Cari meeting…','Find a meeting…'), whiteboard: t('Cari whiteboard…','Find a whiteboard…'),
          })[scope] : results ? t('Cari di proyek…','Search this project…') : t('Cari perintah…','Find a command…')}
          onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (results && !query && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
              event.preventDefault(); selectTab(adjacentKind(results.kind, event.key)); return;
            }
            if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey && count)) {
              event.preventDefault();
              if (results?.items[index]) insertMention(results.items[index].mention);
              else if (choices[index]) choose(choices[index]);
              else if (menu.typed) { setMenu(null); editor.chain().focus().insertContent({type: 'text', text: menu.kind + query}).run(); }
            }
            if (event.key === 'Escape' || (event.key === 'Backspace' && !query)) {
              event.preventDefault(); setMenu(null);
              if (menu.typed && event.key === 'Escape') editor.chain().focus().insertContent({type: 'text', text: menu.kind + query}).run();
              else editor.commands.focus();
            }
            if (['ArrowDown','ArrowUp'].includes(event.key) && count) {
              event.preventDefault(); const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
              setIndex(next); if (!results) event.currentTarget.parentElement?.querySelectorAll('button')[next]?.scrollIntoView({ block: 'nearest' });
            }
          }} />
        {results ? <TaskMentionPicker {...results} en={en} current={index} searching={!!query.trim()}
          onTab={selectTab} onChoose={insertMention} /> : <div>{choices.map((item, i) => <button key={i} type="button" data-active={index === i} onMouseDown={e => e.preventDefault()} onClick={() => choose(item)}>
          <item.icon /><span>{item.label}</span><small>{item.type}</small></button>)}
          {!choices.length && <p>{t('Tidak ada hasil.', 'No matches.')}</p>}
        </div>}
      </div>}
    </div>
    {drive && <TaskDriveLink editor={editor} request={drive} en={en} onClose={() => setDrive(null)} />}
    {linkedBoard && <MentionedBoard link={linkedBoard} en={en} onClose={() => setLinkedBoard(null)} />}
    {error && <p role="alert" className="ea-pm-form-error">{error}</p>}
    {!!files.length && <div className="task-assets">
      {files.map(item => <div key={item.id}>
        <button type="button" title={t('Unduh ', 'Download ') + item.name}
          onClick={() => void downloadAttachment(item).catch(() => setError(t('Lampiran gagal diunduh.', 'Could not download the attachment.')))}>
          <File /><span>{item.name}<small>{fileSize(item.size)} · {t('Unduh','Download')}</small></span></button>
        {remove(item.id, item.name, () => onChange({ attachments: files.filter(f => f.id !== item.id) }))}
      </div>)}
    </div>}
    {dialogReady && board && <TaskWhiteboard board={board.value} origin={board.origin} onCancel={() => setBoard(null)} onApply={applyBoard} />}
  </section>;
}
