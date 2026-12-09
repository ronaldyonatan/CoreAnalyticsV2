import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';

export type DockTransition = (action: () => void, direction?: 'forward' | 'back', scope?: 'page' | 'panel' | 'project-tab', origin?: Element, atlasTarget?: string) => void;
type Arrival = { id: number; direction: 1 | -1; scope: 'page' | 'panel' | 'project-tab'; origin?: DOMRect };
type NativeTransition = { ready: Promise<void>; finished: Promise<void>; skipTransition: () => void };
type TransitionDocument = Document & { startViewTransition?: (update: () => void) => NativeTransition };

function panels(main: HTMLElement, scope: Arrival['scope']) {
  if (scope === 'project-tab') {
    const content = main.querySelector<HTMLElement>('.ea-project-workspace > .ea-project-tab-content');
    return content ? [content] : [];
  }
  if (scope === 'panel') {
    const portfolio = main.querySelector<HTMLElement>('.ea-pm-portfolio:not([hidden])');
    const panel = main.querySelector<HTMLElement>('.ea-project-workspace') || portfolio?.querySelector<HTMLElement>('.ea-pm-gantt-board:not([hidden]), :scope > div:not([hidden]) > .ea-work-calendar');
    return panel ? [panel] : [];
  }
  const workspace = main.querySelector<HTMLElement>(':scope > .ea-workspace');
  return workspace ? [workspace] : Array.from(main.querySelectorAll<HTMLElement>(':scope > .ea-intro, :scope > .ea-atlas, :scope > .ea-atlas-footer'));
}

/** Only called by internal EA navigation; the EA/Lobby handoff remains independent. */
export function useEaDock(main: RefObject<HTMLElement | null>, enabled: boolean) {
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const active = useRef<Animation[]>([]);
  const native = useRef<NativeTransition | null>(null);
  const marked = useRef<(HTMLElement | SVGElement)[]>([]);
  const sequence = useRef(0);
  const cancel = useCallback(() => {
    sequence.current++;
    native.current?.skipTransition();
    native.current = null;
    marked.current.forEach(node => node.style.removeProperty('view-transition-name'));
    marked.current = [];
    delete document.documentElement.dataset.eaCarousel;
    delete document.documentElement.dataset.eaPopup;
    active.current.forEach(animation => animation.cancel());
    active.current = [];
  }, [main]);
  useEffect(() => cancel, [cancel]);
  useEffect(() => { if (!enabled) cancel(); }, [enabled, cancel]);

  const run: DockTransition = useCallback((action, direction = 'forward', scope = 'panel', origin, atlasTarget) => {
    cancel();
    const root = main.current;
    if (!enabled || !root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { action(); return; }
    const current = panels(root, scope);
    if (!current.length || current.some(node => typeof node.animate !== 'function')) { action(); return; }
    const id = sequence.current;
    const sign = direction === 'back' ? -1 : 1;
    const source = origin instanceof HTMLElement || origin instanceof SVGElement ? origin : undefined;
    const sourceRect = source?.getBoundingClientRect();
    const popup = !!(source && source.isConnected && sourceRect && sourceRect.width > 0 && sourceRect.height > 0);
    const returningToAtlas = scope === 'page' && !!atlasTarget && current.length === 1 && current[0].classList.contains('ea-workspace');
    root.dataset.eaDocking = 'true';
    const startViewTransition = (document as TransitionDocument).startViewTransition;
    if (startViewTransition) {
      const names = (nodes: HTMLElement[], prefix = 'ea-carousel') => nodes.forEach((node, index) => { node.style.setProperty('view-transition-name', `${prefix}-${index}`); marked.current.push(node); });
      const clear = (nodes: (HTMLElement | SVGElement)[]) => nodes.forEach(node => node.style.removeProperty('view-transition-name'));
      document.documentElement.dataset.eaCarousel = direction;
      if (returningToAtlas) {
        document.documentElement.dataset.eaPopup = 'back';
        current[0].style.setProperty('view-transition-name', 'ea-origin');
        marked.current.push(current[0]);
      } else if (popup && source) {
        document.documentElement.dataset.eaPopup = 'forward';
        names(current, 'ea-atlas');
        source.style.setProperty('view-transition-name', 'ea-origin');
        marked.current.push(source);
      } else names(current);
      let next: HTMLElement[] = [];
      try {
        const transition = startViewTransition.call(document, () => {
          if (sequence.current !== id) return;
          flushSync(action);
          next = panels(root, scope);
          if (returningToAtlas) {
            names(next, 'ea-atlas');
            const destination = Array.from(root.querySelectorAll<HTMLElement>('[data-ea-node]')).find(node => node.dataset.eaNode === atlasTarget)?.querySelector<SVGElement>('svg');
            if (destination) { destination.style.setProperty('view-transition-name', 'ea-origin'); marked.current.push(destination); }
          } else if (popup && next[0]) { next[0].style.setProperty('view-transition-name', 'ea-origin'); marked.current.push(next[0]); }
          else names(next);
        });
        native.current = transition;
        void transition.ready.then(() => { if (sequence.current === id) { clear(marked.current); marked.current = []; } }).catch(() => { if (sequence.current === id) { clear(marked.current); marked.current = []; } });
        void transition.finished.then(() => {
          if (sequence.current !== id) return;
          native.current = null;
          delete document.documentElement.dataset.eaCarousel;
          delete document.documentElement.dataset.eaPopup;
          clear(current); clear(next);
          window.dispatchEvent(new Event('ea-dock-finished'));
        }).catch(() => { if (sequence.current === id) { native.current = null; delete document.documentElement.dataset.eaCarousel; delete document.documentElement.dataset.eaPopup; clear(marked.current); marked.current = []; } });
        return;
      } catch {
        clear(marked.current); marked.current = [];
        delete document.documentElement.dataset.eaCarousel;
        delete document.documentElement.dataset.eaPopup;
      }
    }
    // Browsers without View Transitions receive a gentle entrance without an abrupt direction reversal.
    action();
    setArrival({ id, direction: sign, scope, origin: popup ? sourceRect : undefined });
  }, [cancel, enabled, main]);

  useLayoutEffect(() => {
    if (!arrival || arrival.id !== sequence.current) return;
    const root = main.current;
    if (!root || !enabled) { cancel(); return; }
    const next = panels(root, arrival.scope);
    // The old page can remain mounted when switching Gantt/Calendar; remove its exit effect.
    active.current.forEach(animation => animation.cancel());
    active.current = next.map(node => {
      const bounds = node.getBoundingClientRect();
      const source = arrival.origin;
      const first = source && bounds.width && bounds.height
        ? { transformOrigin: '0 0', transform: `translate(${source.left - bounds.left}px, ${source.top - bounds.top}px) scale(${source.width / bounds.width}, ${source.height / bounds.height})`, opacity: .65 }
        : { transform: `translate3d(${arrival.direction * 32}px,0,0)` };
      return node.animate([first, { transformOrigin: '0 0', transform: 'translate3d(0,0,0) scale(1)', opacity: 1 }], { duration: 820, easing: 'cubic-bezier(.42,0,.58,1)' });
    });
    void Promise.all(active.current.map(animation => animation.finished)).then(() => {
      if (sequence.current !== arrival.id) return;
      active.current = [];
      window.dispatchEvent(new Event('ea-dock-finished'));
    }).catch(() => {});
    return () => { active.current.forEach(animation => animation.cancel()); active.current = []; };
  }, [arrival, cancel, enabled, main]);

  return { run, cancel };
}
