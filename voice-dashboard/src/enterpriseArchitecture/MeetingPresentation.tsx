import { ptAllowed } from '../marketing/organizationTransport';
import {LinkedPresentation} from '../presentation/PresentationDesigner';
import {enabled as decksEnabled} from '../presentation/decks';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { legacyHtml, narrativeSlides, safeHtml } from './activityNarrative';
import { useEaDialogMotion } from './useEaDialogMotion';
import type { ProjectRecord } from './projectRecords';
import { projectRecordDate } from './projectRecords';
import './activity-slideshow.css';

export function MeetingPresentation({ meeting, projectName, onClose }: { meeting: ProjectRecord; projectName: string; onClose: () => void }) {
  if(decksEnabled && ptAllowed('Meeting Presentation') && meeting.presentationDeck) return <LinkedPresentation link={meeting.presentationDeck} meeting={meeting.id} close={onClose}/>;
  return <NarrativePresentation meeting={meeting} projectName={projectName} onClose={onClose}/>;
}

function NarrativePresentation({meeting,projectName,onClose}:Parameters<typeof MeetingPresentation>[0]){
  const slides = useMemo(() => narrativeSlides(safeHtml(meeting.presentationHtml || legacyHtml(meeting.presentationText || ''))), [meeting.presentationHtml, meeting.presentationText]);
  const [index, setIndex] = useState(-1);
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const openedFullscreen = useRef(false);
  const animateClose = useEaDialogMotion(dialog, true);
  useEffect(() => { sheet.current?.scrollTo(0, 0); }, [index]);
  const close = () => animateClose(() => { if (openedFullscreen.current && document.fullscreenElement) void document.exitFullscreen(); onClose(); });
  const go = (next: number) => setIndex(Math.max(-1, Math.min(next, slides.length - 1)));
  const key = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,a'))) return;
    if (event.key === ' ' && event.target instanceof HTMLButtonElement) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') go(index + 1);
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') go(index - 1);
    else if (event.key === 'Home') go(-1);
    else if (event.key === 'End') go(slides.length - 1);
    else return;
    event.preventDefault();
  };
  const fullScreen = () => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().then(() => { openedFullscreen.current = true; }).catch(() => {});
  };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(meeting.date) && !Number.isNaN(Date.parse(`${meeting.date}T00:00:00Z`)) ? projectRecordDate(meeting.date) : 'Tanggal belum ditentukan';
  const time = meeting.startTime && meeting.endTime ? `${meeting.startTime}–${meeting.endTime} WIB` : 'Waktu belum ditentukan';
  return <dialog ref={dialog} className="ea-rkat-slideshow" aria-label={`Presentasi ${meeting.title}`} onKeyDown={key} onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <header className="ea-rkat-slideshow-bar"><div><h2>{meeting.title}</h2><p>{projectName} · Materi meeting</p></div><div className="ea-meeting-presentation-controls"><button type="button" onClick={fullScreen}>⛶ Layar penuh</button><button type="button" onClick={close}>Tutup presentasi ×</button></div></header>
    <div className="ea-rkat-slideshow-stage ea-narrative-workspace">{index === -1 ? <section className="ea-rkat-cover ea-rkat-project-cover" aria-label="Halaman judul meeting"><div className="ea-rkat-cover-copy"><span className="ea-rkat-cover-eyebrow">MEETING <b>／</b> {projectName}</span><h2>{meeting.title || 'Meeting proyek'}</h2><p>Materi presentasi</p><div className="ea-rkat-cover-meta"><span><small>TANGGAL &amp; WAKTU</small><strong>{date}</strong><span>{time}</span></span><span><small>PIC</small><strong>{meeting.owner || 'Belum ditentukan'}</strong></span><span><small>RUANG</small><strong>{meeting.room || 'Belum ditentukan'}</strong></span></div></div><div className="ea-rkat-cover-graphic" aria-hidden="true"><div className="ea-rkat-cover-orbit"><span>COREANALYTICS</span><i>✦</i><b>MEETING<br />MATERIAL</b><small>{projectName}</small></div></div></section> : <section ref={sheet} className="ea-narrative-slide ea-rkat-slideshow-slide" aria-label={`Slide ${index + 2}`} tabIndex={0}><div className="ea-narrative-document" dangerouslySetInnerHTML={{ __html: slides[index] ?? '' }} /></section>}</div>
    <footer className="ea-rkat-slideshow-bar ea-rkat-slideshow-controls"><p aria-live="polite">Slide {index + 2} / {slides.length + 1}</p><div className="ea-rkat-slideshow-navigation"><button type="button" disabled={index === -1} onClick={() => go(index - 1)}>← Sebelumnya</button><button type="button" disabled={index >= slides.length - 1} onClick={() => go(index + 1)}>Berikutnya →</button></div></footer>
  </dialog>;
}
