import {useCallback, useEffect, useState} from 'react';
import {useTheme} from '../theme/ThemeContext';
import {planetScenes} from '../theme/planetScenes';
import type {CoreThemeId} from '../theme/themes';

// Some themed spheres do not scale with their responsive wrapper. Measure the
// visible sphere so the transition matches what the user sees.
export function orbTravelGeometry(source: HTMLElement, target: HTMLElement, themeId: CoreThemeId) {
  const wrapper = source.getBoundingClientRect();
  const visibleSphere = themeId === 'aurora' ? '.aurora-orb-shell' : planetScenes[themeId] ? '.login-solaris-core-shell' : null;
  const from = visibleSphere ? source.querySelector<HTMLElement>(visibleSphere)?.getBoundingClientRect() || wrapper : wrapper;
  const to = visibleSphere ? target.querySelector<HTMLElement>(visibleSphere)?.getBoundingClientRect() || target.getBoundingClientRect() : target.getBoundingClientRect();
  if (!wrapper.width || !from.width || !from.height || !to.width || !to.height) return null;
  const scale = to.width / from.width;
  // Viewport rectangles include the presentation zoom. Keyframe offsets use local CSS pixels.
  const zoom = source.currentCSSZoom || Number(getComputedStyle(source.closest('.studio-content, .ea-main') ?? source).zoom) || 1;
  const wrapperX = wrapper.left + wrapper.width / 2, wrapperY = wrapper.top + wrapper.height / 2;
  return {
    scale,
    dx: (to.left + to.width / 2 - (wrapperX + (from.left + from.width / 2 - wrapperX) * scale)) / zoom,
    dy: (to.top + to.height / 2 - (wrapperY + (from.top + from.height / 2 - wrapperY) * scale)) / zoom,
  };
}

// Both Lobbies mount the destination first so travel can use the two real orb positions.
export function useStudioTravel(showStudio:()=>void, showLobby:()=>void) {
  const {themeId, isStaticTheme} = useTheme();
  const [studioEntering, setStudioEntering] = useState<'prepare'|'intro'|null>(null);
  const [studioReturning, setStudioReturning] = useState<'travel'|'handoff'|null>(null);
  const startStudioTravel = useCallback(() => {
    if (studioEntering || studioReturning) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) showStudio();
    else setStudioEntering('prepare');
  }, [studioEntering,studioReturning,isStaticTheme,showStudio]);
  const returnFromStudio = useCallback(() => {
    if (studioEntering || studioReturning) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) showLobby();
    else setStudioReturning('travel');
  }, [studioEntering,studioReturning,isStaticTheme,showLobby]);

  useEffect(() => {
    const entering = studioEntering === 'prepare';
    if (!entering && studioReturning !== 'travel') return;
    let first = 0, second = 0, fallback = 0;
    let cancelled = false, completed = false;
    let travel: Animation | undefined;
    const handoff = () => {
      if (cancelled || completed) return;
      completed = true;
      if (entering) { showStudio(); setStudioEntering('intro'); }
      else setStudioReturning('handoff');
    };
    first = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
      const lobby = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      const studio = document.querySelector<HTMLElement>(
        entering ? '.studio-workspace[data-studio-transition="prepare"] .studio-orb-area .studio-login-core'
                 : '.studio-workspace[data-studio-transition="travel"] .studio-orb-area .studio-login-core');
      const source = entering ? lobby : studio, target = entering ? studio : lobby;
      const geometry = source && target && orbTravelGeometry(source, target, themeId);
      if (!source || !geometry) { fallback = window.setTimeout(handoff, 550); return; }
      const {dx,dy,scale} = geometry;
      travel = source.animate([{transform:'translate(0,0) scale(1)'}, {transform:`translate(${dx}px,${dy}px) scale(${scale})`}],
        {delay:entering?650:550, duration:1350, easing:'cubic-bezier(.45,0,.2,1)', fill:'forwards'});
      travel.finished.then(handoff).catch(() => {});
      fallback = window.setTimeout(handoff, 5000);
    }); });
    return () => {
      cancelled = true;
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      window.clearTimeout(fallback);
      if (!completed) travel?.cancel();
    };
  }, [studioEntering,studioReturning,showStudio,themeId]);
  useEffect(() => {
    if (studioEntering !== 'intro') return;
    const timer = window.setTimeout(() => setStudioEntering(null), 2400);
    return () => window.clearTimeout(timer);
  }, [studioEntering]);
  useEffect(() => {
    if (studioReturning !== 'handoff') return;
    const timer = window.setTimeout(() => { showLobby(); setStudioReturning(null); }, 1050);
    return () => window.clearTimeout(timer);
  }, [studioReturning,showLobby]);
  return {studioEntering,studioReturning,startStudioTravel,returnFromStudio};
}
