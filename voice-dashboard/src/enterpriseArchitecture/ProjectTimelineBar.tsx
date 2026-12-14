import type { CSSProperties } from 'react';
import { taskDateLabel, timelinePosition } from './projectTimeline';
import type { ProjectTask } from './projectTimeline';

export function TimelineBar({ name, dates, status, progress, onClick }: {
  name: string; dates: Pick<ProjectTask, 'startDate' | 'endDate'>;
  status: ProjectTask['status'] | 'project'; progress: number; onClick: () => void;
}) {
  const label = taskDateLabel(dates);
  if (!dates.startDate && !dates.endDate) return <div className="ea-pm-track"><button className="ea-pm-inline" type="button" onClick={onClick}>Belum dijadwalkan</button></div>;
  const left = timelinePosition(dates.startDate || dates.endDate);
  const width = timelinePosition(dates.endDate || dates.startDate, true) - left;
  return <div className="ea-pm-track">
    <button className="ea-pm-bar" data-status={status} type="button" title={`${name} · ${label} · ${progress}%`}
      aria-label={`Buka jadwal ${name}, ${label}, progres ${progress}%`}
      style={{ '--pm-start': `${left}%`, '--pm-length': `${width}%`, '--pm-progress': `${progress}%` } as CSSProperties}
      onClick={onClick}><span>{label}</span></button>
  </div>;
}
