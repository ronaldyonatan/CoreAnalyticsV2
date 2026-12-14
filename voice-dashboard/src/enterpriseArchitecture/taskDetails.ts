import type { JSONContent } from '@tiptap/core';
import type { State } from './model';
import type { ProjectTask } from './projectTimeline';

export type Port = 'top' | 'right' | 'bottom' | 'left';
export type Connection = { shapeId: string; side: Port | 'auto' };
export type Sketch = {
  kind: 'pen' | 'rect' | 'ellipse' | 'diamond' | 'arrow' | 'note' | 'text';
  color: string; points: number[]; text: string;
  id?: string; groupId?: string; mind?: true;
  start?: Connection; end?: Connection; route?: 'straight' | 'elbow';
  labelOffset?: { x: number; y: number };
};
export type Whiteboard = { id: string; title: string; shapes: Sketch[] };
export type TaskAttachment = { id: string; name: string; size: number };
export type TaskDetails = { details?: JSONContent; whiteboards?: Whiteboard[]; attachments?: TaskAttachment[] };
export type Mention = { id: string; kind: 'task' | 'meeting' | 'document' | 'person' | 'whiteboard'; label: string };
export type DriveLink = { url: string; label: string };
export type CommentPart = string | Mention | { kind: 'file'; file: TaskAttachment } | ({ kind: 'gdrive' } & DriveLink);

// Accept shared resources only. Keep query parameters (including resource keys) and sheet fragments intact.
export function driveLinkType(value: string): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value)
      || !/^https:\/\/(?:drive|docs)\.google\.com\//i.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.hostname === 'drive.google.com') {
    if (/^\/(?:file\/(?:u\/\d+\/)?d|(?:drive\/)?(?:u\/\d+\/)?folders)\/[\w-]+(?:\/|$)/.test(url.pathname)
        || (url.pathname === '/open' && /^[\w-]+$/.test(url.searchParams.get('id') ?? ''))) return 'Google Drive';
  }
  if (url.hostname !== 'docs.google.com') return null;
  const apps: Record<string, string> = { document: 'Docs', spreadsheets: 'Sheets', presentation: 'Slides', forms: 'Forms', drawings: 'Drawings' };
  const match = /^\/(document|spreadsheets|presentation|forms|drawings)\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+(?:\/|$)/.exec(url.pathname);
  return match ? 'Google ' + apps[match[1]] : null;
}

export function commentText(parts: CommentPart[]) {
  return parts.map(part => typeof part === 'string' ? part
    : part.kind === 'file' ? part.file.name : part.kind === 'gdrive' ? part.label : '@' + part.label).join('').trim();
}

export function commentFiles(parts: CommentPart[]) {
  return parts.flatMap(part => typeof part !== 'string' && part.kind === 'file' ? [part.file] : []);
}

export function plainTaskDocument(text: string): JSONContent {
  return { type: 'doc', content: text.split(/\r?\n/).map(line => ({
    type: 'paragraph', ...(line && { content: [{ type: 'text', text: line }] }),
  })) };
}

export function boardBlock(id: string): JSONContent {
  return { type: 'taskWhiteboard', attrs: { id } };
}

function boardIds(document: JSONContent) {
  const ids = new Set<string>();
  function visit(node: JSONContent) {
    if (node.type === 'taskWhiteboard') ids.add(node.attrs!.id);
    node.content?.forEach(visit);
  }
  visit(document);
  return ids;
}

// Earlier tasks kept boards next to the document with no insertion position.
export function taskDocument(task: TaskDetails & { description?: string }): JSONContent {
  const doc = task.details ?? plainTaskDocument(task.description || '');
  if (!task.whiteboards?.length) return doc;
  const placed = boardIds(doc);
  const missing = task.whiteboards.filter(board => !placed.has(board.id));
  if (!missing.length) return doc;
  const content = doc.content ?? [];
  const blank = content.length === 1 && content[0].type === 'paragraph' && !content[0].content?.length;
  return { ...doc, content: [...(blank ? [] : content), ...missing.map(board => boardBlock(board.id)), { type: 'paragraph' }] };
}

export function boardsInDocument(document: JSONContent, boards: Whiteboard[]) {
  const ids = boardIds(document);
  return boards.filter(board => ids.has(board.id));
}

