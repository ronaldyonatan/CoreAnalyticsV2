import type { TaskDetails } from './taskDetails';
import { useEaDialogMotion } from './useEaDialogMotion';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { departments } from './model';
import type { Activity } from './model';
import { progressForStatus, dependencyOptions, isProjectDate, projectDates, projectDivision, projectTaskConflict, taskDateLabel, taskStatuses, taskPriorities, yearEnd, yearStart } from './projectTimeline';
import type { ProjectTask } from './projectTimeline';
import { Avatar } from '../dataStudio/OwnershipPicker';
import { ProjectCustomFields } from './ProjectCustomFields';
import type { ProjectCustomField } from './projectRecords';
import type { ProjectRecord, ProjectTeamMember } from './projectRecords';
import { projectPeople, projectReferences } from './taskComments';
import type { MentionOption } from './taskComments';
import type { TaskActor } from './projectTimeline';
import { TaskSidePanel } from './TaskSidePanel';
import { ProjectRecordDialog } from './ProjectRecordList';
import { EaFolderHeader } from './EaFolderHeader';
import { readNavigation, writeNavigation } from '../navigationSession';

const TaskDetailsEditor = lazy(() => import('./TaskDetailsEditor'));

type Props = {
  project: Activity;
  task?: ProjectTask;
  returnToParent: boolean;
  tasks: ProjectTask[];
  people: string[];
  divisions: string[];
  fields: ProjectCustomField[];
  actor: TaskActor;
  team?: ProjectTeamMember[];
  records: ProjectRecord[];
  onUpdateTask: (id: string, update: (task: ProjectTask) => ProjectTask) => void;
  onUpdateRecord: (record: ProjectRecord) => void;
  onFieldsChange: (fields: ProjectCustomField[]) => void;
  onClose: () => void;
  onEditTask: (task: ProjectTask) => void;
  onAddSubtask: (parent: ProjectTask, name: string) => void;
  onSave: (task: ProjectTask) => void;
  onDelete: (id: string) => void;
  onProjection: () => void;
  onViewProject?: () => void;
};

