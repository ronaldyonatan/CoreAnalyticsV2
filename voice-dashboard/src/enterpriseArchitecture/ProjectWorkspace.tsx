import { useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import type { CSSProperties } from 'react';
import type { Activity } from './model';
import { ProjectRecords } from './ProjectRecordList';
import { taskDivisionFilter } from './taskDivisionFilter';
import { ProjectBoard } from './ProjectBoard';
import { TimelineBar, TimelineScalePicker } from './ProjectTimelineBar';
import { timelinePeriods, projectDates, projectDivision, taskDateLabel, taskStatuses, timelinePosition } from './projectTimeline';
import type { ProjectTask, TaskActor, TimelineScale } from './projectTimeline';
import { projectRecordDate, projectRecordTypes } from './projectRecords';
import type { ProjectWorkspaceData } from './projectRecords';
import { ProjectTeam } from './ProjectTeam';
import type { DockTransition } from './useEaDock';
import './project-workspace.css';

const tabs = [
  { id: 'summary', label: 'Ringkasan' },
  { id: 'tasks', label: 'Task & Timeline' },
  { id: 'team', label: 'Tim proyek' },
  { id: 'meeting', label: projectRecordTypes.meeting.title },
  { id: 'document', label: projectRecordTypes.document.title },
] as const;
type Tab = typeof tabs[number]['id'];

type Props = {
  project: Activity;
  actor: TaskActor;
  approvalReady: boolean;
  onApproveAction: (meetingId: string, actionId: string) => Promise<string>;
  onTabChange?: () => void;
  tasks: ProjectTask[];
  data: ProjectWorkspaceData;
  onUpdate: (update: (previous: ProjectWorkspaceData) => ProjectWorkspaceData) => void;
  onBack: () => void;
  onAtlas: () => void;
  onProjection: () => void;
  onEditProject?: (origin: DOMRect) => void;
  onAddTask?: (project: Activity, status: ProjectTask['status'], division?: string) => void;
  onMoveTask?: (project: Activity, task: ProjectTask, status: ProjectTask['status']) => void;
  onEditTask: (task: ProjectTask) => void;
  selectedTaskId?: string;
  initialTab?: Tab;
  onDock: DockTransition;
};

export function ProjectWorkspace({ project, tasks, data, onUpdate, onBack, onAtlas, onProjection, onEditProject, onAddTask, onMoveTask, onEditTask, selectedTaskId, initialTab, onDock, actor, approvalReady, onApproveAction, onTabChange }: Props) {
  const [tab, setTab] = useState<Tab>(() => {
    if (initialTab === 'meeting') return 'meeting';
    const saved = readNavigation<{ tab?: Tab }>(`ea-project:${project.id}`, actor.id);
    return tabs.some(item => item.id === saved?.tab) ? saved!.tab! : 'summary';
  });
  const [division, setDivision] = useState<string | null>(() =>
    readNavigation<{ division?: string | null }>(`ea-project:${project.id}`, actor.id)?.division ?? null);
  const [scale, setScale] = useState<TimelineScale>(() => {
    const saved = readNavigation<{ scale?: TimelineScale }>(`ea-project:${project.id}`, actor.id)?.scale;
    return saved === 'weeks' || saved === 'quarters' ? saved : 'months';
  });
  const [board, setBoard] = useState(() => readNavigation<{ board?: boolean }>(`ea-project:${project.id}`, actor.id)?.board === true);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { writeNavigation(`ea-project:${project.id}`, actor.id, { tab, division, board, scale }); }, [actor.id, project.id, tab, division, board, scale]);
  const changeTab = (next: Tab) => { if (next === tab) return; onDock(() => { setTab(next); onTabChange?.(); }, tabs.findIndex(item => item.id === next) < tabs.findIndex(item => item.id === tab) ? 'back' : 'forward', 'project-tab'); };

  useEffect(() => {
    title.current?.closest('.ea-main')?.scrollTo(0, 0);
    title.current?.focus();
  }, []);

  return <section className="ea-project-workspace" aria-labelledby="ea-project-workspace-title">
    <header className="ea-project-hero">
      <div className="ea-project-hero-top">
        <nav className="ea-pm-breadcrumb" aria-label="Navigasi proyek"><button type="button" className="ea-pm-inline" onClick={onAtlas}>Strategy Atlas</button><span> / </span><button type="button" className="ea-pm-inline" onClick={onBack}>Project Management</button><span> / </span><strong>{project.name}</strong></nav>
        <div className="ea-project-hero-actions">{onEditProject && <button type="button" onClick={event => onEditProject(event.currentTarget.getBoundingClientRect())}>Edit proyek</button>}<button type="button" onClick={onProjection}>Proyeksi P&amp;L ↗</button></div>
      </div>
      <div className="ea-project-hero-title">
        <h2 id="ea-project-workspace-title" tabIndex={-1} ref={title}>{project.name}</h2>
        <p>{project.source === 'independent' && <><span className="ea-pm-project-badge">Proyek di luar RKAT</span><span>·</span></>}<span className="ea-project-hero-division">{projectDivision(project)}</span><span>·</span>{project.pic || 'PIC belum ditetapkan'} <span>·</span> {taskDateLabel(projectDates(project))} {project.year}</p>
      </div>
    </header>
    <nav className="ea-project-nav" aria-label="Bagian proyek">
      {tabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? 'page' : undefined} onClick={() => changeTab(item.id)}>{item.label}</button>)}
    </nav>
    <div className="ea-project-tab-content">{tab === 'summary' ? <ProjectSummary project={project} tasks={tasks} data={data}
      onUpdate={summary => onUpdate(previous => ({ ...previous, summary }))} onNavigate={changeTab} /> :
      tab === 'tasks' ? <ProjectTaskTimeline scale={scale} onScale={setScale} project={project} board={board} onBoard={setBoard} onMove={onMoveTask} division={division} onDivision={setDivision} tasks={tasks} onAdd={onAddTask} onEdit={onEditTask} selectedTaskId={selectedTaskId} /> :
      tab === 'team' ? <ProjectTeam members={data.team ?? []} onChange={team => onUpdate(previous => ({ ...previous, team }))} /> :
        <ProjectRecords key={tab} kind={tab} records={data.records} owner={project.pic} projectName={project.name}
          projectId={project.id}
          actor={actor} approvalReady={approvalReady} onApproveAction={onApproveAction}
          onSave={record => onUpdate(previous => ({
            ...previous, records: previous.records.some(item => item.id === record.id)
              ? previous.records.map(item => item.id === record.id ? record : item)
              : [...previous.records, record],
          }))}
          onDelete={id => onUpdate(previous => ({ ...previous, records: previous.records.filter(record => record.id !== id) }))} />}</div>
  </section>;
}

