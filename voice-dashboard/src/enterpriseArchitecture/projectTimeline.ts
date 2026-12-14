import type { CommentPart, TaskDetails } from './taskDetails';
import { months, organizationUnits, uid } from './model';
import type { Activity } from './model';

export const taskStatuses = {
  todo: 'Terencana',
  doing: 'Dalam proses',
  blocked: 'Terhambat',
  done: 'Selesai',
};

export function progressForStatus(status: keyof typeof taskStatuses, progress: number) {
  return status === 'done' ? 100 : Math.min(progress, 99);
}

export const taskPriorities = { none: 'Belum ditetapkan', urgent: 'Mendesak', high: 'Tinggi', normal: 'Normal', low: 'Rendah' } as const;

export type ProjectTask = TaskDetails & {
  id: string;
  parentId: string | null;
  name: string;
  description: string;
  pic: string;
  picUserId?: string;
  customValues?: Record<string, string | boolean>;
  division: string;
  startDate: string;
  endDate: string;
  status: keyof typeof taskStatuses;
  priority?: keyof typeof taskPriorities;
  progress: number;
  predecessorIds?: string[];
  comments?: TaskComment[];
  relatedTaskIds?: string[];
  relatedRecordIds?: string[];
  activityLog?: TaskActivity[];
};

export type TaskComment = { id: string; author: string; authorId?: string; at: string; text: string; parts?: CommentPart[] };
export type TaskActivity = { id: string; actor: string; actorId?: string; at: string; text: string };
export type TaskActor = { id?: string; name: string };

export function taskActivity(task: ProjectTask, actor: TaskActor, text: string): ProjectTask {
  return { ...task, activityLog: [...(task.activityLog ?? []), { id: uid(), actor: actor.name, actorId: actor.id, at: new Date().toISOString(), text }] };
}

export function recordTaskChanges(previous: ProjectTask | undefined, next: ProjectTask, actor: TaskActor): ProjectTask {
  if (!previous) return taskActivity(next, actor, 'Task dibuat');
  const fields: [keyof ProjectTask, string][] = [['name','Nama'], ['description','Rincian'], ['details','Rincian'], ['whiteboards','Whiteboard'], ['attachments','Lampiran'], ['pic','PIC'], ['division','Divisi'], ['startDate','Tanggal mulai'], ['endDate','Target selesai'], ['status','Status'], ['priority','Prioritas'], ['progress','Progres'], ['predecessorIds','Ketergantungan'], ['customValues','Custom fields']];
  const changed = fields.filter(([key]) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(next[key] ?? null)).map(([, label]) => label);
  return changed.length ? taskActivity(next, actor, `Memperbarui: ${[...new Set(changed)].join(', ')}`) : next;
}

export function dependencyOptions(tasks: ProjectTask[], task: ProjectTask) {
  return tasks.filter(other => other.id !== task.id && other.id !== task.parentId && other.parentId !== task.id);
}

export function projectTaskConflict(tasks: ProjectTask[], task: ProjectTask) {
  const options = new Map(dependencyOptions(tasks, task).map(other => [other.id, other]));
  for (const predecessorId of task.predecessorIds ?? []) {
    const predecessor = options.get(predecessorId);
    if (!predecessor) return 'Pilih task pendahulu dari proyek yang sama.';
    const pending = [predecessorId];
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop();
      if (!id || visited.has(id)) continue;
      if (id === task.id) return 'Hubungan task membentuk siklus. Pilih urutan yang lain.';
      visited.add(id);
      const other = tasks.find(item => item.id === id);
      pending.push(...(other?.predecessorIds ?? []));
    }
    if (task.startDate && predecessor.endDate && task.startDate <= predecessor.endDate) return `Mulai setelah ${predecessor.name} selesai (${taskDateLabel({ startDate: predecessor.endDate, endDate: predecessor.endDate })}).`;
  }
  const successor = tasks.find(other => other.predecessorIds?.includes(task.id) && other.startDate && task.endDate && other.startDate <= task.endDate);
  return successor ? `Jadwal selesai melewati waktu mulai ${successor.name}. Sesuaikan salah satu jadwal.` : '';
}

