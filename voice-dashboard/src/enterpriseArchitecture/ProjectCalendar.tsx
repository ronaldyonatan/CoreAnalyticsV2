import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties } from 'react';
import { uid, type Activity } from './model';
import type { ProjectTask, TaskActor } from './projectTimeline';
import type { ProjectRecord, ProjectWorkspaceData } from './projectRecords';
import { documentLink } from './projectRecords';
import { ProjectRecordDialog, RecordForm } from './ProjectRecordList';
import './project-calendar.css';
import { readNavigation, writeNavigation } from '../navigationSession';

type Response = 'accepted' | 'tentative' | 'declined';
type Props = { year: number; actor: TaskActor; canEdit: boolean; projects: Activity[]; tasksByProject?: Record<string, ProjectTask[]>; workspaceByProject?: Record<string, ProjectWorkspaceData>; onWorkspaceChange: (id: string, update: (previous: ProjectWorkspaceData) => ProjectWorkspaceData) => void; openProject: (projectId: string, task?: ProjectTask) => void };
type Item = { key: string; date: string; label: string; detail: string; projectId: string; projectName?: string; room?: string; meetingUrl?: string; response?: Response; canRespond?: boolean; recordId?: string; task?: ProjectTask; type: 'meeting' | 'start' | 'due'; startTime?: string; endTime?: string; provisional?: boolean };
const responseLabels: Record<Response, string> = { accepted: 'Hadir', tentative: 'Mungkin', declined: 'Tidak hadir' };
const keyDate = (year: number, month: number, day: number) => `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const dateKey = (date: Date) => keyDate(date.getFullYear(), date.getMonth(), date.getDate());
const localDate = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const minutes = (time: string) => { const match = /^(\d{2}):(\d{2})$/.exec(time); if (!match) return -1; const hour = Number(match[1]), minute = Number(match[2]); return hour < 24 && minute < 60 ? hour * 60 + minute : -1; };
const clock = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
function slotTime(event: React.MouseEvent) {
  const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
  return clock(Math.min(1425, Math.max(0, Math.floor(y / 12) * 15)));
}
function positioned(items: Item[]) {
  const sorted = items.flatMap(item => { const start = minutes(item.startTime ?? ''), end = minutes(item.endTime ?? ''); return start >= 0 && end > start ? [{ item, start, end, lane: 0, lanes: 1 }] : []; }).sort((a, b) => a.start - b.start || a.end - b.end);
  let group: typeof sorted = [], ends: number[] = [], groupEnd = -1;
  const flush = () => { for (const event of group) event.lanes = ends.length; group = []; ends = []; groupEnd = -1; };
  for (const event of sorted) { if (event.start >= groupEnd && group.length) flush(); let lane = ends.findIndex(end => end <= event.start); if (lane < 0) lane = ends.length; ends[lane] = event.end; event.lane = lane; group.push(event); groupEnd = Math.max(groupEnd, event.end); }
  flush(); return sorted;
}

export function ProjectCalendar({ year, actor, canEdit, projects, tasksByProject, workspaceByProject, onWorkspaceChange, openProject }: Props) {
  const today = new Date();
  const [restored] = useState(() => readNavigation<{month?:number;scope?:'mine'|'all';view?:'month'|'week';day?:string;draft?:{date:string;time?:string;recordId?:string};draftProject?:string;full?:boolean}>(`ea-calendar:${year}`,actor.id));
  const [month, setMonth] = useState(() => Number.isInteger(restored?.month) && restored!.month! >= 0 && restored!.month! < 12 ? restored!.month! : today.getFullYear() === year ? today.getMonth() : 0);
  const [scope, setScope] = useState<'mine' | 'all'>(restored?.scope === 'all' ? 'all' : 'mine');
  const [view, setView] = useState<'month' | 'week'>(restored?.view === 'week' ? 'week' : 'month');
  const weekScroll = useRef<HTMLDivElement>(null);
  useEffect(() => { if (view === 'week' && weekScroll.current) weekScroll.current.scrollTop = 7 * 48; }, [view]);
  const [day, setDay] = useState(restored?.day ?? '');
  const [menu, setMenu] = useState<{ x: number; y: number; date: string; time?: string } | null>(null);
  const [itemMenu, setItemMenu] = useState<{ item: Item; x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{ date: string; time?: string; x?: number; y?: number; recordId?: string; provisionalId?: string } | null>(() => restored?.draft?.date && (!restored.draft.recordId || workspaceByProject?.[restored.draftProject ?? '']?.records.some(item => item.id === restored.draft?.recordId)) ? restored.draft : null);
  const [preview, setPreview] = useState<{ item: Item; x: number; y: number } | null>(null);
  const [provisional, setProvisional] = useState<Item[]>([]);
  useEffect(() => { if (!provisional.length) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn); }, [provisional.length]);
  const [draftProject, setDraftProject] = useState(restored?.draftProject ?? '');
  const [fullRecord, setFullRecord] = useState<ProjectRecord | null>(() => restored?.full && restored.draft?.recordId ? workspaceByProject?.[restored.draftProject ?? '']?.records.find(item => item.id === restored.draft?.recordId) ?? null : null);
  useEffect(() => { writeNavigation(`ea-calendar:${year}`,actor.id,{month,scope,view,day,draft:draft && !draft.provisionalId ? { date:draft.date,time:draft.time,recordId:draft.recordId } : null,draftProject,full:!!fullRecord && !!draft?.recordId}); },[year,actor.id,month,scope,view,day,draft,draftProject,fullRecord]);
  const [fullEditOrigin, setFullEditOrigin] = useState<DOMRect | null>(null);
  const [message, setMessage] = useState('');
  const dragging = useRef<{ item: Item; offset: number } | null>(null);
  const justDragged = useRef(false);
  const [calendarRoot, setCalendarRoot] = useState<HTMLElement | null>(null);
  const [resizing, setResizing] = useState<{ item: Item; startY: number; end: number; next: number } | null>(null);
  useEffect(() => {
    if (!resizing) return;
    const update = (event: PointerEvent) => { const start = minutes(resizing.item.startTime ?? ''); const next = Math.max(Math.min(1439, start + 15), Math.min(1439, resizing.end + Math.round((event.clientY - resizing.startY) / 12) * 15)); setResizing(current => current ? { ...current, next } : null); };
    const finish = (event: PointerEvent) => { const start = minutes(resizing.item.startTime ?? ''); const next = Math.max(Math.min(1439, start + 15), Math.min(1439, resizing.end + Math.round((event.clientY - resizing.startY) / 12) * 15)); if (next !== resizing.end) { if (resizing.item.provisional) setProvisional(previous => previous.map(item => item.key === resizing.item.key ? { ...item, endTime: clock(next) } : item)); else onWorkspaceChange(resizing.item.projectId, previous => ({ ...previous, records: previous.records.map(record => record.id === resizing.item.recordId && record.kind === 'meeting' && record.date === resizing.item.date && record.endTime === resizing.item.endTime ? { ...record, endTime: clock(next) } : record) })); } setResizing(null); justDragged.current = true; window.setTimeout(() => { justDragged.current = false; }, 300); };
    const cancel = () => setResizing(null);
    window.addEventListener('pointermove', update); window.addEventListener('pointerup', finish); window.addEventListener('pointercancel', cancel);
    return () => { window.removeEventListener('pointermove', update); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', cancel); };
  }, [resizing, onWorkspaceChange]);
  useEffect(() => {
    if (!menu && !itemMenu) return;
    const dismiss = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.ea-calendar-menu')) { setMenu(null); setItemMenu(null); } };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMenu(null); setItemMenu(null); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [menu, itemMenu]);
  const items = useMemo(() => {
    const found: Item[] = [];
    const sameName = (value?: string) => !!value?.trim() && value.trim().toLocaleLowerCase('id') === actor.name.trim().toLocaleLowerCase('id');
    for (const project of projects) {
      for (const task of tasksByProject?.[project.id] ?? []) {
        const mine = task.picUserId ? !!actor.id && task.picUserId === actor.id : sameName(task.pic);
        if (scope === 'mine' && !mine) continue;
        if (task.startDate) found.push({ key: `${project.id}-${task.id}-start`, date: task.startDate, label: task.name, detail: `Mulai · ${project.name}`, projectId: project.id, task, type: 'start' });
        if (task.endDate) found.push({ key: `${project.id}-${task.id}-due`, date: task.endDate, label: task.name, detail: `Tenggat · ${project.name}`, projectId: project.id, task, type: 'due' });
      }
      for (const meeting of workspaceByProject?.[project.id]?.records ?? []) {
        if (meeting.kind !== 'meeting' || !meeting.date) continue;
        const owner = meeting.ownerUserId ? !!actor.id && meeting.ownerUserId === actor.id : sameName(meeting.owner);
        const invited = meeting.invitees?.some(person => !!actor.id && person.id === actor.id);
        if (scope === 'mine' && !owner && !invited) continue;
        found.push({ key: `${project.id}-${meeting.id}`, date: meeting.date, label: meeting.title, detail: `Meeting${meeting.startTime ? ` · ${meeting.startTime}–${meeting.endTime} WIB` : ''}${meeting.room ? ` · ${meeting.room}` : ''} · ${project.name}`, projectId: project.id, projectName: project.name, room: meeting.room, meetingUrl: meeting.meetingUrl, response: actor.id ? meeting.responses?.[actor.id] : undefined, canRespond: !!actor.id && canEdit && !!(owner || invited), recordId: meeting.id, type: 'meeting', startTime: meeting.startTime, endTime: meeting.endTime });
      }
    }
    return [...found, ...provisional];
  }, [actor.id, actor.name, canEdit, projects, tasksByProject, workspaceByProject, scope, provisional]);
  const first = new Date(year, month, 1).getDay();
  const offset = (first + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const selected = day || keyDate(year, month, today.getFullYear() === year && today.getMonth() === month ? today.getDate() : 1);
  const dayItems = items.filter(item => item.date === selected);
  function move(delta: number) { setMonth(current => Math.max(0, Math.min(11, current + delta))); setDay(''); }
  const weekStart = localDate(selected); weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
  const weekDays = Array.from({ length: 7 }, (_, index) => { const date = new Date(weekStart); date.setDate(date.getDate() + index); return date; });
  function moveWeek(delta: number) { const date = localDate(selected); date.setDate(date.getDate() + delta * 7); if (date.getFullYear() !== year) date.setTime(new Date(year, delta < 0 ? 0 : 11, delta < 0 ? 1 : 31, 12).getTime()); setDay(dateKey(date)); setMonth(date.getMonth()); }
  const dateLabel = (date: Date) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  function editMeeting(item: Item, x: number, y: number) { if (item.provisional) { setDraftProject(''); setDraft({ date: item.date, time: item.startTime, provisionalId: item.key, x, y }); return; } if (!item.recordId) return; setDraftProject(item.projectId); setDraft({ date: item.date, recordId: item.recordId, x, y }); }
  function showMeeting(item: Item, x: number, y: number) { setItemMenu(null); if (item.provisional) { editMeeting(item, x, y); return; } setPreview({ item, x, y }); }
  function respond(item: Item, response: Response) { if (!item.canRespond || !actor.id || !item.recordId) return; const userId = actor.id; onWorkspaceChange(item.projectId, previous => ({ ...previous, records: previous.records.map(record => record.id === item.recordId && record.kind === 'meeting' ? { ...record, responses: { ...record.responses, [userId]: response } } : record) })); setItemMenu(null); setMessage('Respons sedang disimpan di CoreAnalytics.'); }
  function createPlaceholder(date: string, start: number) { const id = uid(); setProvisional(previous => [...previous, { key: id, date, label: 'Meeting baru', detail: 'Draft belum disimpan · klik untuk melengkapi', projectId: '', type: 'meeting', provisional: true, startTime: clock(start), endTime: clock(Math.min(1439, start + 60)) }]); setMessage(start + 60 >= 1440 ? 'Draft belum disimpan. Meeting lintas hari belum didukung; jam selesai dibatasi 23:59.' : 'Draft belum tersimpan. Klik blok meeting, pilih proyek, lalu simpan.'); }
  function book(date: string, time?: string, x?: number, y?: number) {
    if (!canEdit) return;
    setPreview(null);
    setMenu(null);
    setItemMenu(null);
    setDraftProject('');
    setDraft({ date, time, x, y });
  }
  function context(event: React.MouseEvent, date: string, time?: string) { if (!canEdit) return; event.preventDefault(); event.stopPropagation(); setPreview(null); setItemMenu(null); setMenu({ x: Math.max(0, Math.min(event.clientX, window.innerWidth - 220)), y: Math.max(0, Math.min(event.clientY, window.innerHeight - 168)), date, time }); }
  function meetingContext(event: React.MouseEvent, item: Item) { event.preventDefault(); event.stopPropagation(); setPreview(null); setMenu(null); setItemMenu({ item, x: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 370)) }); }
  function endDrag() { dragging.current = null; }
  function beginDrag(event: React.DragEvent<HTMLButtonElement>) {
    const item = items.find(row => row.key === event.currentTarget.dataset.itemKey);
    if (!item || item.type !== 'meeting' || (!item.recordId && !item.provisional)) {
      event.preventDefault();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    dragging.current = { item, offset: event.clientY - rect.top };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.recordId || item.key);
  }
  function drop(event: React.DragEvent, date: string, timed: boolean) {
    event.preventDefault(); const active = dragging.current; dragging.current = null; if (!active || (!active.item.recordId && !active.item.provisional)) return;
    const { item } = active; let startTime = item.startTime, endTime = item.endTime;
    if (timed) { const start = minutes(item.startTime ?? ''), end = minutes(item.endTime ?? ''); if (start < 0 || end <= start) { setMessage('Meeting tanpa jam harus dilengkapi melalui formulir terlebih dahulu.'); return; }
      const offsetMinutes = Math.round(active.offset / 48 * 60); const target = Math.max(0, Math.round(((event.clientY - event.currentTarget.getBoundingClientRect().top) / 48 * 60 - offsetMinutes) / 15) * 15); const finish = target + end - start;
      if (finish >= 1440) { setMessage('Meeting harus selesai sebelum tengah malam.'); return; } const fmt = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`; startTime = fmt(target); endTime = fmt(finish); }
    if (item.provisional) setProvisional(previous => previous.map(entry => entry.key === item.key ? { ...entry, date, startTime, endTime } : entry));
    else onWorkspaceChange(item.projectId, previous => ({ ...previous, records: previous.records.map(record => record.id === item.recordId && record.kind === 'meeting' ? { ...record, date, startTime, endTime } : record) }));
    justDragged.current = true; window.setTimeout(() => { justDragged.current = false; }, 300); setMessage(item.provisional ? 'Draft belum tersimpan. Klik blok meeting, pilih proyek, lalu simpan.' : 'Perubahan jadwal sedang disimpan.'); setDay(date);
  }
  const computed = calendarRoot && (menu || itemMenu || draft || preview) ? getComputedStyle(calendarRoot) : null;
  const portalStyle = Object.fromEntries(['--ea-bg', '--ea-ink', '--ea-accent', '--ea-panel', '--ea-line', '--ea-muted'].map(name => [name, computed?.getPropertyValue(name) || ''])) as CSSProperties;
  return <section ref={setCalendarRoot} className="ea-pm-board ea-work-calendar" aria-label="Kalender kerja">
    <header className="ea-calendar-heading"><div><h2>Kalender kerja</h2><p>Meeting, awal pekerjaan dan tenggat dari proyek RKAT {year}.</p></div><div className="ea-pm-scale"><button type="button" aria-pressed={scope === 'mine'} onClick={() => setScope('mine')}>Kalender saya</button><button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>Semua</button></div></header>
    <div className="ea-calendar-controls"><button type="button" disabled={!canEdit} onClick={() => book(selected)}>＋ Meeting baru</button><div className="ea-pm-scale" role="group" aria-label="Tampilan kalender"><button type="button" aria-pressed={view === 'month'} onClick={() => { setView('month'); setMonth(localDate(selected).getMonth()); }}>Bulan</button><button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Minggu</button></div>
    <div className="ea-calendar-toolbar"><button type="button" onClick={() => view === 'month' ? move(-1) : moveWeek(-1)} disabled={view === 'month' && month === 0} aria-label={view === 'month' ? 'Bulan sebelumnya' : 'Minggu sebelumnya'}>‹</button><strong>{view === 'month' ? new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(new Date(year, month, 1)) : `${dateLabel(weekDays[0])} – ${dateLabel(weekDays[6])}`}</strong><button type="button" onClick={() => view === 'month' ? move(1) : moveWeek(1)} disabled={view === 'month' && month === 11} aria-label={view === 'month' ? 'Bulan berikutnya' : 'Minggu berikutnya'}>›</button></div></div>
    {view === 'week' ? <div className="ea-week-scroll" ref={weekScroll}><div className="ea-week-grid"><div className="ea-week-corner">WIB</div>{weekDays.map(date => <div key={dateKey(date)} className="ea-week-heading"><span>{new Intl.DateTimeFormat('id-ID', { weekday: 'short' }).format(date)}</span><strong>{date.getDate()}</strong></div>)}<div className="ea-week-all-label">Sepanjang hari</div>{weekDays.map(date => <div key={dateKey(date)} className="ea-week-all"
      onContextMenu={event => { if (event.target === event.currentTarget) context(event, dateKey(date)); }}
      onDoubleClick={event => { if (event.target === event.currentTarget) book(dateKey(date), '09:00', event.clientX, event.clientY); }}>{items.filter(item => item.date === dateKey(date) && (item.type !== 'meeting' || minutes(item.startTime ?? '') < 0 || minutes(item.endTime ?? '') <= minutes(item.startTime ?? ''))).map(item => <button type="button" key={item.key} data-response={item.type === 'meeting' ? item.response || 'pending' : undefined} onContextMenu={click => { if (item.type === 'meeting') meetingContext(click, item); }} onClick={click => item.type === 'meeting' ? showMeeting(item, click.clientX, click.clientY) : openProject(item.projectId, item.task)} title={item.detail}>{item.label}</button>)}</div>)}<div className="ea-week-hours">{Array.from({ length: 24 }, (_, hour) => <div key={hour}>{String(hour).padStart(2, '0')}:00</div>)}</div>{weekDays.map(date => <div key={dateKey(date)} className="ea-week-column" data-date={dateKey(date)}
      onContextMenu={event => context(event, dateKey(date), slotTime(event))}
      onDoubleClick={event => { if (event.target === event.currentTarget) book(dateKey(date), slotTime(event), event.clientX, event.clientY); }}
      onDragOver={event => { if (dragging.current) event.preventDefault(); }} onDrop={event => drop(event, dateKey(date), true)}>{positioned(items.filter(item => item.date === dateKey(date) && item.type === 'meeting')).map(event => <button type="button" key={event.item.key} className="ea-week-event" data-response={event.item.response || 'pending'} data-provisional={event.item.provisional || undefined} data-compact={((resizing?.item.key === event.item.key ? resizing.next : event.end) - event.start) < 45 || undefined} draggable data-item-key={event.item.key} onDragStart={beginDrag} onDragEnd={endDrag} onContextMenu={click => meetingContext(click, event.item)} style={{ top: `${event.start / 60 * 48}px`, height: `${((resizing?.item.key === event.item.key ? resizing.next : event.end) - event.start) / 60 * 48}px`, left: `${event.lane / event.lanes * 100}%`, width: `${100 / event.lanes}%` }} title={`${event.item.label} · ${event.item.detail}`} onClick={click => { if (!justDragged.current) showMeeting(event.item, click.clientX, click.clientY); }}><span className="ea-week-event-content"><strong>{event.item.label}</strong><small className="ea-week-event-time">{event.item.startTime} – {resizing?.item.key === event.item.key ? clock(resizing.next) : event.item.endTime}</small>{((resizing?.item.key === event.item.key ? resizing.next : event.end) - event.start) >= 75 && <span className="ea-week-event-context">{event.item.provisional ? 'Draft meeting' : [event.item.projectName, event.item.room].filter(Boolean).join(' · ')}</span>}</span><span className="ea-week-resize" role="separator" aria-label="Tarik untuk mengubah jam selesai" onPointerDown={pointer => { pointer.preventDefault(); pointer.stopPropagation(); setResizing({ item: event.item, startY: pointer.clientY, end: event.end, next: event.end }); }} onClick={pointer => { pointer.preventDefault(); pointer.stopPropagation(); }} /></button>)}</div>)}</div></div> : <div className="ea-calendar-layout"><div className="ea-calendar-grid">{['Sen','Sel','Rab','Kam','Jum','Sab','Min'].map(label => <strong className="ea-calendar-weekday" key={label}>{label}</strong>)}{Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}{Array.from({ length: days }, (_, index) => { const date = keyDate(year, month, index + 1); const count = items.filter(item => item.date === date).length; return <button type="button" key={date} aria-pressed={selected === date} onContextMenu={event => context(event, date)} onDoubleClick={event => book(date, '09:00', event.clientX, event.clientY)} onDragOver={event => { if (dragging.current) event.preventDefault(); }} onDrop={event => drop(event, date, false)} onClick={() => setDay(date)}><span>{index + 1}</span>{count > 0 && <small>{count} agenda</small>}</button>; })}</div>
      <aside className="ea-calendar-day"><h3>{new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${selected}T00:00:00Z`))}</h3>{dayItems.length ? dayItems.map(item => <button type="button" key={item.key} className="ea-calendar-event" data-response={item.response || 'pending'} data-type={item.type} onContextMenu={click => { if (item.type === 'meeting') meetingContext(click, item); }} draggable={item.type === 'meeting'} data-item-key={item.key} onDragStart={beginDrag} onDragEnd={endDrag} onClick={click => { if (justDragged.current) return;
        if (item.type === 'meeting') showMeeting(item, click.clientX, click.clientY);
        else openProject(item.projectId, item.task); }}><strong>{item.label}</strong><small>{item.detail}</small></button>) : <p>Belum ada agenda pada tanggal ini.</p>}</aside></div>}
    {message && <p role="status" className="ea-calendar-note">{message}</p>}
    {menu && createPortal(<div className="ea-shell ea-calendar-portal" style={portalStyle}><div className="ea-calendar-menu" style={{ left: menu.x, top: menu.y }}><button type="button" onClick={() => book(menu.date, menu.time ?? '09:00', menu.x, menu.y)}>＋ Buat meeting di sini</button>
      <button type="button" onClick={() => { createPlaceholder(menu.date, menu.time ? minutes(menu.time) : 540); setMenu(null); }}>Buat blok sementara</button><button type="button" onClick={() => setMenu(null)}>Tutup</button></div></div>, document.body)}
    {itemMenu && createPortal(<div className="ea-shell ea-calendar-portal" style={portalStyle}><div className="ea-calendar-menu ea-calendar-item-menu" role="menu" style={{ left: itemMenu.x, top: itemMenu.y }}>
      <div className="ea-calendar-menu-title">{itemMenu.item.label}</div>
      <button type="button" role="menuitem" onClick={() => { const { item, x, y } = itemMenu; setItemMenu(null); showMeeting(item, x, y); }}>Lihat detail</button>
      <button type="button" role="menuitem" onClick={() => { const { item, x, y } = itemMenu; setItemMenu(null); editMeeting(item, x, y); }}>Edit meeting</button>
      {itemMenu.item.canRespond && <><div className="ea-calendar-menu-divider" /><div className="ea-calendar-menu-label">Respons undangan</div>{(Object.keys(responseLabels) as Response[]).map(response => <button key={response} type="button" role="menuitemradio" aria-checked={itemMenu.item.response === response} onClick={() => respond(itemMenu.item, response)}><span className={`ea-response-dot is-${response}`} />{responseLabels[response]}{itemMenu.item.response === response && ' ✓'}</button>)}</>}
      {documentLink(itemMenu.item.meetingUrl) && <><a role="menuitem" href={documentLink(itemMenu.item.meetingUrl)} target="_blank" rel="noopener noreferrer" onClick={() => setItemMenu(null)}>Join meeting ↗</a><button type="button" role="menuitem" onClick={() => { const url = documentLink(itemMenu.item.meetingUrl); setItemMenu(null); if (!navigator.clipboard?.writeText) { setMessage('Penyalinan link tidak tersedia di browser ini.'); return; } void navigator.clipboard.writeText(url).then(() => setMessage('Link meeting berhasil disalin.')).catch(() => setMessage('Link meeting tidak dapat disalin.')); }}>Salin link meeting</button></>}
      {itemMenu.item.projectId && <><div className="ea-calendar-menu-divider" /><button type="button" role="menuitem" onClick={() => { const item = itemMenu.item; setItemMenu(null); openProject(item.projectId); }}>Buka proyek</button></>}
    </div></div>, document.body)}
    {preview && createPortal(<div className="ea-shell ea-calendar-portal" style={portalStyle}>
      <div className="ea-calendar-preview-dismiss" onClick={() => setPreview(null)} />
      <section className="ea-calendar-preview" role="dialog" aria-label="Detail meeting" style={{ left: Math.max(8, Math.min(preview.x + 12, window.innerWidth - 368)), top: Math.max(8, Math.min(preview.y - 30, window.innerHeight - Math.min(window.innerHeight * .8, 490) - 8)) }}>
        <header><span>MEETING · {preview.item.projectName}</span><button type="button" aria-label="Tutup detail meeting" onClick={() => setPreview(null)}>×</button></header>
        <h3>{preview.item.label}</h3>
        <div className="ea-calendar-preview-info"><strong>{dateLabel(localDate(preview.item.date))}</strong><span>{preview.item.startTime && preview.item.endTime ? `${preview.item.startTime} – ${preview.item.endTime} WIB` : 'Waktu belum ditentukan'}</span>{preview.item.room && <span>⌖ {preview.item.room}</span>}</div>
        {documentLink(preview.item.meetingUrl) && <a className="ea-calendar-join" href={documentLink(preview.item.meetingUrl)} target="_blank" rel="noopener noreferrer"><span>◉ &nbsp;Join meeting<small>{new URL(documentLink(preview.item.meetingUrl)).hostname}</small></span><strong>Join ↗</strong></a>}
        {preview.item.canRespond && <div className="ea-calendar-response"><span>Respons Anda</span><div>{(Object.keys(responseLabels) as Response[]).map(response => <button key={response} type="button" data-response={response} aria-pressed={(items.find(item => item.key === preview.item.key)?.response ?? preview.item.response) === response} onClick={() => respond(preview.item, response)}>{responseLabels[response]}</button>)}</div></div>}
        {(() => { const meeting = workspaceByProject?.[preview.item.projectId]?.records.find(record => record.id === preview.item.recordId); return meeting?.invitees?.length ? <div className="ea-calendar-preview-participants"><strong>Peserta · {meeting.invitees.length}</strong><span>{meeting.invitees.map(person => `${person.name}${person.id && meeting.responses?.[person.id] ? ` · ${responseLabels[meeting.responses[person.id]]}` : ''}`).join('  •  ')}</span></div> : null; })()}
        <footer><button type="button" onClick={() => { const { item, x, y } = preview; setPreview(null); editMeeting(item, x, y); }}>Edit meeting</button></footer>
      </section></div>, document.body)}
    {draft && fullRecord && createPortal(<div className="ea-shell ea-calendar-portal" style={portalStyle}><ProjectRecordDialog initialDirty={!draft.recordId} origin={fullEditOrigin} kind="meeting" record={fullRecord} owner={actor.name} projectName={projects.find(project=>project.id===draftProject)?.name ?? ''} onCancel={()=>{setFullRecord(null);setDraft(null);}} onSave={record=>{onWorkspaceChange(draftProject,previous=>({...previous,records:draft.recordId?previous.records.map(item=>item.id===draft.recordId?record:item):[...previous.records,record]}));if(draft.provisionalId)setProvisional(previous=>previous.filter(item=>item.key!==draft.provisionalId));setFullRecord(null);setDraft(null);setMessage('Meeting sedang disimpan ke proyek.');}} /></div>,document.body)}
    {draft && !fullRecord && createPortal(<div className="ea-shell ea-calendar-portal" style={portalStyle}><section className="ea-calendar-dialog ea-calendar-floating" role="dialog" aria-label="Buat meeting" style={{ left: Math.max(8, Math.min(draft.x ?? window.innerWidth / 2, window.innerWidth - 490)), top: Math.max(8, Math.min(draft.y ?? 80, window.innerHeight - Math.min(window.innerHeight * .78, 700) - 8)) }}><header><h3>{draft.recordId ? 'Edit meeting' : 'Buat meeting'}</h3><button type="button" onClick={() => setDraft(null)} aria-label="Tutup">×</button></header><div className="ea-calendar-form-body"><label>Proyek terkait<select value={draftProject} disabled={!!draft.recordId} onChange={event => setDraftProject(event.target.value)}><option value="">Pilih proyek</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>{draft.time && minutes(draft.time) + 60 >= 1440 && <p>Meeting lintas hari belum didukung; jam selesai dibatasi 23:59.</p>}{projects.find(project => project.id === draftProject) ? <RecordForm key={draftProject} kind="meeting" record={draft.recordId ? workspaceByProject?.[draftProject]?.records.find(item => item.id === draft.recordId) : undefined} owner={actor.name} projectName={projects.find(project => project.id === draftProject)?.name ?? ''} initialDate={draft.date} initialStartTime={draft.time} initialEndTime={draft.provisionalId ? provisional.find(item => item.key === draft.provisionalId)?.endTime : draft.time ? clock(Math.min(1439, minutes(draft.time) + 60)) : undefined} compact onFullEdit={(record, origin) => { setFullEditOrigin(origin); setFullRecord(record); }} onCancel={() => setDraft(null)} onSave={record => { onWorkspaceChange(draftProject, previous => ({ ...previous, records: draft.recordId ? previous.records.map(item => item.id === draft.recordId ? record : item) : [...previous.records, record] })); if (draft.provisionalId) setProvisional(previous => previous.filter(item => item.key !== draft.provisionalId)); setDraft(null); setMessage('Meeting sedang disimpan ke proyek.'); }} /> : <p>Pilih proyek untuk mengisi detail meeting.</p>}{draft.provisionalId && <button type="button" onClick={() => { setProvisional(previous => previous.filter(item => item.key !== draft.provisionalId)); setDraft(null); }}>Hapus draft</button>}</div></section></div>, document.body)}
    {scope === 'mine' && <p className="ea-calendar-note">Menampilkan task yang ditugaskan kepada Anda serta meeting ketika Anda menjadi PIC atau peserta user CA. Catatan lama tanpa akun dicocokkan berdasarkan nama PIC.</p>}
  </section>;
}
