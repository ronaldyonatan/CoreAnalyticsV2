import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import type { CSSProperties } from 'react';
import { months } from './model';
import type { Activity, KPI } from './model';
import { ActivityPlan } from './ActivityPlan';
import { ProjectTaskDrawer } from './ProjectTaskDrawer';
import { ProjectWorkspace } from './ProjectWorkspace';
import { ProjectBoard } from './ProjectBoard';
import { ProjectCalendar } from './ProjectCalendar';
import type { DockTransition } from './useEaDock';
import { TimelineBar } from './ProjectTimelineBar';
import { emptyProjectWorkspace } from './projectRecords';
import type { ProjectWorkspaceData } from './projectRecords';
import { progressForStatus, newProjectTask, projectDates, projectDivision, removeProjectTask, taskStatuses, taskActivity, recordTaskChanges } from './projectTimeline';
import type { ProjectTask, TaskActor } from './projectTimeline';
import './project-management.css';

type Props = {
  actor: TaskActor;
  approvalReady: boolean;
  onApproveAction: (projectId: string, meetingId: string, actionId: string) => Promise<string>;
  canEdit: boolean;
  onDock: DockTransition;
  year: number;
  projects: Activity[];
  kpis: KPI[];
  onSaveIndependent: (project: Activity) => void;
  tasksByProject?: Record<string, ProjectTask[]>;
  workspaceByProject?: Record<string, ProjectWorkspaceData>;
  onWorkspaceChange: (id: string, update: (previous: ProjectWorkspaceData) => ProjectWorkspaceData) => void;
  onTasksChange: (id: string, tasks: ProjectTask[]) => void;
  onAnnualRkat: () => void;
  onAtlas: () => void;
  onProjection: (id: string) => void;
};
type Drawer = { projectId: string; task?: ProjectTask; fromParent?: boolean };
const views = { gantt: 'Gantt', board: 'Board', calendar: 'Calendar' };
type View = keyof typeof views;
type ProjectNavigation = { view?: View; projectId?: string | null; drawerProjectId?: string; drawerTaskId?: string; drawerNewTask?: boolean; drawerStatus?: ProjectTask['status']; drawerParentId?: string; fromParent?: boolean; openMeetingTab?: boolean; editorOpen?:boolean; editorId?:string };
const viewIds = Object.keys(views) as View[];
const all = '*';
const unassigned = 'Belum ditetapkan';
const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
const unique = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'id'));
const normalize = (value: string) => value.trim().toLocaleLowerCase('id');

