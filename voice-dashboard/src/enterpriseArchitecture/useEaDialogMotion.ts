import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** Animate only dialogs inside EA; lobby handoff and page navigation are separate. */
export function useEaDialogMotion(dialog: RefObject<HTMLDialogElement | null>, active: boolean, origin?: RefObject<DOMRect | null>) {
  const bounds = useRef<DOMRect | null>(null);
  const source = useRef<DOMRect | null>(null);
  const animations = useRef<Animation[]>([]);
  const closing = useRef(false);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!active || !el || el.open) return;
    closing.current = false;
    const focused = document.activeElement;
    source.current = origin?.current ?? (focused instanceof HTMLElement && focused !== document.body ? focused.getBoundingClientRect() : null);
    el.showModal();
    bounds.current = el.getBoundingClientRect();
    const from = source.current, to = bounds.current;
    if (el.closest<HTMLElement>('.ea-shell')?.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const start = from && from.width && from.height && to.width && to.height
      ? `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`
      : 'scale(.96)';
    const target = getComputedStyle(el, '::backdrop');
    const timing: KeyframeAnimationOptions = { duration: 467, easing: 'cubic-bezier(.22,.72,.2,1)', fill: 'both' };
    animations.current = [el.animate([{ transformOrigin:'0 0', transform:start, opacity:.55 }, { transformOrigin:'0 0', transform:'translate(0,0) scale(1)', opacity:1 }], timing),
      el.animate([{ backgroundColor:'rgba(0,0,0,0)', backdropFilter:'blur(0px)' }, { backgroundColor:target.backgroundColor, backdropFilter:target.backdropFilter }], { ...timing, pseudoElement:'::backdrop' })];
  }, [active, dialog, origin]);

  return useCallback((done: () => void) => {
    const el = dialog.current;
    if (closing.current) return;
    closing.current = true;
    const finish = () => { closing.current = false; done(); };
    if (!el || !el.open || el.closest<HTMLElement>('.ea-shell')?.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const panel = getComputedStyle(el), backdrop = getComputedStyle(el, '::backdrop');
    const start = { transform:panel.transform, opacity:panel.opacity };
    const backdropStart = { backgroundColor:backdrop.backgroundColor, backdropFilter:backdrop.backdropFilter };
    const from = source.current, to = bounds.current;
    const end = from && to && from.width && from.height && to.width && to.height
      ? `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` : 'scale(.96)';
    animations.current.forEach(animation => animation.cancel());
    const timing: KeyframeAnimationOptions = { duration: 320, easing: 'cubic-bezier(.4,0,.78,.28)', fill:'both' };
    const moving = el.animate([{ ...start, transformOrigin:'0 0' }, { transformOrigin:'0 0', transform:end, opacity:.55 }], timing);
    const dim = el.animate([backdropStart, { backgroundColor:'rgba(0,0,0,0)', backdropFilter:'blur(0px)' }], { ...timing, pseudoElement:'::backdrop' });
    animations.current = [moving, dim];
    void moving.finished.then(finish, finish);
  }, [dialog]);
}
