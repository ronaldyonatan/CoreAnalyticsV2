import { AtSign, CalendarDays, CheckSquare, FileText, Link2, PenTool, UserRound } from 'lucide-react';
import { Node } from '@tiptap/core';
import { driveLinkType } from './taskDetails';

export const driveCommand = { id: 'gdrive', label: 'Google Drive', icon: Link2, keywords: 'gdrive link tautan' } as const;

export const GoogleDriveLink = Node.create({
  name: 'driveLink', inline: true, group: 'inline', atom: true,
  addAttributes: () => ({ url: { default: '' }, label: { default: '' } }),
  renderText: ({ node }) => String(node.attrs.label),
  renderHTML: ({ node }) => driveLinkType(node.attrs.url)
    ? ['a', { class: 'task-drive-link', href: node.attrs.url, title: node.attrs.url, target: '_blank',
      rel: 'noopener noreferrer', contenteditable: 'false' }, String(node.attrs.label)]
    : ['span', String(node.attrs.label)],
});

export const ProjectMention = Node.create({
  name: 'projectMention', inline: true, group: 'inline', atom: true,
  addAttributes: () => ({ id: { default: '' }, kind: { default: '' }, label: { default: '' } }),
  renderText: ({ node }) => '@' + node.attrs.label,
  renderHTML: ({ node }) => node.attrs.kind === 'person'
    ? ['span', { class: 'task-mention', contenteditable: 'false' }, '@' + String(node.attrs.label)]
    : ['button', {
      type: 'button', class: 'task-mention', 'data-id': node.attrs.id, 'data-kind': node.attrs.kind, contenteditable: 'false',
    }, '@' + String(node.attrs.label)],
});

export function mentionCommands(en: boolean) {
  return [
    { id: 'mention', label: 'Mention', icon: AtSign, keywords: 'mention tautkan' },
    { id: 'task', label: en ? 'Mention a task' : 'Mention task', icon: CheckSquare, keywords: 'task subtask' },
    { id: 'person', label: en ? 'Mention someone' : 'Mention orang', icon: UserRound, keywords: 'orang pic person user people' },
    { id: 'document', label: en ? 'Mention a document' : 'Mention dokumen', icon: FileText, keywords: 'doc dokumen document' },
    { id: 'meeting', label: en ? 'Mention a meeting' : 'Mention meeting', icon: CalendarDays, keywords: 'meeting rapat' },
    { id: 'whiteboard', label: 'Mention whiteboard', icon: PenTool, keywords: 'whiteboard papan' },
  ] as const;
}
