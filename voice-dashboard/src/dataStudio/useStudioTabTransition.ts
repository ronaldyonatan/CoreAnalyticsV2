import { useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import './studio-tab-transition.css';

type ViewTransition = { ready: Promise<void>; finished: Promise<void>; skipTransition: () => void };
type TransitionDocument = Document & { startViewTransition?: (update: () => void) => ViewTransition };

/** Animate only the tab's content; keep the surrounding workspace and navigation still. */
export function useStudioTabTransition() {
  const contentRef = useRef<HTMLDivElement>(null);
  const active = useRef<ViewTransition | null>(null);
  const sequence = useRef(0);
  useEffect(() => () => {
    if (!active.current) return;
    sequence.current++;
    active.current.skipTransition();
    contentRef.current?.style.removeProperty('view-transition-name');
    delete document.documentElement.dataset.studioTabTransition;
  }, []);
  const transition = useCallback((change: () => void, direction: 'forward' | 'back' = 'forward') => {
    const node = contentRef.current;
    const start = (document as TransitionDocument).startViewTransition;
    if (!node || document.documentElement.dataset.performance === 'static' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return; }
    active.current?.skipTransition();
    const id = ++sequence.current;
    if (start) {
      node.style.setProperty('view-transition-name', 'studio-tab-content');
      document.documentElement.dataset.studioTabTransition = direction;
      try {
        const animation = start.call(document, () => flushSync(change));
        active.current = animation;
        void animation.ready.catch(() => {}).finally(() => { if (id === sequence.current) node.style.removeProperty('view-transition-name'); });
        void animation.finished.catch(() => {}).finally(() => {
          if (id !== sequence.current) return;
          node.style.removeProperty('view-transition-name');
          delete document.documentElement.dataset.studioTabTransition;
          active.current = null;
        });
        return;
      } catch {
        node.style.removeProperty('view-transition-name');
        delete document.documentElement.dataset.studioTabTransition;
      }
    }
    flushSync(change);
    contentRef.current?.animate?.([{ transform: `translateX(${direction === 'forward' ? '32px' : '-32px'})` }, { transform: 'translateX(0)' }], { duration: 550, easing: 'cubic-bezier(.35,0,.2,1)' });
  }, []);
  return { contentRef, transition };
}