// Convert a rectangular spreadsheet selection to editable cells, never to HTML.
export function spreadsheetTable(text: string): JSONContent | null {
  if (!text.includes('\t') || text.length > 100000) return null;
  const rows = text.replace(/\r?\n$/, '').split(/\r?\n/).map(row => row.split('\t'));
  const columns = rows[0].length;
  if (rows.length < 2 || rows.length > 200 || columns < 2 || columns > 40
      || rows.some(row => row.length !== columns)) return null;
  return { type: 'table', content: rows.map((row, i) => ({
    type: 'tableRow', content: row.map(cell => ({
      type: i ? 'tableCell' : 'tableHeader',
      content: [{ type: 'paragraph', ...(cell && { content: [{ type: 'text', text: cell }] }) }],
    })),
  })) };
}

export function taskMentions(document?: JSONContent, comments?: { parts?: CommentPart[] }[]) {
  const tasks = new Set<string>(), records = new Set<string>();
  function visit(node: JSONContent) {
    if (node.type === 'projectMention' && node.attrs?.id) {
      if (node.attrs.kind === 'task') tasks.add(node.attrs.id);
      if (node.attrs.kind === 'document' || node.attrs.kind === 'meeting') records.add(node.attrs.id);
    }
    node.content?.forEach(visit);
  }
  if (document) visit(document);
  for (const comment of comments ?? []) {
    for (const part of comment.parts ?? []) {
      if (typeof part === 'string' || part.kind === 'file' || part.kind === 'gdrive' || part.kind === 'person' || part.kind === 'whiteboard') continue;
      (part.kind === 'task' ? tasks : records).add(part.id);
    }
  }
  return { tasks, records };
}

export const fileTypes = '.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx,.txt,.csv';
const MiB = 1024 * 1024;
export const fileSize = (bytes: number) => bytes >= MiB ? (bytes / MiB).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB';

// A cancelled draft leaves no upload on the server. Keep binary data outside JSON,
// including failed saves, so retries send exactly the files for the pending revision.
const pending = new WeakMap<TaskAttachment, File>();
export function attachFiles(previous: TaskAttachment[], files: File[]) {
  if (previous.length + files.length > 20) throw new Error('count');
  let total = previous.reduce((sum, file) => sum + (pending.has(file) ? file.size : 0), 0);
  const additions = files.map(file => {
    const name = file.name.trim();
    if (!name || name.length > 180 || /[\\/\u007f\u202a-\u202e\u2066-\u2069]/.test(name)
        || [...name].some(c => c.charCodeAt(0) < 32)
        || !fileTypes.split(',').some(ext => name.toLowerCase().endsWith(ext))) throw new Error('name');
    total += file.size;
    if (!file.size || file.size > 10 * MiB || total > 30 * MiB) throw new Error('size');
    const item = { id: crypto.randomUUID(), name, size: file.size };
    pending.set(item, file);
    return item;
  });
  return [...previous, ...additions];
}

function pendingTaskFiles(tasks: ProjectTask[]) {
  const additions: TaskAttachment[] = [];
  for (const task of tasks) {
    for (const file of task.attachments ?? []) if (pending.has(file)) additions.push(file);
    for (const comment of task.comments ?? []) {
      if (!comment.parts) continue;
      for (const file of commentFiles(comment.parts)) if (pending.has(file)) additions.push(file);
    }
  }
  return additions;
}

export function canQueueComment(tasks: ProjectTask[], parts: CommentPart[]) {
  const files = commentFiles(parts);
  if (!files.length) return true;
  const batch = [...pendingTaskFiles(tasks), ...files];
  return batch.length <= 100 && batch.reduce((sum, item) => sum + item.size, 0) <= 30 * MiB;
}

export function workspaceUpload(state: State, revision: number): {
  body: FormData | string; headers: Record<string, string>; confirm: () => void;
} {
  const json = JSON.stringify({ state, revision });
  const additions = Object.values(state.projectTasks ?? {}).flatMap(pendingTaskFiles);
  if (!additions.length) return { body: json, headers: { 'Content-Type': 'application/json' }, confirm: () => {} };
  const form = new FormData();
  form.append('workspace', new Blob([json], { type: 'application/json' }), 'workspace.json');
  for (const item of additions) form.append(item.id, pending.get(item)!, item.name);
  return { body: form, headers: {}, confirm: () => additions.forEach(item => pending.delete(item)) };
}

export async function downloadAttachment(item: TaskAttachment) {
  let blob: Blob | undefined = pending.get(item);
  if (!blob) {
    const response = await fetch('/voice-api/api/enterprise-architecture/task-files/' + encodeURIComponent(item.id),
      { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('Download failed');
    blob = await response.blob();
    if (blob.size !== item.size) throw new Error('Invalid file');
  }
  const link = document.createElement('a');
  link.download = item.name;
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
