import type { ProjectTask } from './projectTimeline';

const divisionLabel = (task: ProjectTask) => task.division?.trim() || 'Tanpa divisi';
const divisionKey = (task: ProjectTask) => divisionLabel(task).toLocaleLowerCase('id');

export function taskDivisionFilter(tasks: ProjectTask[], selected: string | null) {
  const divisions = new Map<string, string>();
  const children = new Map<string, ProjectTask[]>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  const roots: ProjectTask[] = [];
  for (const task of tasks) {
    const key = divisionKey(task);
    if (!divisions.has(key)) divisions.set(key, divisionLabel(task));
    if (task.parentId && byId.has(task.parentId)) {
      const group = children.get(task.parentId) ?? [];
      group.push(task);
      children.set(task.parentId, group);
    } else roots.push(task);
  }
  // Match after grouping so a subtask can still appear without its parent.
  const active = selected !== null && divisions.has(selected) ? selected : null;
  const ordered = roots.flatMap(task => [task, ...(children.get(task.id) ?? [])])
    .filter(task => active === null || divisionKey(task) === active);
  const options = [...divisions].sort((a, b) => a[1].localeCompare(b[1], 'id'));
  return { active, options, ordered, byId };
}
