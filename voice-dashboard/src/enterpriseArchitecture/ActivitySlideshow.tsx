import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { legacyHtml, narrativeSlides, safeHtml } from './activityNarrative';
import type { Activity } from './model';
import './activity-narrative-layouts.css';
import './activity-slideshow.css';

type Props = {
  year: number;
  activities: Activity[];
  onClose: () => void;
};

function buildPresentation(activities: Activity[]) {
  const slides: { html: string; activityId: string; title: string; number: number; total: number }[] = [];
  const sections: { id: string; title: string; start: number }[] = [];
  const preview = document.createElement('template');

  for (const activity of activities) {
    const description = safeHtml(activity.notesHtml || legacyHtml(activity.notes));
    const content = narrativeSlides(description).filter(html => {
      preview.innerHTML = html;
      return Boolean(preview.content.textContent?.trim() || preview.content.querySelector('img,[data-layout="briefing-orb"]'));
    });
    if (content.length === 0) continue;

    sections.push({ id: activity.id, title: activity.name, start: slides.length });
    content.forEach((html, index) => {
      slides.push({ html, activityId: activity.id, title: activity.name, number: index + 1, total: content.length });
    });
  }

  return { slides, sections };
}

export function ActivitySlideshow({ year, activities, onClose }: Props) {
  const { slides, sections } = useMemo(() => buildPresentation(activities), [activities]);
  const [position, setPosition] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const slide = slides[position];

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    element?.focus();
    return () => element?.close();
  }, []);
  useEffect(() => { sheet.current?.scrollTo(0, 0); }, [position]);

  const go = (index: number) => setPosition(Math.max(0, Math.min(index, slides.length - 1)));
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const handleKey = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    if (!slide || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    if (event.target instanceof HTMLElement && event.target.closest('select, input, textarea, a')) return;
    if (event.key === ' ' && event.target instanceof HTMLButtonElement) return;
    switch (event.key) {
      case ' ': case 'ArrowRight': case 'PageDown': go(position + 1); break;
      case 'ArrowLeft': case 'PageUp': go(position - 1); break;
      case 'Home': go(0); break;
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
        {slide ? (
          <section ref={sheet} className="ea-narrative-slide ea-rkat-slideshow-slide" aria-label={slide.title} tabIndex={0}>
            <div className="ea-narrative-document" dangerouslySetInnerHTML={{ __html: slide.html }} />
          </section>
        ) : <p>Belum ada deskripsi aktivitas untuk dipresentasikan.</p>}
      </div>
      {slide && (
        <footer className="ea-rkat-slideshow-bar ea-rkat-slideshow-controls">
          <label>
            <span>Aktivitas</span>
            <select
              value={slide.activityId}
              onChange={event => go(sections.find(section => section.id === event.target.value)?.start ?? 0)}
            >
              {sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
            </select>
          </label>
          <p aria-live="polite">Slide {position + 1} / {slides.length}<span>Aktivitas ini {slide.number} / {slide.total}</span></p>
          <div className="ea-rkat-slideshow-navigation">
            <button type="button" disabled={position === 0} onClick={() => go(position - 1)}>← Sebelumnya</button>
            <button type="button" disabled={position === slides.length - 1} onClick={() => go(position + 1)}>Berikutnya →</button>
          </div>
        </footer>
      )}
    </dialog>
  );
}