function ProjectSummary({ project, tasks, data, onUpdate, onNavigate }: {
  project: Activity; tasks: ProjectTask[]; data: ProjectWorkspaceData;
  onUpdate: (summary: string) => void; onNavigate: (tab: Tab) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState('');
  const completed = tasks.filter(task => task.status === 'done').length;
  const blocked = tasks.filter(task => task.status === 'blocked').length;
  const progress = tasks.length ? Math.round(tasks.reduce((total, task) => total + task.progress, 0) / tasks.length) : 0;
  const meetings = data.records.filter(record => record.kind === 'meeting' && record.status === 'Terjadwal')
    .sort((a, b) => a.date.localeCompare(b.date));
  const deadlines = tasks.filter(task => task.status !== 'done' && !!task.endDate)
    .sort((a, b) => a.endDate.localeCompare(b.endDate));
  const latest = data.records.filter(record => record.kind === 'meeting' && record.status === 'Selesai')
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const stats = [
    { label: 'Progres proyek', value: `${progress}%` },
    { label: 'Pekerjaan selesai', value: `${completed} / ${tasks.length}` },
    { label: 'Pekerjaan terhambat', value: blocked },
    { label: project.source === 'independent' ? 'Anggaran proyek' : 'Anggaran RKAT', value: `Rp ${project.budget.reduce((total, item) => total + item.amount, 0).toLocaleString('id-ID')} juta` },
  ];
  return <>
    <dl className="ea-pm-metrics ea-project-stats">{stats.map(stat =>
      <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>
    )}</dl>
    <div className="ea-project-summary">
      <section className="ea-project-section ea-project-brief">
        <div className="ea-project-section-head"><h3>Ringkasan pelaksanaan</h3>
          {!editing && <button className="ea-pm-inline" type="button" onClick={() => { setSummary(data.summary || project.notes); setEditing(true); }}>Edit ringkasan</button>}
        </div>
        {editing ? <form className="ea-project-summary-editor" onSubmit={event => { event.preventDefault(); onUpdate(summary.trim()); setEditing(false); }}>
          <textarea aria-label="Ringkasan pelaksanaan" rows={5} value={summary} onChange={event => setSummary(event.target.value)} />
          <div className="ea-project-record-actions"><button type="button" onClick={() => setEditing(false)}>Batal</button>
            <button className="ea-primary" type="submit">Simpan ringkasan</button></div>
        </form> : <p className="ea-project-prose">{data.summary || project.notes || 'Tambahkan ruang lingkup dan arah pelaksanaan proyek.'}</p>}
        {project.target && <div className="ea-project-target"><h4>{project.source === 'independent' ? 'Hasil yang diharapkan' : 'Hasil yang diharapkan dari RKAT'}</h4><p>{project.target}</p></div>}
        {!!project.roles.length && <div className="ea-project-target"><h4>Divisi pendukung</h4>
          <ul>{project.roles.map((role, index) => <li key={index}><strong>{role.department}</strong> · {role.description}</li>)}</ul>
        </div>}
      </section>
      <aside className="ea-project-summary-side">
        <section className="ea-project-section">
          <div className="ea-project-section-head"><h3>Tenggat pekerjaan</h3><button className="ea-pm-inline" type="button" onClick={() => onNavigate('tasks')}>Lihat task →</button></div>
          {deadlines.length ? <ol className="ea-project-agenda">{deadlines.slice(0, 3).map(task =>
            <li key={task.id}><time dateTime={task.endDate}>{projectRecordDate(task.endDate)}</time><span>{task.name}</span></li>
          )}</ol> : <p className="ea-project-empty">Tidak ada pekerjaan terbuka.</p>}
        </section>
        <section className="ea-project-section">
          <div className="ea-project-section-head"><h3>Agenda &amp; update</h3><button className="ea-pm-inline" type="button" onClick={() => onNavigate('meeting')}>Lihat catatan →</button></div>
          {meetings.length || latest ? <ul className="ea-project-agenda">{[meetings[0], latest].filter(item => !!item).map(item =>
            <li key={item.id}><time dateTime={item.date}>{projectRecordDate(item.date)}</time><span>{item.title}</span></li>
          )}</ul> : <p className="ea-project-empty">Agenda dan update akan tampil setelah dicatat.</p>}
        </section>
        <section className="ea-project-section ea-project-counts">
          <button type="button" onClick={() => onNavigate('document')}><strong>{data.records.filter(record => record.kind === 'document').length}</strong> Dokumen</button>
        </section>
      </aside>
    </div>
  </>;
}

function ProjectTaskTimeline({ scale, onScale, project, board, onBoard, onMove, tasks, onAdd, onEdit, selectedTaskId, division, onDivision }: {
  division: string | null; onDivision: (key: string | null) => void;
  scale: TimelineScale; onScale: (scale: TimelineScale) => void;
  project: Activity; board: boolean; onBoard: (board: boolean) => void;
  tasks: ProjectTask[]; onAdd: Props['onAddTask']; onMove: Props['onMoveTask']; onEdit: (task: ProjectTask) => void; selectedTaskId?: string;
}) {
  const { ordered, options, active, byId } = taskDivisionFilter(tasks, division);
  useEffect(() => {
    if (active !== division) onDivision(active);
  }, [active, division, onDivision]);
  const add = onAdd && ((project: Activity, status: ProjectTask['status']) =>
    onAdd(project, status, options.find(([key]) => key === active)?.[1]));
  const year = project.year;
  const periodLabels = timelinePeriods(year, scale);
  const positions = new Map(ordered.map((task, index) => [task.id, { task, index }]));

  return <section className="ea-pm-board ea-project-tasks">
    <header className="ea-pm-board-header">
      <div><h3>{board ? 'Board' : 'Jadwal pekerjaan'} · {year}</h3>
        {!board && <p>Garis panah menandai pekerjaan berurutan. Edit task untuk mengatur pendahulunya.</p>}
      </div>
      <div className="ea-pm-scale ea-task-views" role="group" aria-label="Tampilan pekerjaan">
        <button type="button" aria-pressed={!board} onClick={() => onBoard(false)}>Gantt</button>
        <button type="button" aria-pressed={board} onClick={() => onBoard(true)}>Board</button>
      </div>
      {!board && <TimelineScalePicker scale={scale} onScale={onScale} />}
      <div className="ea-project-task-controls">
        <span role="status">{ordered.length} dari {tasks.length} pekerjaan</span>
        <label>Divisi
          <select value={active ?? ''}
            onChange={event => onDivision(event.target.value || null)}>
            <option value="">Semua divisi</option>
            {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {add && <button type="button" className="ea-primary" onClick={() => add(project, 'todo')}>＋ Tambah task</button>}
      </div>
    </header>
    {board ? <ProjectBoard records={[{project, tasks, matchingTasks: ordered}]} onAdd={add}
      onMove={onMove} onOpen={(_, task) => onEdit(task)} /> : <>
    {ordered.length ? <div className="ea-pm-scroll" tabIndex={0} aria-label="Timeline pekerjaan proyek" data-scale={scale}>
      <div className="ea-pm-timeline" style={{ '--pm-periods': periodLabels.length } as CSSProperties}>
        <div className="ea-pm-row ea-pm-timeline-head"><div className="ea-pm-sticky"><span>Task / subtask</span></div>
          <div className="ea-pm-periods">{periodLabels.map(period => <span key={period}>{period}</span>)}</div>
        </div>
        <div className="ea-project-task-rows">
          {ordered.map(task => {
            const parent = task.parentId && !positions.has(task.parentId) ? byId.get(task.parentId) : undefined;
            const predecessors = task.predecessorIds?.map(id => byId.get(id)?.name).filter(Boolean).join(', ');
            const relation = [parent && `Subtask dari ${parent.name}`, predecessors && `↳ Setelah ${predecessors}`].filter(Boolean).join(' · ');
            return <div key={task.id} className="ea-pm-row ea-pm-task-row" data-child={!!task.parentId && positions.has(task.parentId)} data-selected={selectedTaskId === task.id || undefined}>
              <div className="ea-pm-sticky">
                <span className="ea-pm-branch" aria-hidden="true">{task.parentId ? '↳' : '·'}</span>
                <button type="button" className="ea-pm-item-name" onClick={() => onEdit(task)} title={task.name}>
                  <strong>{task.name}</strong><small>{task.division?.trim() || 'Tanpa divisi'} · {task.pic || 'PIC belum ditetapkan'}</small>
                  {relation && <small className="ea-project-task-relation" title={relation}>{relation}</small>}
                </button>
                <span className="ea-pm-status" data-status={task.status} title={taskStatuses[task.status]} aria-label={taskStatuses[task.status]} />
              </div>
              <TimelineBar scale={scale} name={task.name} dates={task} status={task.status} progress={task.progress} onClick={() => onEdit(task)} />
            </div>;
          })}
          <div className="ea-project-dependency-lines" aria-hidden="true">{ordered.flatMap((task, index) =>
            (task.predecessorIds ?? []).flatMap(id => {
              const predecessor = positions.get(id);
              if (!predecessor || !predecessor.task.endDate || !task.startDate) return [];
              const from = timelinePosition(predecessor.task.endDate, true, scale);
              const to = timelinePosition(task.startDate, false, scale);
              return [<i key={`${task.id}-${id}`} style={{
                '--from-x': `${from}%`, '--to-x': `${to}%`, '--top-row': Math.min(index, predecessor.index),
                '--row-span': Math.abs(index - predecessor.index),
              } as CSSProperties} data-up={predecessor.index > index} />];
            })
          )}</div>
        </div>
      </div>
    </div> : <p className="ea-project-empty">Belum ada task. Tambahkan pekerjaan pertama untuk menyusun jadwal.</p>}
    <footer className="ea-pm-legend" aria-label="Legenda status">
      {Object.entries(taskStatuses).map(([id, label]) => <span key={id}><i className="ea-pm-status" data-status={id} /> {label}</span>)}
    </footer>
    </>}
  </section>;
}
