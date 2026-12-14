import type { JSONContent } from '@tiptap/core';
import type { Mention, CommentPart, Whiteboard } from './taskDetails';
import type { ProjectRecord, ProjectTeamMember } from './projectRecords';
import type { Activity } from './model';
import type { ProjectTask, TaskActor } from './projectTimeline';

// The message body is plain text and typed references, never pasted HTML.
export function commentParts(doc: JSONContent) {
  const parts: CommentPart[] = [];
  function append(value: string) {
    const last = parts.at(-1);
    if (typeof last === 'string') parts[parts.length - 1] = last + value;
    else if (value) parts.push(value);
  }
  function visit(node: JSONContent) {
    if (node.type === 'text') append(node.text ?? '');
    else if (node.type === 'hardBreak') append('\n');
    else if (node.type === 'projectMention' && node.attrs) {
      const { kind, id, label } = node.attrs;
      parts.push({ kind, id, label });
    } else if (node.type === 'driveLink' && node.attrs) {
      parts.push({ kind: 'gdrive', label: node.attrs.label, url: node.attrs.url });
    } else if (node.type === 'commentFile' && node.attrs?.file) parts.push({ kind: 'file', file: node.attrs.file });
    else node.content?.forEach((child, i) => {
      if (node.type === 'doc' && i) append('\n');
      visit(child);
    });
  }
  visit(doc);
  if (typeof parts[0] === 'string') parts[0] = parts[0].trimStart();
  const last = parts.at(-1);
  if (typeof last === 'string') parts[parts.length - 1] = last.trimEnd();
  return parts.filter(part => part !== '');
}

// Match only the current word at the caret, leaving email addresses and URLs alone.
export function commentTrigger(prefix: string, cursor: number) {
  const match = /(?:^|\s)(@[^@/\n\uFFFC]{0,100}|\/[^\s@/\uFFFC]{0,40})$/u.exec(prefix);
  if (!match) return null;
  const token = match[1];
  return { symbol: token[0], query: token.slice(1).trim().toLowerCase(), from: cursor - token.length, to: cursor };
}

export function projectPeople(project: Activity, tasks: ProjectTask[], records: ProjectRecord[], actor: TaskActor, team: ProjectTeamMember[] = []) {
  const people = new Map<string, Mention>();
  const knownNames = new Set<string>();
  function add(name: string, userId?: string) {
    const label = name?.trim().slice(0, 240);
    if (!label) return;
    const key = 'name:' + label.toLowerCase().slice(0, 250);
    if (userId) {
      knownNames.add(key);
      people.delete(key);
    } else if (knownNames.has(key)) return;
    const id = userId || key;
    people.set(id, { kind: 'person', id, label });
  }
  for (const member of team) add(member.name, member.userId);
  add(project.pic, project.ownerUserId);
  for (const role of project.roles ?? []) add(role.pic);
  for (const task of tasks) {
    add(task.pic, task.picUserId);
    for (const comment of task.comments ?? []) add(comment.author, comment.authorId);
  }
  for (const record of records) {
    if (record.kind !== 'meeting') continue;
    add(record.owner, record.ownerUserId);
    for (const guest of record.invitees ?? []) add(guest.name, guest.id);
  }
  add(actor.name, actor.id);
  return [...people.values()];
}

export type MentionKind = Mention['kind'];
export type MentionOption = {
  mention: Mention;
  status?: ProjectTask['status'];
  pic?: string; picId?: string; hint?: string; recent?: string;
  board?: Whiteboard; ownerTaskId?: string;
};

export function boardReferences(boards: Whiteboard[], taskName: string, ownerTaskId: string): MentionOption[] {
  return boards.map(board => ({ mention: { kind: 'whiteboard', id: board.id, label: board.title }, board, ownerTaskId, hint: taskName }));
}

export function projectReferences(current: string, tasks: ProjectTask[], records: ProjectRecord[], people: Mention[]): MentionOption[] {
  const options: MentionOption[] = [];
  for (const task of tasks) {
    if (task.id === current) continue;
    options.push({
      mention: { kind: 'task', id: task.id, label: task.name.slice(0, 500) },
      status: task.status, pic: task.pic, picId: task.picUserId, hint: task.parentId ? 'Subtask' : undefined,
      recent: task.activityLog?.at(-1)?.at ?? task.comments?.at(-1)?.at,
    });
  }
  options.sort((a, b) => (b.recent ?? '').localeCompare(a.recent ?? ''));
  for (const record of records) {
    if (record.kind !== 'meeting' && record.kind !== 'document') continue;
    options.push({
      mention: { kind: record.kind, id: record.id, label: record.title.slice(0, 500) },
      pic: record.owner, picId: record.ownerUserId, hint: record.date || record.category,
    });
  }
  for (const mention of people) options.push({ mention });
  for (const task of tasks) options.push(...boardReferences(task.whiteboards ?? [], task.name, task.id));
  return options;
}

export const mentionKinds: MentionKind[] = ['person', 'task', 'document', 'meeting', 'whiteboard'];

export function mentionResults(options: MentionOption[], search: string, scope: MentionKind | undefined, preferred: MentionKind) {
  const query = search.trim().toLowerCase();
  const hits = query ? options.filter(({ mention }) => mention.label.toLowerCase().includes(query)) : options;
  // Free @ searches find a category automatically. An explicit tab stays selected.
  const kind = scope ?? (hits.some(item => item.mention.kind === preferred) ? preferred : hits[0]?.mention.kind ?? preferred);
  return { kind, items: hits.filter(item => item.mention.kind === kind) };
}

export function adjacentKind(current: MentionKind, key: string) {
  const step = key === 'ArrowLeft' ? -1 : 1;
  return mentionKinds[(mentionKinds.indexOf(current) + step + mentionKinds.length) % mentionKinds.length];
}