export function ProjectTaskDrawer({ project, task, returnToParent, tasks, people, divisions, fields, onFieldsChange, actor, team, records, onUpdateTask, onUpdateRecord, onClose, onEditTask, onAddSubtask, onSave, onDelete, onProjection, onViewProject }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [formDirty, setFormDirty] = useState(false);
  useEffect(() => {
    if (!formDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [formDirty]);
  const [openedRecord, setOpenedRecord] = useState<{ record: ProjectRecord; origin: DOMRect | null } | null>(() => {
    const saved = readNavigation<{taskId?:string;recordId?:string}>(`ea-related:${project.id}`,actor.id);
    const record = task?.id === saved?.taskId ? records.find(item => item.id === saved?.recordId && (item.kind === 'meeting' || item.kind === 'document')) : undefined;
    return record ? { record, origin:null } : null;
  });
  const [dialogReady, setDialogReady] = useState(false);
  useEffect(() => {
    // Open restored child dialogs after the task dialog has entered the top layer.
    const frame = requestAnimationFrame(() => setDialogReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => { writeNavigation(`ea-related:${project.id}`,actor.id,{taskId:task?.id,recordId:openedRecord?.record.id}); },[actor.id,project.id,task?.id,openedRecord]);
  useEffect(() => {
    dialog.current?.querySelector('.ea-task-workspace')?.scrollTo(0, 0);
  }, [task?.id]);
  const animateClose = useEaDialogMotion(dialog, true);

  const mentionOptions = useMemo(() => task?.id ? projectReferences(task.id, tasks, records,
    projectPeople(project, tasks, records, actor, team)) : [], [task, project, tasks, records, actor, team]);
  const editing = !!task && tasks.some(item => item.id === task.id);
  const children = task ? tasks.filter(item => item.parentId === task.id) : [];
  const parent = task ? tasks.find(item => item.id === task.parentId) : undefined;
  const close = () => animateClose(onClose);
  // Returning to the parent reuses this open dialog. Exit animations retain
  // their final transform and must only run when the dialog is unmounted.
  const save = (next: ProjectTask) => {
    if (returnToParent) onSave(next);
    else animateClose(() => onSave(next));
  };
  const kind = task?.parentId ? 'Subtask' : 'Task';

  return <dialog ref={dialog} className={`ea-pm-drawer ea-folder-dialog ${task ? 'ea-pm-drawer-task' : 'ea-pm-drawer-project'}`} aria-labelledby="ea-pm-drawer-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); }}>
    <EaFolderHeader titleId="ea-pm-drawer-title" title={task ? (editing ? `Detail ${kind.toLowerCase()}` : `Tambah ${kind.toLowerCase()}`) : project.name} context={task ? project.name : project.source === 'independent' ? 'Proyek di luar RKAT' : 'Annual RKAT'} closeLabel="Tutup detail proyek" onClose={close} />
    {task ? <div className="ea-task-workspace"><TaskForm key={task.id} task={task} project={project} tasks={tasks} parent={parent} children={children}
      mentionOptions={mentionOptions} userId={actor.id} dialogReady={dialogReady} records={records} onOpenRecord={(record, origin) => setOpenedRecord({ record, origin })}
      editing={editing} people={people} divisions={divisions} onSave={save} onClose={close}
      fields={fields} onFieldsChange={onFieldsChange} onDirty={setFormDirty} onAddSubtask={onAddSubtask} onEditTask={onEditTask} onDelete={id => animateClose(() => onDelete(id))} />
      <TaskSidePanel mentionOptions={mentionOptions} key={`panel-${task.id}`} task={task} tasks={tasks} records={records} actor={actor} saved={editing} dirty={formDirty} onEditTask={onEditTask} onOpenRecord={(record, origin) => setOpenedRecord({ record, origin })} onUpdate={update => onUpdateTask(task.id, update)} />
      {dialogReady && openedRecord && <ProjectRecordDialog kind={openedRecord.record.kind} record={openedRecord.record} origin={openedRecord.origin} owner={openedRecord.record.owner} projectName={project.name} onCancel={() => setOpenedRecord(null)} onSave={record => { onUpdateRecord(record); setOpenedRecord(null); }} />}</div> :
      <div className="ea-pm-drawer-body ea-project-preview-body">
        <dl className="ea-pm-project-info">
          <div><dt>PIC proyek</dt><dd>{project.pic || 'Belum ditetapkan'}</dd></div>
          <div><dt>Divisi</dt><dd>{projectDivision(project)}</dd></div>
          <div><dt>{project.source === 'independent' ? 'Jadwal proyek' : 'Jadwal RKAT'}</dt><dd>{taskDateLabel(projectDates(project))} {project.year}</dd></div>
          <div><dt>{project.source === 'independent' ? 'Anggaran proyek' : 'Anggaran RKAT'}</dt><dd>Rp {project.budget.reduce((total, line) => total + line.amount, 0).toLocaleString('id-ID')} juta</dd></div>
        </dl>
        {project.target && <section className="ea-project-preview-section"><h3>Hasil yang diharapkan</h3><p>{project.target}</p></section>}
        {!!project.roles.length && <section className="ea-project-preview-section"><h3>Divisi pendukung</h3><ul className="ea-pm-roles">{project.roles.map((role, index) =>
          <li key={index}><strong>{role.department}</strong>{role.pic && ` · ${role.pic}`}<p>{role.description}</p>{role.dueDate && <small>Target {role.dueDate}</small>}</li>
        )}</ul></section>}
        <section className="ea-pm-drawer-task-list">
          <div className="ea-pm-drawer-actions"><h3>Task <small>· {tasks.length}</small></h3></div>
          {tasks.length ? tasks.filter(item => !item.parentId).map(item =>
            <button type="button" key={item.id} onClick={() => onEditTask(item)}>{item.name}<span>{taskStatuses[item.status]}</span></button>
          ) : <p>Belum ada task untuk proyek ini.</p>}
        </section>
        <footer className="ea-project-preview-footer"><button type="button" onClick={() => animateClose(onProjection)}>Proyeksi P&amp;L ↗</button>{onViewProject && <button type="button" className="ea-primary" onClick={() => animateClose(onViewProject)}>Lihat proyek →</button>}</footer>
      </div>}
  </dialog>;
}

function TaskForm({ mentionOptions, userId, dialogReady, task, project, tasks, records, onOpenRecord, parent, children, editing, people, divisions, fields, onFieldsChange, onDirty, onSave, onClose, onAddSubtask, onEditTask, onDelete }: {
  mentionOptions: MentionOption[]; userId?: string; dialogReady: boolean;
  task: ProjectTask; project: Activity; tasks: ProjectTask[]; parent?: ProjectTask; children: ProjectTask[];
  records: ProjectRecord[]; onOpenRecord: (record: ProjectRecord, origin: DOMRect) => void;
  editing: boolean; people: string[]; divisions: string[];
  fields: ProjectCustomField[]; onFieldsChange: (fields: ProjectCustomField[]) => void;
  onDirty: (dirty: boolean) => void;
  onSave: (task: ProjectTask) => void; onClose: () => void; onAddSubtask: (parent: ProjectTask, name: string) => void;
  onEditTask: (task: ProjectTask) => void; onDelete: (id: string) => void;
}) {
  const [detailChanges, setDetailChanges] = useState<TaskDetails & { description?: string }>({});
  const [status, setStatus] = useState(task.status);
  const [priority, setPriority] = useState<keyof typeof taskPriorities>(task.priority && task.priority in taskPriorities ? task.priority : 'none');
  const [progress, setProgress] = useState(task.progress);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const [customValues, setCustomValues] = useState<Record<string, string | boolean>>(() => ({ ...task.customValues }));
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [subtaskName, setSubtaskName] = useState('');
  const [pic, setPic] = useState(task.pic);
  const [picUserId, setPicUserId] = useState(task.picUserId ?? '');
  const [picker, setPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<{user_id: string; username: string; display_name: string; is_active: boolean}[]>([]);
  const [directory, setDirectory] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    if (!picker) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setDirectory('loading');
        const params = new URLSearchParams({ page: '1', page_size: '100', status: 'active', search });
        const base = import.meta.env.VITE_VOICE_API_URL || '/voice-api';
        const response = await fetch(`${base}/api/management/users?${params}`, { credentials: 'same-origin', signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.items)) throw new Error('directory unavailable');
        setUsers(result.items.filter((user: {user_id: string; is_active: boolean}) => user.user_id && user.is_active)); setDirectory('ready');
      } catch { if (!controller.signal.aborted) setDirectory('unavailable'); }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [picker, search]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (field: string) => String(data.get(field) ?? '').trim();
    const name = read('name');
    const startDate = read('startDate');
    const endDate = read('endDate');
    if (!name || (startDate && !isProjectDate(startDate, project.year)) || (endDate && !isProjectDate(endDate, project.year)) || (startDate && endDate && startDate > endDate)) {
      setError(`Isi nama; jika tanggal diisi, pilih tanggal berurutan di tahun ${project.year}.`);
      return;
    }
    const next = {
      ...task, name, startDate, endDate, status, progress, priority,
      pic, picUserId: picUserId || undefined, division: read('division'), ...detailChanges, customValues,
      predecessorIds: data.getAll('predecessor').map(String),
    };
    const conflict = projectTaskConflict(tasks, next);
    if (conflict) { setError(conflict); return; }
    onSave(next);
  };
  const taskDivisions = [...new Set([...departments, ...divisions, task.division].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id'));
  const predecessors = dependencyOptions(tasks, task);

  return <form className="ea-pm-drawer-body ea-pm-task-form" onSubmit={submit} onChange={event => { if (event.target instanceof Element && event.target.closest('[data-task-auxiliary]')) return; setDirty(true); setError(''); }}>
    {parent && <p className="ea-pm-muted">Subtask dari <button className="ea-pm-inline" type="button" disabled={dirty} onClick={() => onEditTask(parent)}>{parent.name}</button></p>}
    <label className="ea-task-title"><span>Nama {task.parentId ? 'subtask' : 'task'}</span><input name="name" defaultValue={task.name} maxLength={240} placeholder="Beri nama pekerjaan" required /></label>
    <div className="ea-pm-fields">
      <div className="ea-task-person"><span>PIC pelaksana</span><button type="button" className="ea-task-person-trigger" aria-expanded={picker} onClick={() => setPicker(!picker)}>{pic ? <><Avatar id={picUserId || pic} name={pic} /><span>{pic}</span></> : '＋ Pilih PIC'}</button>
        {picker && <div className="ea-task-person-picker" data-task-auxiliary><label>Cari pengguna<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari nama atau username" /></label>
          {directory === 'loading' && <small>Memuat pengguna…</small>}
          {directory === 'unavailable' && <><small>Direktori tidak tersedia. Nama manual belum terhubung ke akun.</small><input aria-label="Nama PIC manual" maxLength={120} value={pic} onChange={event => { setPic(event.target.value); setPicUserId(''); setDirty(true); }} list="ea-pm-people" /><datalist id="ea-pm-people">{people.filter(Boolean).map(person => <option key={person} value={person} />)}</datalist></>}
          {directory === 'ready' && <div className="ea-task-person-results">{users.length ? users.map(user => <button type="button" key={user.user_id} onClick={() => { setPic(user.display_name || user.username); setPicUserId(user.user_id); setDirty(true); setPicker(false); }}><Avatar id={user.user_id} name={user.display_name || user.username} /><span>{user.display_name || user.username}<small>@{user.username}</small></span></button>) : <small>Pengguna tidak ditemukan.</small>}</div>}
          {pic && <button type="button" onClick={() => { setPic(''); setPicUserId(''); setDirty(true); setPicker(false); }}>Hapus PIC</button>}
        </div>}</div>
      <label className="ea-task-division">Divisi<select name="division" defaultValue={task.division} required>{taskDivisions.map(division => <option key={division}>{division}</option>)}</select></label>
      <div className="ea-task-dates"><span>Jadwal</span><div className="ea-task-date-pair"><label><span className="ea-task-sr-only">Tanggal mulai</span><input aria-label="Tanggal mulai" type="date" name="startDate" defaultValue={task.startDate} min={yearStart(project.year)} max={yearEnd(project.year)} /></label><span aria-hidden="true" className="ea-task-date-arrow">→</span><label><span className="ea-task-sr-only">Target selesai</span><input aria-label="Tanggal target selesai" type="date" name="endDate" defaultValue={task.endDate} min={yearStart(project.year)} max={yearEnd(project.year)} /></label></div></div>
      <label className="ea-task-status-field" data-status={status}>Status<select value={status} onChange={event => {
        const next = event.target.value as ProjectTask['status'];
        setStatus(next);
        setProgress(progressForStatus(next, progress));
      }}>{Object.entries(taskStatuses).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
      <label className="ea-task-priority" data-priority={priority}>Prioritas<span className="ea-task-priority-control"><span aria-hidden="true">⚑</span><select aria-label="Prioritas" value={priority} onChange={event => setPriority(event.target.value as keyof typeof taskPriorities)}>{Object.entries(taskPriorities).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></span></label>
      <label className="ea-task-progress">Progres (%)<input type="number" value={progress} min={0} max={status === 'done' ? 100 : 99} disabled={status === 'done'}
        onChange={event => setProgress(Number(event.target.value))} required /></label>
    </div>
    <Suspense fallback={<p role="status">Memuat editor…</p>}>
      <TaskDetailsEditor options={mentionOptions} task={{ ...task, ...detailChanges }} records={records} tasks={tasks} dirty={dirty}
        projectId={project.id} userId={userId} dialogReady={dialogReady}
        onEditTask={onEditTask} onOpenRecord={onOpenRecord}
        onChange={change => { setDetailChanges(previous => ({ ...previous, ...change })); setDirty(true); setError(''); }} />
    </Suspense>
    <ProjectCustomFields fields={fields} values={customValues} onFieldsChange={onFieldsChange} onValuesChange={next => { setCustomValues(next); setDirty(true); }} />
    {!!predecessors.length && <details className="ea-pm-dependency-picker" open={!!task.predecessorIds?.length || undefined}>
      <summary>Hubungan antar task {task.predecessorIds?.length ? `· ${task.predecessorIds.length} pendahulu` : ''}</summary>
      <p>Pilih task yang harus selesai sebelum pekerjaan ini dimulai. Task tanpa hubungan bisa berjalan paralel.</p>
      <div>{predecessors.map(item => <label key={item.id}>
        <input type="checkbox" name="predecessor" value={item.id} defaultChecked={task.predecessorIds?.includes(item.id)} />
        <span>{item.name}<small>{taskDateLabel(item)} · {item.pic || 'PIC belum ditetapkan'}</small></span>
      </label>)}</div>
    </details>}
    {editing && !task.parentId && <section className="ea-pm-drawer-task-list">
      <div className="ea-pm-drawer-actions"><h3>Subtask <small>· {children.length}</small></h3><button type="button" disabled={dirty} onClick={() => setAddingSubtask(true)}>＋ Tambah subtask</button></div>
      {children.map(child => <button key={child.id} type="button" disabled={dirty} onClick={() => onEditTask(child)}><span>◯ &nbsp; {child.name}</span><span className="ea-task-child-meta">{child.pic && <Avatar id={child.picUserId || child.pic} name={child.pic} />}{child.pic || 'PIC belum ditetapkan'} <span className="ea-task-status-badge" data-status={child.status}>{taskStatuses[child.status]}</span></span></button>)}
      {addingSubtask && <div className="ea-task-inline-subtask" data-task-auxiliary><input autoFocus aria-label="Nama subtask baru" value={subtaskName} maxLength={240} placeholder="Nama subtask" onChange={event => setSubtaskName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (subtaskName.trim()) { onAddSubtask(task, subtaskName.trim()); setSubtaskName(''); setAddingSubtask(false); } } }} /><button type="button" disabled={!subtaskName.trim()} onClick={() => { onAddSubtask(task, subtaskName.trim()); setSubtaskName(''); setAddingSubtask(false); }}>Tambah</button><button type="button" onClick={() => { setAddingSubtask(false); setSubtaskName(''); }}>Batal</button></div>}
      {dirty && <small>Simpan perubahan task sebelum menambah atau membuka subtask.</small>}
    </section>}
    {error && <p role="alert" className="ea-pm-form-error">{error}</p>}
    {confirmDelete ? <div className="ea-pm-delete-confirm">
      <p>Hapus {task.name}{children.length ? ` beserta ${children.length} subtask` : ''}?</p>
      <div className="ea-pm-drawer-actions"><button type="button" onClick={() => setConfirmDelete(false)}>Kembali</button><button type="button" className="ea-pm-danger" onClick={() => onDelete(task.id)}>Ya, hapus</button></div>
    </div> : <footer className="ea-pm-drawer-actions">
      {editing && <button type="button" className="ea-pm-danger" onClick={() => setConfirmDelete(true)}>Hapus {task.parentId ? 'subtask' : 'task'}</button>}
      <div><button type="button" onClick={onClose}>Batal</button><button type="submit" className="ea-primary">Simpan {task.parentId ? 'subtask' : 'task'}</button></div>
    </footer>}
  </form>;
}
