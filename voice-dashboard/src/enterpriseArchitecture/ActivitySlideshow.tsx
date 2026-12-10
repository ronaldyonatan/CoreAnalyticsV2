import { useEaDialogMotion } from './useEaDialogMotion';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { legacyHtml, narrativeSlides, safeHtml } from './activityNarrative';
import type { Activity } from './model';
import './activity-narrative-layouts.css';
import './activity-slideshow.css';

type Props = {
  year: number;
  division: string;
  activities: Activity[];
  origin?: RefObject<DOMRect | null>;
  onClose: () => void;
};

function buildPresentation(activities: Activity[]) {
  const slides: { html: string; activityId: string; title: string; number: number; total: number; activity?: Activity }[] = [];
  const sections: { id: string; title: string; start: number }[] = [];
  const preview = document.createElement('template');

  for (const activity of activities) {
    const description = safeHtml(activity.notesHtml || legacyHtml(activity.notes));
    const content = narrativeSlides(description).filter(html => {
      preview.innerHTML = html;
      return Boolean(preview.content.textContent?.trim() || preview.content.querySelector('img,[data-layout="briefing-orb"]'));
    });
    sections.push({ id: activity.id, title: activity.name, start: slides.length });
    slides.push({ html: '', activityId: activity.id, title: activity.name, number: 1, total: content.length + 1, activity });
    content.forEach((html, index) => {
      slides.push({ html, activityId: activity.id, title: activity.name, number: index + 2, total: content.length + 1 });
    });
  }

  return { slides, sections };
}

export function ActivitySlideshow({ year, division, activities, origin, onClose }: Props) {
  const { slides, sections } = useMemo(() => buildPresentation(activities), [activities]);
  const [position, setPosition] = useState(-1);
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const slide = slides[position];

  const animateClose = useEaDialogMotion(dialog, true, origin);
  useEffect(() => { sheet.current?.scrollTo(0, 0); }, [position]);

  const go = (index: number) => setPosition(Math.max(-1, Math.min(index, slides.length - 1)));
  const close = () => animateClose(onClose);
  const handleKey = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    if (event.target instanceof HTMLElement && event.target.closest('select, input, textarea, a')) return;
    if (event.key === ' ' && event.target instanceof HTMLButtonElement) return;
    switch (event.key) {
      case ' ': case 'ArrowRight': case 'PageDown': go(position + 1); break;
      case 'ArrowLeft': case 'PageUp': go(position - 1); break;
      case 'Home': go(-1); break;
      case 'End': go(slides.length - 1); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <dialog
      ref={dialog}
      className="ea-rkat-slideshow"
      aria-labelledby="ea-rkat-slideshow-title"
      onKeyDown={handleKey}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
    >
      <header className="ea-rkat-slideshow-bar">
        <div>
          <h2 id="ea-rkat-slideshow-title">Presentasi Activity Plan · {year}</h2>
          <p>{sections.length} aktivitas</p>
        </div>
        <button type="button" onClick={close}>Tutup presentasi <span aria-hidden="true">×</span></button>
      </header>
      <div className="ea-rkat-slideshow-stage ea-narrative-workspace">
        {position === -1 ? <section className="ea-rkat-cover" aria-label={`Activity Plan ${division}`}><div className="ea-rkat-cover-copy"><span className="ea-rkat-cover-eyebrow">COREANALYTICS <b>／</b> ANNUAL RKAT {year}</span><h2>Rencana<br /><em>Kegiatan</em></h2><p>Activity Plan · {division}</p><div className="ea-rkat-cover-meta"><span><strong>{String(sections.length).padStart(2, '0')}</strong> aktivitas</span><span><strong>{year}</strong> tahun perencanaan</span></div></div><div className="ea-rkat-cover-graphic" aria-hidden="true"><div className="ea-rkat-cover-orbit"><span>ANNUAL RKAT</span><i>✦</i><b>RENCANA<br />KEGIATAN</b><small>COREANALYTICS · {year}</small></div><div className="ea-rkat-cover-index">01 <span>／</span> OVERVIEW</div></div></section> : slide?.activity ? <section className="ea-rkat-cover ea-rkat-project-cover" aria-label={`Proyek ${slide.title}`}><div className="ea-rkat-cover-copy"><span className="ea-rkat-cover-eyebrow">ACTIVITY PLAN <b>／</b> {division} · {year}</span><h2>{slide.title}</h2><p>Rencana proyek dan langkah pelaksanaan</p><div className="ea-rkat-cover-meta"><span><small>PENANGGUNG JAWAB</small><strong>{slide.activity.pic || 'Belum ditentukan'}</strong></span><span><small>PERIODE</small><strong>{slide.activity.startDate && slide.activity.endDate ? `${slide.activity.startDate} — ${slide.activity.endDate}` : `${year}`}</strong></span></div></div><div className="ea-rkat-cover-graphic" aria-hidden="true"><div className="ea-rkat-cover-orbit"><span>ACTIVITY PLAN</span><i>✦</i><b>RENCANA<br />PROYEK</b><small>COREANALYTICS · {year}</small></div><div className="ea-rkat-cover-index">{String(sections.findIndex(section => section.id === slide.activityId) + 1).padStart(2, '0')} <span>／</span> PROJECT</div></div></section> : slide ? (
          <section ref={sheet} className="ea-narrative-slide ea-rkat-slideshow-slide" aria-label={slide.title} tabIndex={0}>
            <div className="ea-narrative-document" dangerouslySetInnerHTML={{ __html: slide.html }} />
          </section>
        ) : <p>Belum ada deskripsi aktivitas untuk dipresentasikan.</p>}
      </div>
      {slides.length > 0 && (
        <footer className="ea-rkat-slideshow-bar ea-rkat-slideshow-controls">
          <label>
            <span>Aktivitas</span>
            <select
              value={slide?.activityId ?? ''}
              onChange={event => go(event.target.value ? sections.find(section => section.id === event.target.value)?.start ?? 0 : -1)}
            >
              <option value="">Halaman utama</option>{sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
            </select>
          </label>
          <p aria-live="polite">Slide {position + 2} / {slides.length + 1}{slide && <span>Aktivitas ini {slide.number} / {slide.total}</span>}</p>
          <div className="ea-rkat-slideshow-navigation">
            <button type="button" disabled={position === -1} onClick={() => go(position - 1)}>← Sebelumnya</button>
            <button type="button" disabled={position === slides.length - 1} onClick={() => go(position + 1)}>Berikutnya →</button>
          </div>
        </footer>
      )}
    </dialog>
  );
}