export function removeProjectTask(tasks: ProjectTask[], id: string): ProjectTask[] {
  const removed = new Set([id, ...tasks.filter(item => item.parentId === id).map(item => item.id)]);
  return tasks.filter(task => !removed.has(task.id)).map(task => task.predecessorIds?.some(value => removed.has(value))
    ? { ...task, predecessorIds: task.predecessorIds.filter(value => !removed.has(value)) }
    : task);
}

const dayMs = 86_400_000;
const dateLabel = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const dayOf = (date: string) => new Date(`${date}T00:00:00Z`);
const monthOf = (month: number) => Number.isInteger(month) && month >= 1 && month <= months.length;

export const yearStart = (year: number) => `${year}-01-01`;
export const yearEnd = (year: number) => `${year}-12-31`;
export const projectDivision = (activity: Activity) => activity.ownerDivision?.trim()
  || organizationUnits.find(unit => unit.id === activity.entity)?.name || 'Corporate';

export function isProjectDate(value: string, year: number) {
  const date = dayOf(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && date.getUTCFullYear() === year && isoDate(date) === value;
}

export function projectDates(activity: Activity) {
  const { year, from, to } = activity;
  const first = monthOf(from) ? from - 1 : 0;
  const last = monthOf(to) ? Math.max(first + 1, to) : 12;
  const startDate = activity.startDate && isProjectDate(activity.startDate, year)
    ? activity.startDate : isoDate(new Date(Date.UTC(year, first, 1)));
  const endDate = activity.endDate && isProjectDate(activity.endDate, year)
    ? activity.endDate : isoDate(new Date(Date.UTC(year, last, 0)));
  return { startDate, endDate: endDate < startDate ? startDate : endDate };
}

export function taskDateLabel({ startDate, endDate }: Pick<ProjectTask, 'startDate' | 'endDate'>) {
  if (!startDate && !endDate) return 'Belum dijadwalkan';
  if (!startDate) return `Target ${dateLabel.format(dayOf(endDate))}`;
  if (!endDate) return `Mulai ${dateLabel.format(dayOf(startDate))}`;
  const first = dateLabel.format(dayOf(startDate));
  return startDate === endDate ? first : `${first} – ${dateLabel.format(dayOf(endDate))}`;
}

export type TimelineScale = 'weeks' | 'months' | 'quarters';

function weekGrid(year: number) {
  const start = Date.UTC(year, 0, 1);
  const days = (Date.UTC(year + 1, 0, 1) - start) / dayMs;
  const offset = (new Date(start).getUTCDay() + 6) % 7;
  const count = Math.ceil((days + offset) / 7);
  // Each displayed column covers Monday to Sunday, clipped at the year's edges.
  const bounds = (index: number) => ({
    first: Math.max(0, index * 7 - offset),
    after: Math.min(days, (index + 1) * 7 - offset),
  });
  return { start, offset, count, bounds };
}

export function timelinePeriods(year: number, scale: TimelineScale) {
  if (scale === 'quarters') return ['Q1', 'Q2', 'Q3', 'Q4'];
  if (scale === 'months') return months;
  const grid = weekGrid(year);
  return Array.from({ length: grid.count }, (_, index) => {
    const { first, after } = grid.bounds(index);
    const from = new Date(grid.start + first * dayMs);
    const to = new Date(grid.start + (after - 1) * dayMs);
    if (after - first === 1) return dateLabel.format(from);
    const left = from.getUTCMonth() === to.getUTCMonth() ? from.getUTCDate() : dateLabel.format(from);
    return `${left}–${dateLabel.format(to)}`;
  });
}

export function timelinePosition(value: string, inclusiveEnd = false, scale: TimelineScale = 'months') {
  if (!value) return 0;
  const date = dayOf(value);
  if (scale === 'weeks') {
    const grid = weekGrid(date.getUTCFullYear());
    const day = (date.getTime() - grid.start) / dayMs;
    const index = Math.floor((day + grid.offset) / 7);
    const { first, after } = grid.bounds(index);
    const elapsed = day - first + (inclusiveEnd ? 1 : 0);
    return (index + elapsed / (after - first)) / grid.count * 100;
  }
  const month = date.getUTCMonth();
  const days = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  const elapsed = date.getUTCDate() - (inclusiveEnd ? 0 : 1);
  return (month + elapsed / days) / 12 * 100;
}

function projectTaskDefaults(activity: Activity) {
  return {
    name: '', description: '', pic: activity.pic.trim(),
    division: projectDivision(activity), ...projectDates(activity),
    status: 'todo' as const, progress: 0,
  };
}

export function newProjectTask(activity: Activity, parent?: ProjectTask) {
  return {
    ...projectTaskDefaults(activity), id: uid(), parentId: parent?.id ?? null,
    ...(parent && { pic: parent.pic, division: parent.division, startDate: parent.startDate, endDate: parent.endDate }),
  };
}

export function supportProjectTasks(activity: Activity): ProjectTask[] {
  const defaults = projectTaskDefaults(activity);
  return activity.roles.flatMap((role, index) => {
    if (!role.description.trim()) return [];
    const dueDate = role.dueDate && isProjectDate(role.dueDate, activity.year) ? role.dueDate : defaults.endDate;
    return [{ ...defaults, id: `${activity.id}-contribution-${index}`, parentId: null,
      name: role.description.trim(), division: role.department || defaults.division, pic: role.pic?.trim() || '',
      startDate: dueDate < defaults.startDate ? dueDate : defaults.startDate, endDate: dueDate }];
  });
}

const demoBreakdowns: Record<string, [string, string[]]> = {
  'rkat-it-2027-it-14': ['Siapkan ringkasan kinerja direksi', ['Sepakati definisi indikator bersama unit', 'Tinjau dashboard bersama direksi']],
  'demo-it-cora-2027': ['Uji briefing eksekutif CoRa', ['Pilih dashboard untuk pilot', 'Uji penyusunan briefing dan ukur waktunya']],
  'demo-marketing-campaign-2027': ['Siapkan kampanye mitra korporat', ['Petakan calon mitra', 'Susun materi dan rencana penayangan']],
};

export function exampleProjectTasks(activity: Activity): ProjectTask[] {
  const breakdown = demoBreakdowns[activity.id];
  if (!breakdown && !/^rkat-it-2027-it-(?:0[1-9]|1[0-5])$/.test(activity.id)) return [];
  const defaults = projectTaskDefaults(activity);
  const roles = activity.roles.filter(role => role.description.trim());
  const contributions = roles.map((role, index): ProjectTask => ({
    ...defaults, id: `${activity.id}-contribution-${index}`, parentId: null,
    name: role.description.trim(), division: role.department, pic: role.pic.trim(),
    endDate: role.dueDate && role.dueDate >= defaults.startDate && isProjectDate(role.dueDate, activity.year)
      ? role.dueDate : defaults.endDate,
  }));
  if (!breakdown) return contributions;

  const [name, subtasks] = breakdown;
  const first = dayOf(defaults.startDate).getTime();
  const days = Math.round((dayOf(defaults.endDate).getTime() - first) / dayMs);
  const splitOffset = Math.floor(days / 6);
  const split = isoDate(new Date(first + splitOffset * dayMs));
  const end = isoDate(new Date(first + Math.floor(days / 3) * dayMs));
  const next = isoDate(new Date(first + (splitOffset + 1) * dayMs));
  const parent: ProjectTask = {
    ...defaults, id: `${activity.id}-example`, parentId: null, name, endDate: end,
  };
  return [
    parent,
    ...subtasks.map((title, index) => ({
      ...parent, id: `${parent.id}-${index}`, parentId: parent.id, name: title,
      startDate: index === 0 ? parent.startDate : next <= end ? next : split,
      endDate: index === 0 ? split : end,
      predecessorIds: index > 0 && next <= end ? [`${parent.id}-0`] : [],
    })),
    ...contributions,
  ];
}
