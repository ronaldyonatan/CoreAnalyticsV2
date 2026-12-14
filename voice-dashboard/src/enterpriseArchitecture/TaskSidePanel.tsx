import type { MentionOption } from './taskComments';
import { taskMentions } from './taskDetails';
import { lazy, Suspense, useEffect, useState } from 'react';
import { projectRecordDate } from './projectRecords';
import type { ProjectRecord } from './projectRecords';
import { taskActivity } from './projectTimeline';
import type { ProjectTask, TaskActor } from './projectTimeline';
import { readNavigation, writeNavigation } from '../navigationSession';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';

const TaskCommentThread = lazy(() => import('./TaskCommentThread'));

type Tab = 'comments' | 'links' | 'activity';
const formatTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

export function TaskSidePanel({ mentionOptions, task, tasks, records, actor, saved, dirty, onEditTask, onOpenRecord, onUpdate }: {
  mentionOptions: MentionOption[]; task: ProjectTask; tasks: ProjectTask[]; records: ProjectRecord[]; actor: TaskActor; saved: boolean; dirty: boolean;
  onEditTask: (task: ProjectTask) => void; onOpenRecord: (record: ProjectRecord, origin: DOMRect) => void; onUpdate: (update: (task: ProjectTask) => ProjectTask) => void;
}) {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = readNavigation<{tab?:Tab}>(`ea-task-panel:${task.id}`,actor.id);
    return saved?.tab === 'links' || saved?.tab === 'activity' ? saved.tab : 'comments';
  });
  useEffect(() => { writeNavigation(`ea-task-panel:${task.id}`,actor.id,{tab}); },[actor.id,task.id,tab]);
  const en = useSpotlightLanguage().language === 'en';
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const mentions = taskMentions(task.details, task.comments);
  const links = [...new Set([...(task.relatedTaskIds ?? []), ...mentions.tasks])];
  const references = [...new Set([...(task.relatedRecordIds ?? []), ...mentions.records])];
  const availableTasks = tasks.filter(item => item.id !== task.id && !links.includes(item.id));
  const availableRecords = records.filter(item => (item.kind === 'document' || item.kind === 'meeting') && !references.includes(item.id));
  const query = search.trim().toLocaleLowerCase('id');
  const choices = [
    ...availableTasks.map(item => ({ id: item.id, name: item.name, type: item.parentId ? 'Subtask' : 'Task', record: false })),
    ...availableRecords.map(item => ({ id: item.id, name: item.title, type: item.kind === 'meeting' ? 'Meeting' : 'Dokumen', record: true })),
  ].filter(item => `${item.name} ${item.type}`.toLocaleLowerCase('id').includes(query));
  const tabs: { id: Tab; label: string; icon: string; count: number }[] = [
    { id: 'comments', label: en ? 'Comments' : 'Komentar', icon: '◌', count: task.comments?.length ?? 0 },
    { id: 'links', label: en ? 'Related' : 'Terkait', icon: '↗', count: links.length + references.length },
    { id: 'activity', label: en ? 'Activity' : 'Aktivitas', icon: '◷', count: task.activityLog?.length ?? 0 },
  ];
  const update = (description: string, change: (previous: ProjectTask) => ProjectTask) => onUpdate(previous => taskActivity(change(previous), actor, description));
  return <aside className="ea-task-side" aria-label="Kolaborasi task">
    <nav className="ea-task-side-tabs" aria-label="Panel kolaborasi">{tabs.map(item => <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}><span aria-hidden="true">{item.icon}</span> {item.label} {item.count > 0 && <small>{item.count}</small>}</button>)}</nav>
    {!saved ? <p className="ea-task-side-empty">{en ? 'Save the task first to add comments and links.' : 'Simpan task terlebih dahulu untuk menambahkan komentar dan tautan.'}</p> : <div className="ea-task-side-content" data-tab={tab}>
      <div className="ea-chat-panel" hidden={tab !== 'comments'}>
        <Suspense fallback={<p role="status">{en ? 'Loading comments…' : 'Memuat komentar…'}</p>}>
          <TaskCommentThread options={mentionOptions} task={task} tasks={tasks} records={records} actor={actor}
            dirty={dirty} active={tab === 'comments'} onEditTask={onEditTask} onOpenRecord={onOpenRecord}
            onSend={comment => update('Menambahkan komentar', previous => ({
              ...previous, comments: [...(previous.comments ?? []), comment],
            }))} />
        </Suspense>
      </div>
      {tab === 'links' && <><div className="ea-related-heading"><h3>Item terkait</h3><button type="button" className="ea-related-add" aria-expanded={adding} onClick={() => { setAdding(!adding); setSearch(''); }} aria-label={adding ? 'Tutup pilihan item' : 'Tambah item terkait'}>{adding ? '×' : '+'}</button></div>
        {adding && <div className="ea-related-picker"><input autoFocus type="search" aria-label="Cari item terkait" placeholder="Cari task, meeting, atau dokumen…" value={search} onChange={event => setSearch(event.target.value)} /><div className="ea-related-options">{choices.length ? choices.map(item => <button type="button" key={`${item.type}-${item.id}`} onClick={() => { update(`Menghubungkan ${item.type.toLocaleLowerCase('id')}: ${item.name}`, previous => item.record ? { ...previous, relatedRecordIds: [...(previous.relatedRecordIds ?? []), item.id] } : { ...previous, relatedTaskIds: [...(previous.relatedTaskIds ?? []), item.id] }); setAdding(false); setSearch(''); }}><span className="ea-related-icon" aria-hidden="true">{item.record ? item.type === 'Meeting' ? '◷' : '▤' : '☑'}</span><span>{item.name}<small>{item.type}</small></span><span aria-hidden="true">＋</span></button>) : <p>Tidak ada item yang cocok.</p>}</div></div>}
        {!links.length && !references.length && !adding && <div className="ea-related-empty"><span aria-hidden="true">↗</span><strong>Belum ada item terkait</strong><button type="button" onClick={() => setAdding(true)}>＋ Hubungkan item</button></div>}
        {!!links.length && <div className="ea-related-group"><h4>Task <small>{links.length}</small></h4>{links.map(id => { const linked = tasks.find(item => item.id === id); return <div className="ea-related-row" key={id}><span className="ea-related-icon" aria-hidden="true">☑</span><button type="button" className="ea-related-open" disabled={!linked || dirty} onClick={() => linked && onEditTask(linked)}><span>{linked?.name || 'Task tidak tersedia'}</span>{linked && <small>{linked.parentId ? 'Subtask' : 'Task'}</small>}</button>{mentions.tasks.has(id) && !task.relatedTaskIds?.includes(id) ? <small title={en ? "Mentioned in details or comments" : "Mention di rincian atau komentar"}>@</small> : <button type="button" className="ea-related-remove" aria-label={`Lepas ${linked?.name || 'task'}`} onClick={() => update(`Melepas hubungan task: ${linked?.name || id}`, previous => ({ ...previous, relatedTaskIds: (previous.relatedTaskIds ?? []).filter(value => value !== id) }))}>×</button>}</div>; })}</div>}
        {!!references.length && <div className="ea-related-group"><h4>Meeting &amp; dokumen <small>{references.length}</small></h4>{references.map(id => { const item = records.find(record => record.id === id); return <div className="ea-related-row" key={id}><span className="ea-related-icon" aria-hidden="true">{item?.kind === 'meeting' ? '◷' : '▤'}</span><button type="button" className="ea-related-open" disabled={!item} onClick={event => item && onOpenRecord(item, event.currentTarget.getBoundingClientRect())}><span>{item?.title || 'Referensi tidak tersedia'}</span>{item && <small>{item.kind === 'meeting' ? 'Meeting' : 'Dokumen'}{item.date ? ` · ${projectRecordDate(item.date)}` : ''}</small>}</button>{mentions.records.has(id) && !task.relatedRecordIds?.includes(id) ? <small title={en ? "Mentioned in details or comments" : "Mention di rincian atau komentar"}>@</small> : <button type="button" className="ea-related-remove" aria-label={`Lepas ${item?.title || 'referensi'}`} onClick={() => update(`Melepas referensi: ${item?.title || id}`, previous => ({ ...previous, relatedRecordIds: (previous.relatedRecordIds ?? []).filter(value => value !== id) }))}>×</button>}</div>; })}</div>}
        {dirty && !!links.length && <small>Simpan perubahan sebelum membuka task lain.</small>}
      </>}
      {tab === 'activity' && <><h3>Aktivitas</h3><p className="ea-task-side-hint">Perubahan yang dicatat setelah fitur ini tersedia.</p>{task.activityLog?.length ? <ol className="ea-task-activity-list">{[...task.activityLog].reverse().map(item => <li key={item.id}><strong>{item.actor}</strong><span>{item.text}</span><time>{formatTime(item.at)}</time></li>)}</ol> : <p className="ea-task-side-empty">Belum ada aktivitas tercatat.</p>}<small>Riwayat ini catatan aplikasi, bukan audit keamanan.</small></>}
    </div>}
  </aside>;
}
