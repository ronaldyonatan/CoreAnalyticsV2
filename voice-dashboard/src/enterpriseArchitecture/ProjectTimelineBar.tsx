import type { CSSProperties } from 'react';
import { taskDateLabel, timelinePosition } from './projectTimeline';
import type { ProjectTask, TimelineScale } from './projectTimeline';

export function TimelineScalePicker({ scale, onScale }: { scale: TimelineScale; onScale: (scale: TimelineScale) => void }) {
  return <div className="ea-pm-scale" role="group" aria-label="Skala timeline">
    <button type="button" aria-pressed={scale === 'weeks'} onClick={() => onScale('weeks')}>Minggu</button>
    <button type="button" aria-pressed={scale === 'months'} onClick={() => onScale('months')}>Bulan</button>
    <button type="button" aria-pressed={scale === 'quarters'} onClick={() => onScale('quarters')}>Kuartal</button>
  </div>;
}

export function TimelineBar({ name, dates, status, progress, onClick, scale }: {
  scale: TimelineScale;
  name: string; dates: Pick<ProjectTask, 'startDate' | 'endDate'>;
  status: ProjectTask['status'] | 'project'; progress: number; onClick: () => void;
}) {
  const label = taskDateLabel(dates);
  if (!dates.startDate && !dates.endDate) return <div className="ea-pm-track"><button className="ea-pm-inline" type="button" onClick={onClick}>Belum dijadwalkan</button></div>;
  const left = timelinePosition(dates.startDate || dates.endDate, false, scale);
  const width = timelinePosition(dates.endDate || dates.startDate, true, scale) - left;
  return <div className="ea-pm-track">
    <button className="ea-pm-bar" data-status={status} type="button" title={`${name} · ${label} · ${progress}%`}
      aria-label={`Buka jadwal ${name}, ${label}, progres ${progress}%`}
      style={{ '--pm-start': `${left}%`, '--pm-length': `${width}%`, '--pm-progress': `${progress}%` } as CSSProperties}
      onClick={onClick}><span>{label}</span></button>
  </div>;
}
