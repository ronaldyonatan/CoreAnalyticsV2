import { useState } from 'react';
import { documentLink, projectRecordDate } from './projectRecords';
import type { ProjectRecord } from './projectRecords';
import { taskActivity } from './projectTimeline';
import type { ProjectTask, TaskActor } from './projectTimeline';

type Tab = 'comments' | 'links' | 'activity';
const formatTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

export function TaskSidePanel({ task, tasks, records, actor, saved, dirty, onEditTask, onUpdate }: {
  task: ProjectTask; tasks: ProjectTask[]; records: ProjectRecord[]; actor: TaskActor; saved: boolean; dirty: boolean;
  onEditTask: (task: ProjectTask) => void; onUpdate: (update: (task: ProjectTask) => ProjectTask) => void;
}) {
  const [tab, setTab] = useState<Tab>('comments');
  const [comment, setComment] = useState('');
  const [taskId, setTaskId] = useState('');
  const [recordId, setRecordId] = useState('');
  const links = task.relatedTaskIds ?? [];
  const references = task.relatedRecordIds ?? [];
  const availableTasks = tasks.filter(item => item.id !== task.id && !links.includes(item.id));
  const availableRecords = records.filter(item => (item.kind === 'document' || item.kind === 'meeting') && !references.includes(item.id));
  const tabs: { id: Tab; label: string; icon: string; count: number }[] = [
    { id: 'comments', label: 'Komentar', icon: '◌', count: task.comments?.length ?? 0 },
    { id: 'links', label: 'Terkait', icon: '↗', count: links.length + references.length },
    { id: 'activity', label: 'Aktivitas', icon: '◷', count: task.activityLog?.length ?? 0 },
  ];
  const update = (description: string, change: (previous: ProjectTask) => ProjectTask) => onUpdate(previous => taskActivity(change(previous), actor, description));
  return <aside className="ea-task-side" aria-label="Kolaborasi task">
    <nav className="ea-task-side-tabs" aria-label="Panel kolaborasi">{tabs.map(item => <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}><span aria-hidden="true">{item.icon}</span> {item.label} {item.count > 0 && <small>{item.count}</small>}</button>)}</nav>
    {!saved ? <p className="ea-task-side-empty">Simpan task terlebih dahulu untuk menambahkan komentar dan tautan.</p> : <div className="ea-task-side-content">
      {tab === 'comments' && <><h3>Komentar</h3><p className="ea-task-side-hint">Diskusi untuk {task.parentId ? 'subtask' : 'task'} ini.</p>
        <div className="ea-task-side-list">{task.comments?.length ? task.comments.map(item => <article className="ea-task-comment" key={item.id}><strong>{item.author}</strong><time>{formatTime(item.at)}</time><p>{item.text}</p></article>) : <p className="ea-task-side-empty">Belum ada komentar.</p>}</div>
        <label className="ea-task-comment-box"><span className="ea-task-sr-only">Tulis komentar</span><textarea rows={3} maxLength={2000} value={comment} onChange={event => setComment(event.target.value)} placeholder="Tulis komentar…" /></label>
        <button type="button" className="ea-primary" disabled={!comment.trim()} onClick={() => { const text = comment.trim(); if (!text) return; update('Menambahkan komentar', previous => ({ ...previous, comments: [...(previous.comments ?? []), { id: crypto.randomUUID(), author: actor.name, authorId: actor.id, at: new Date().toISOString(), text }] })); setComment(''); }}>Kirim komentar</button>
      </>}
      {tab === 'links' && <><h3>Item terkait</h3><p className="ea-task-side-hint">Hubungkan task, dokumen, atau meeting dari proyek ini.</p>
        <h4>Task terkait</h4>{links.map(id => { const linked = tasks.find(item => item.id === id); return <div className="ea-task-linked" key={id}><button type="button" className="ea-pm-inline" disabled={!linked || dirty} onClick={() => linked && onEditTask(linked)}>{linked?.name || 'Task tidak tersedia'}</button><button type="button" aria-label={`Lepas ${linked?.name || 'task'}`} onClick={() => update(`Melepas hubungan task: ${linked?.name || id}`, previous => ({ ...previous, relatedTaskIds: (previous.relatedTaskIds ?? []).filter(value => value !== id) }))}>×</button></div>; })}
        {dirty && <small>Simpan perubahan sebelum membuka task lain.</small>}
        <div className="ea-task-link-add"><select aria-label="Pilih task terkait" value={taskId} onChange={event => setTaskId(event.target.value)}><option value="">Pilih task</option>{availableTasks.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button type="button" disabled={!availableTasks.some(item => item.id === taskId)} onClick={() => { const linked = availableTasks.find(item => item.id === taskId); if (!linked) return; update(`Menghubungkan task: ${linked.name}`, previous => ({ ...previous, relatedTaskIds: [...(previous.relatedTaskIds ?? []), linked.id] })); setTaskId(''); }}>Tambah</button></div>
        <h4>Dokumen &amp; meeting</h4>{references.map(id => { const item = records.find(record => record.id === id); const url = documentLink(item?.url); return <div className="ea-task-linked" key={id}><span>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{item?.title} ↗</a> : item?.title || 'Referensi tidak tersedia'}{item && <small>{item.kind === 'meeting' ? 'Meeting' : 'Dokumen'} · {item.date ? projectRecordDate(item.date) : 'Tanpa tanggal'}</small>}</span><button type="button" aria-label={`Lepas ${item?.title || 'referensi'}`} onClick={() => update(`Melepas referensi: ${item?.title || id}`, previous => ({ ...previous, relatedRecordIds: (previous.relatedRecordIds ?? []).filter(value => value !== id) }))}>×</button></div>; })}
        <div className="ea-task-link-add"><select aria-label="Pilih dokumen atau meeting" value={recordId} onChange={event => setRecordId(event.target.value)}><option value="">Pilih dokumen / meeting</option>{availableRecords.map(item => <option key={item.id} value={item.id}>{item.kind === 'meeting' ? 'Meeting' : 'Dokumen'} · {item.title}</option>)}</select><button type="button" disabled={!availableRecords.some(item => item.id === recordId)} onClick={() => { const item = availableRecords.find(record => record.id === recordId); if (!item) return; update(`Menghubungkan referensi: ${item.title}`, previous => ({ ...previous, relatedRecordIds: [...(previous.relatedRecordIds ?? []), item.id] })); setRecordId(''); }}>Tambah</button></div>
      </>}
      {tab === 'activity' && <><h3>Aktivitas</h3><p className="ea-task-side-hint">Perubahan yang dicatat setelah fitur ini tersedia.</p>{task.activityLog?.length ? <ol className="ea-task-activity-list">{[...task.activityLog].reverse().map(item => <li key={item.id}><strong>{item.actor}</strong><span>{item.text}</span><time>{formatTime(item.at)}</time></li>)}</ol> : <p className="ea-task-side-empty">Belum ada aktivitas tercatat.</p>}<small>Riwayat ini catatan aplikasi, bukan audit keamanan.</small></>}
    </div>}
  </aside>;
}
