import { useState } from 'react';
import { CalendarDays, CheckCircle2, ChevronDown, CircleDashed, CircleDot, CirclePause, CornerDownRight, Flag, Folder, ListChecks, MessageSquare, Paperclip, Plus } from 'lucide-react';
import { Avatar } from '../dataStudio/OwnershipPicker';
import type { Activity } from './model';
import { taskDateLabel, taskPriorities, taskStatuses } from './projectTimeline';
import type { ProjectTask } from './projectTimeline';
import './project-board.css';

type Status = ProjectTask['status'];
type BoardRecord = { project: Activity; tasks: ProjectTask[]; matchingTasks: ProjectTask[] };
type Props = {
  records: BoardRecord[];
  onOpen: (project: Activity, task: ProjectTask) => void;
  onProject?: (project: Activity) => void;
  onAdd?: (project: Activity, status: Status) => void;
  onMove?: (project: Activity, task: ProjectTask, status: Status) => void;
};
const statuses = Object.keys(taskStatuses) as Status[];
const icons = { todo: CircleDashed, doing: CircleDot, blocked: CirclePause, done: CheckCircle2 };

export function ProjectBoard({ records, onOpen, onProject, onAdd, onMove }: Props) {
  const [drag, setDrag] = useState<{project: Activity; task: ProjectTask} | null>(null);
  const [target, setTarget] = useState<Status | null>(null);
  const [notice, setNotice] = useState('');
  const cards = records.flatMap(({ project, tasks, matchingTasks }) => {
    const byId = new Map(tasks.map(task => [task.id, task]));
    const children = new Map<string, { total: number; done: number }>();
    for (const task of tasks) {
      if (!task.parentId) continue;
      const count = children.get(task.parentId) ?? { total: 0, done: 0 };
      count.total++;
      if (task.status === 'done') count.done++;
      children.set(task.parentId, count);
    }
    return matchingTasks.map(task => ({ project, task, parent: task.parentId ? byId.get(task.parentId) : null, children: children.get(task.id) }));
  });
  const move = (project: Activity, task: ProjectTask, status: Status) => {
    if (!onMove || task.status === status) return;
    onMove(project, task, status);
    setNotice(`${task.name} dipindahkan ke ${taskStatuses[status]}`);
  };
  const reset = () => { setDrag(null); setTarget(null); };
  return <div className="ea-kanban" role="region" aria-label="Board berdasarkan status" tabIndex={0}>
    <span className="ea-kanban-notice" role="status">{notice}</span>
    {statuses.map(status => {
      const items = cards.filter(item => item.task.status === status);
      const Icon = icons[status];
      const addLabel = `Tambah task · ${taskStatuses[status]}`;
      return <section key={status} className="ea-kanban-lane" data-status={status} aria-label={taskStatuses[status]}
        data-target={target === status || undefined}
        onDragOver={event => {
          if (!drag || drag.task.status === status) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setTarget(status);
        }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(null); }}
        onDrop={event => {
          if (!drag) return;
          event.preventDefault();
          move(drag.project, drag.task, status);
          reset();
        }}>
        <header>
          <h4><Icon size={15} aria-hidden />{taskStatuses[status]}</h4>
          <span>{items.length}</span>
          {onAdd && records.length === 1 && <button type="button" className="ea-kanban-action" title={addLabel} aria-label={addLabel}
            onClick={() => onAdd(records[0].project, status)}><Plus size={18} /></button>}
          {onAdd && records.length > 1 && <label className="ea-kanban-action" title={addLabel}>
            <Plus size={18} aria-hidden /><select aria-label={addLabel} value="" onChange={event => {
              const record = records.find(row => row.project.id === event.target.value);
              if (record) onAdd(record.project, status);
            }}>
              <option value="" disabled>Pilih proyek untuk task baru</option>
              {records.map(({project}) => <option value={project.id} key={project.id}>{project.name}</option>)}
            </select>
          </label>}
        </header>
        <div className="ea-kanban-stack">
          {!items.length && <p>{drag ? 'Letakkan task di sini' : 'Belum ada task'}</p>}
          {items.map(({project, task, parent, children}) => {
            const priority = task.priority ?? 'none';
            const active = drag?.project.id === project.id && drag.task.id === task.id;
            return <article className="ea-kanban-card" key={JSON.stringify([project.id, task.id])}
              data-dragging={active || undefined} draggable={!!onMove}
              onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-ea-task', task.id);
                setDrag({project, task});
              }} onDragEnd={reset}>
              {onProject && <button className="ea-kanban-project" type="button" onClick={() => onProject(project)} title={project.name}>
                <Folder size={13} aria-hidden /><span>{project.name}</span>
              </button>}
              <button className="ea-kanban-open" type="button" aria-label={`Buka ${task.name}`} onClick={() => onOpen(project, task)}>
                {parent && <span className="ea-kanban-parent" title={parent.name}><CornerDownRight size={13} aria-hidden /><span>{parent.name}</span></span>}
                <strong title={task.name}>{task.name}</strong>
                <span className="ea-kanban-meta">
                  {priority !== 'none' && <span data-priority={priority} title={taskPriorities[priority]}><Flag size={12} fill="currentColor" />{taskPriorities[priority]}</span>}
                  <span><CalendarDays size={13} />{taskDateLabel(task)}</span>
                  {children && <span title="Subtask selesai"><ListChecks size={14} />{children.done}/{children.total}</span>}
                  {!!task.comments?.length && <span title="Komentar"><MessageSquare size={12} />{task.comments.length}</span>}
                  {!!task.attachments?.length && <span title="Lampiran"><Paperclip size={12} />{task.attachments.length}</span>}
                </span>
                <span className="ea-kanban-person">
                  {task.pic && <Avatar name={task.pic} id={task.picUserId || task.pic} />}
                  <span>{task.pic || 'Tanpa PIC'}{task.division && ` · ${task.division}`}</span>
                </span>
              </button>
              <div className="ea-kanban-progress">
                <span><i style={{width: `${task.progress}%`}} /></span>{task.progress}%
                {onMove && <label className="ea-kanban-action" title="Pindahkan ke status lain">
                  <ChevronDown size={16} aria-hidden />
                  <select aria-label={`Ubah status ${task.name}`} value={task.status}
                    onChange={event => move(project, task, event.target.value as Status)}>
                    {statuses.map(id => <option key={id} value={id}>{taskStatuses[id]}</option>)}
                  </select>
                </label>}
              </div>
            </article>;
          })}
        </div>
      </section>;
    })}
  </div>;
}