export function ProjectManagement({ year, projects, kpis, onSaveIndependent, tasksByProject, workspaceByProject, onWorkspaceChange, onTasksChange, onAnnualRkat, onAtlas, onProjection, actor, onDock, canEdit, approvalReady, onApproveAction }: Props) {
  const [restored] = useState(() => readNavigation<ProjectNavigation>(`ea-projects:${year}`, actor.id));
  const [division, setDivision] = useState(all);
  const [view, setView] = useState<View>(restored?.view === 'calendar' || restored?.view === 'board' ? restored.view : 'gantt');
  const [pic, setPic] = useState(all);
  const [search, setSearch] = useState('');
  const [scale, setScale] = useState<'months' | 'quarters'>('months');
  const [openProjects, setOpenProjects] = useState(() => new Set<string>());
  const [drawer, setDrawer] = useState<Drawer | null>(() => {
    const project = projects.find(item => item.id === restored?.drawerProjectId);
    if (!project) return null;
    if (restored?.drawerNewTask) {
      const task = newProjectTask(project, (tasksByProject?.[project.id] ?? []).find(item => item.id === restored.drawerParentId));
      const status = restored.drawerStatus && Object.hasOwn(taskStatuses, restored.drawerStatus) ? restored.drawerStatus : task.status;
      return { projectId: project.id, task: { ...task, status, progress: progressForStatus(status, 0) } };
    }
    if (restored?.drawerTaskId) { const task = (tasksByProject?.[project.id] ?? []).find(item => item.id === restored.drawerTaskId); return task ? { projectId: project.id, task, fromParent: restored.fromParent } : null; }
    return { projectId: project.id };
  });
  const [projectEditor, setProjectEditor] = useState<{ project?: Activity; origin: DOMRect | null } | null>(() => {
    if (!restored?.editorOpen) return null;
    if (!restored.editorId) return { origin:null };
    const project = projects.find(item => item.id === restored.editorId && item.source === 'independent');
    return project ? { project, origin:null } : null;
  });
  const [projectId, setProjectId] = useState<string | null>(() => projects.some(item => item.id === restored?.projectId) ? restored?.projectId ?? null : null);
  const [openMeetingTab, setOpenMeetingTab] = useState(!!restored?.openMeetingTab);
  const [selectedRow, setSelectedRow] = useState<{ projectId: string; taskId?: string } | null>(null);
  const ganttBoard = useRef<HTMLElement>(null);
  const [ganttHeight, setGanttHeight] = useState<number>();
  useEffect(() => {
    const savedTask = drawer?.task && (tasksByProject?.[drawer.projectId] ?? []).some(task => task.id === drawer.task?.id);
    writeNavigation<ProjectNavigation>(`ea-projects:${year}`, actor.id, { view, projectId, openMeetingTab, drawerProjectId:drawer?.projectId, drawerTaskId:savedTask ? drawer?.task?.id : undefined, drawerNewTask:!!drawer?.task && !savedTask, drawerStatus:drawer?.task?.status, drawerParentId:drawer?.task?.parentId ?? undefined, fromParent:drawer?.fromParent, editorOpen:!!projectEditor, editorId:projectEditor?.project?.id });
  }, [actor.id, year, view, projectId, openMeetingTab, drawer, tasksByProject, projectEditor]);
  const periodLabels = scale === 'months' ? months : quarters;
  const records = useMemo(() => projects.map(project => ({
    project, tasks: tasksByProject?.[project.id] ?? [],
  })), [projects, tasksByProject]);
  const allTasks = records.flatMap(record => record.tasks);
  const people = unique([...records.map(({ project }) => project.pic.trim()), ...allTasks.map(task => task.pic)]);
  const divisions = unique([...projects.map(projectDivision), ...allTasks.map(task => task.division)].filter(Boolean));
  const needle = normalize(search);
  const filtered = division !== all || pic !== all || !!needle;
  const matches = (itemDivision: string, itemPic: string) =>
    (division === all || division === itemDivision) && (pic === all || pic === itemPic);
  const visible = records.flatMap(record => {
    const { project, tasks } = record;
    const projectTextMatches = !needle || normalize(project.name).includes(needle);
    const matchingTasks = tasks.filter(task => matches(task.division, task.pic)
      && (projectTextMatches || normalize(task.name).includes(needle)));
    if (!matchingTasks.length && !(projectTextMatches && matches(projectDivision(project), project.pic.trim()))) return [];
    const contexts = new Set(matchingTasks.flatMap(task => task.parentId ? [task.id, task.parentId] : [task.id]));
    const visibleTasks = tasks.filter(task => contexts.has(task.id));
    return [{ ...record, matchingTasks, visibleTasks }];
  });
  const matchingTasks = visible.flatMap(record => record.matchingTasks);
  const stats = [
    { label: 'Proyek', value: visible.length },
    { label: 'Task & subtask', value: matchingTasks.length },
    { label: 'Dalam proses', value: matchingTasks.filter(task => task.status === 'doing').length },
    { label: 'Selesai', value: matchingTasks.filter(task => task.status === 'done').length },
  ];
  const active = records.find(record => record.project.id === drawer?.projectId);
  const returnParent = drawer?.fromParent && drawer.task?.parentId
    ? active?.tasks.find(item => item.id === drawer.task?.parentId)
    : undefined;
  const workspace = records.find(record => record.project.id === projectId);
  const inWorkspace = !!workspace;
  useLayoutEffect(() => {
    if (view === 'calendar' || inWorkspace) return;
    const board = ganttBoard.current;
    const main = board?.closest<HTMLElement>('.ea-main');
    if (!board || !main) return;
    let frame = 0;
    const measure = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { const bottom = Math.min(main.getBoundingClientRect().bottom, window.innerHeight); const next = Math.max(view === 'board' ? 410 : 320, Math.floor(bottom - board.getBoundingClientRect().top - 20)); setGanttHeight(current => current === next ? current : next); }); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    board.parentElement?.querySelectorAll('.ea-pm-portfolio-header, .ea-pm-metrics, .ea-project-nav').forEach(element => observer.observe(element));
    const container = board.closest('.ea-workspace');
    const afterAnimation = (event: Event) => { if (event.target === container) measure(); };
    container?.addEventListener('animationend', afterAnimation);
    window.addEventListener('resize', measure);
    window.addEventListener('ea-dock-finished', measure);
    document.addEventListener('fullscreenchange', measure);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); container?.removeEventListener('animationend', afterAnimation); window.removeEventListener('resize', measure); window.removeEventListener('ea-dock-finished', measure); document.removeEventListener('fullscreenchange', measure); };
  }, [view, inWorkspace]);
  const toggleProject = (id: string) => setOpenProjects(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const addTask = (project: Activity, status: ProjectTask['status'] = 'todo', taskDivision?: string) => {
    const task = newProjectTask(project);
    setDrawer({ projectId: project.id, task: { ...task, division: taskDivision || task.division, status, progress: progressForStatus(status, 0) } });
  };
  const openTask = (project: Activity, task: ProjectTask) => {
    setSelectedRow({ projectId: project.id, taskId: task.id });
    setDrawer({ projectId: project.id, task });
  };
  const moveTask = (project: Activity, task: ProjectTask, status: ProjectTask['status']) => {
    if (!canEdit) return;
    const tasks = tasksByProject?.[project.id] ?? [];
    const current = tasks.find(item => item.id === task.id);
    if (!current || current.status === status) return;
    const next = { ...current, status, progress: progressForStatus(status, current.progress) };
    onTasksChange(project.id, tasks.map(item => item.id === current.id ? recordTaskChanges(current, next, actor) : item));
  };
  const clearFilters = () => { setDivision(all); setPic(all); setSearch(''); };

  return <section className="ea-pm" aria-label="Portofolio proyek RKAT">
    <div className="ea-pm-portfolio" hidden={!!workspace}>
    <div className="ea-pm-portfolio-header">
      <nav className="ea-pm-breadcrumb" aria-label="Navigasi proyek"><button type="button" className="ea-pm-inline" onClick={onAtlas}>Strategy Atlas</button><span> / </span><strong>Project Management</strong></nav>
      <div className="ea-pm-portfolio-actions">{canEdit && <button className="ea-primary" type="button" onClick={event => setProjectEditor({ origin:event.currentTarget.getBoundingClientRect() })}>＋ Proyek di luar RKAT</button>}<button className="ea-pm-inline" type="button" onClick={onAnnualRkat}>Annual RKAT ↗</button></div>
    </div>
    <dl className="ea-pm-metrics">{stats.map(stat =>
      <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>
    )}</dl>

    <nav className="ea-project-nav" aria-label="Tampilan proyek">
      {viewIds.map(id => <button type="button" key={id} aria-current={view === id ? 'page' : undefined}
        onClick={() => {
          if (view !== id) onDock(() => setView(id), viewIds.indexOf(id) < viewIds.indexOf(view) ? 'back' : 'forward');
        }}>{views[id]}</button>)}
    </nav>
    <div hidden={view !== 'calendar'}><ProjectCalendar year={year} actor={actor} canEdit={canEdit} projects={projects} tasksByProject={tasksByProject} workspaceByProject={workspaceByProject} onWorkspaceChange={onWorkspaceChange} openProject={(id, task) => onDock(() => { setOpenMeetingTab(!task); setProjectId(id); if (task) { setSelectedRow({ projectId: id, taskId: task.id }); setDrawer({ projectId: id, task }); } })} /></div>
    <section ref={ganttBoard} hidden={view === 'calendar'} data-view={view} className="ea-pm-board ea-pm-gantt-board" style={ganttHeight ? { height: ganttHeight } : undefined} aria-label={view === 'board' ? 'Board proyek' : 'Gantt proyek'}>
      {view === 'gantt' && <header className="ea-pm-board-header">
        <div><h2 id="ea-pm-timeline-heading">Gantt · {year}</h2><p>{filtered ? `${visible.length} dari ${projects.length} proyek` : 'Konsolidasi seluruh divisi'}</p></div>
        <div className="ea-pm-scale" role="group" aria-label="Skala timeline">
          <button type="button" aria-pressed={scale === 'months'} onClick={() => setScale('months')}>Bulan</button>
          <button type="button" aria-pressed={scale === 'quarters'} onClick={() => setScale('quarters')}>Kuartal</button>
        </div>
      </header>}
      <div className="ea-pm-filters">
        <label>Cari proyek atau task<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari nama pekerjaan" type="search" /></label>
        <label>Divisi<select value={division} onChange={event => setDivision(event.target.value)}>
          <option value={all}>Semua divisi</option>{divisions.map(item => <option key={item}>{item}</option>)}
        </select></label>
        <label>PIC<select value={pic} onChange={event => setPic(event.target.value)}>
          <option value={all}>Semua PIC</option>{people.map(item => <option key={item} value={item}>{item || unassigned}</option>)}
        </select></label>
        {filtered && <button className="ea-pm-inline" type="button" onClick={clearFilters}>Reset filter</button>}
      </div>
      {view === 'board' ? <ProjectBoard records={visible} onOpen={openTask}
        onProject={project => setDrawer({ projectId: project.id })}
        onMove={canEdit ? moveTask : undefined}
        onAdd={canEdit ? (project, status) => addTask(project, status, division === all ? undefined : division) : undefined} /> :
      visible.length ? <div className="ea-pm-scroll" tabIndex={0} aria-label="Timeline proyek" data-scale={scale}>
        <div className="ea-pm-timeline" style={{ '--pm-periods': periodLabels.length } as CSSProperties}>
          <div className="ea-pm-row ea-pm-timeline-head">
            <div className="ea-pm-sticky"><span>Proyek / pekerjaan</span>
              <button type="button" className="ea-pm-inline" aria-label="Buka semua task" title="Buka semua task" disabled={filtered}
                onClick={() => setOpenProjects(new Set(visible.map(({ project }) => project.id)))}>Buka semua</button>
              <button type="button" className="ea-pm-inline" aria-label="Tutup semua task" title="Tutup semua task" disabled={filtered}
                onClick={() => setOpenProjects(new Set())}>Tutup</button>
            </div>
            <div className="ea-pm-periods">{periodLabels.map(period => <span key={period}>{period}</span>)}</div>
          </div>
          {visible.map(({ project, tasks, visibleTasks }) => {
            const expanded = filtered || openProjects.has(project.id);
            const showProject = () => { setSelectedRow({ projectId: project.id }); setDrawer({ projectId: project.id }); };
            const progress = tasks.length ? Math.round(tasks.reduce((sum, task) => sum + task.progress, 0) / tasks.length) : 0;
            const parents = visibleTasks.filter(task => !task.parentId);
            return <div className="ea-pm-project" key={project.id}>
              <div className="ea-pm-row ea-pm-project-row" data-selected={selectedRow?.projectId === project.id && !selectedRow.taskId || undefined}>
                <div className="ea-pm-sticky">
                  <button type="button" className="ea-pm-expand" aria-expanded={expanded} aria-label={`${expanded ? 'Tutup' : 'Buka'} task ${project.name}`}
                    disabled={!visibleTasks.length || filtered} onClick={() => toggleProject(project.id)}>{expanded ? '▾' : '▸'}</button>
                  <button className="ea-pm-item-name" type="button" onClick={showProject} title={project.name}>
                    <strong>{project.name} {project.source === 'independent' && <span className="ea-pm-project-badge">Di luar RKAT</span>}</strong><small>{projectDivision(project)} · {project.pic || unassigned} · {tasks.length} pekerjaan</small>
                  </button>
                </div>
                <TimelineBar name={project.name} dates={projectDates(project)} status="project" progress={progress} onClick={showProject} />
              </div>
              {expanded && parents.flatMap(parent => [parent, ...visibleTasks.filter(task => task.parentId === parent.id)]).map(task => {
                const showTask = () => openTask(project, task);
                return <div className="ea-pm-row ea-pm-task-row" key={task.id} data-child={!!task.parentId} data-selected={selectedRow?.taskId === task.id && selectedRow.projectId === project.id || undefined}>
                  <div className="ea-pm-sticky">
                    <span className="ea-pm-branch" aria-hidden="true">{task.parentId ? '↳' : '·'}</span>
                    <button className="ea-pm-item-name" type="button" onClick={showTask} title={task.name}>
                      <strong>{task.name}</strong><small>{task.division} · {task.pic || unassigned}</small>
                    </button>
                    <span className="ea-pm-status" data-status={task.status} title={taskStatuses[task.status]} aria-label={taskStatuses[task.status]} />
                  </div>
                  <TimelineBar name={task.name} dates={task} status={task.status} progress={task.progress} onClick={showTask} />
                </div>;
              })}
            </div>;
          })}
        </div>
      </div> : <p className="ea-pm-empty">{filtered ? 'Tidak ada proyek atau task yang cocok dengan filter.' : 'Belum ada proyek untuk tahun ini.'}</p>}
      {view === 'gantt' && <footer className="ea-pm-legend" aria-label="Legenda status">
        <span><i className="ea-pm-status" data-status="project" /> Proyek RKAT</span>
        {Object.entries(taskStatuses).map(([id, label]) => <span key={id}><i className="ea-pm-status" data-status={id} /> {label}</span>)}
      </footer>}
    </section>
    </div>
    {workspace && <ProjectWorkspace key={workspace.project.id} project={workspace.project} tasks={workspace.tasks} initialTab={openMeetingTab ? 'meeting' : undefined} onTabChange={() => setOpenMeetingTab(false)} onDock={onDock}
      actor={actor} approvalReady={approvalReady} onApproveAction={(meetingId, actionId) => onApproveAction(workspace.project.id, meetingId, actionId)}
      onAtlas={onAtlas}
      onEditProject={canEdit && workspace.project.source === 'independent' ? origin => setProjectEditor({ project:workspace.project, origin }) : undefined}
      data={workspaceByProject?.[workspace.project.id] ?? emptyProjectWorkspace}
      onUpdate={update => onWorkspaceChange(workspace.project.id, update)}
      onBack={() => onDock(() => setProjectId(null), 'back')} onProjection={() => onProjection(workspace.project.id)}
      selectedTaskId={selectedRow?.projectId === workspace.project.id ? selectedRow.taskId : undefined}
      onMoveTask={canEdit ? moveTask : undefined}
      onAddTask={canEdit ? addTask : undefined} onEditTask={task => openTask(workspace.project, task)} />}
    {active && drawer && <ProjectTaskDrawer key={drawer.task ? 'task' : 'project'} returnToParent={!!returnParent}
      project={active.project} tasks={active.tasks} task={drawer.task ? active.tasks.find(item => item.id === drawer.task?.id) ?? drawer.task : undefined}
      actor={actor} records={workspaceByProject?.[active.project.id]?.records ?? []} team={workspaceByProject?.[active.project.id]?.team}
      onUpdateRecord={record => onWorkspaceChange(active.project.id, previous => ({ ...previous, records: previous.records.map(item => item.id === record.id ? record : item) }))}
      onUpdateTask={(id, update) => onTasksChange(active.project.id, active.tasks.map(item => item.id === id ? update(item) : item))}
      fields={workspaceByProject?.[active.project.id]?.customFields ?? []}
      onFieldsChange={fields => onWorkspaceChange(active.project.id, previous => ({ ...previous, customFields: fields }))}
      people={people} divisions={divisions} onClose={() => setDrawer(null)}
      onAddSubtask={(parent, name) => onTasksChange(active.project.id, [...active.tasks.map(item => item.id === parent.id ? taskActivity(item, actor, `Menambahkan subtask: ${name}`) : item), taskActivity({ ...newProjectTask(active.project, parent), name }, actor, 'Subtask dibuat')])}
      onEditTask={task => { setSelectedRow({ projectId: active.project.id, taskId: task.id }); setDrawer({ projectId: active.project.id, task, fromParent: !!task.parentId && task.parentId === drawer.task?.id }); }}
      onSave={task => {
        const old = active.tasks.find(item => item.id === task.id);
        const updated = recordTaskChanges(old, task, actor);
        const tasks = old ? active.tasks.map(item => item.id === task.id ? updated : item) : [...active.tasks, updated];
        onTasksChange(active.project.id, tasks);
        setOpenProjects(previous => new Set([...previous, active.project.id]));
        setDrawer(returnParent ? { projectId: active.project.id, task: returnParent } : null);
      }}
      onDelete={id => {
        const removed = active.tasks.find(item => item.id === id);
        const remaining = removeProjectTask(active.tasks, id).map(item => removed?.parentId === item.id ? taskActivity(item, actor, `Menghapus subtask: ${removed.name}`) : item);
        onTasksChange(active.project.id, remaining);
        setDrawer(workspace || view === 'board' ? null : { projectId: active.project.id });
      }}
      onViewProject={workspace ? undefined : () => { setDrawer(null); onDock(() => { setOpenMeetingTab(false); setProjectId(active.project.id); }); }}
      onProjection={() => onProjection(active.project.id)} />}
    {projectEditor && <ActivityPlan userId={actor.id} year={year} entity="" activities={[]} kpis={kpis} legacyCount={0} standalone initialProject={projectEditor.project} origin={projectEditor.origin} onSave={onSaveIndependent} onDelete={() => {}} onDirty={() => {}} onFinish={() => setProjectEditor(null)} />}
  </section>;
}
