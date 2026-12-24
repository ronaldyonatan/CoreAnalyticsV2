import {useState,useCallback,useEffect} from 'react';
import {useTheme} from '../theme/ThemeContext';
import {orbTravelGeometry} from './useStudioTravel';

export function useArchitectureTravel(navigate:(target:'architecture'|'home')=>void, warping?:{current:boolean}) {
  const {themeId,isStaticTheme}=useTheme();
  const [architectureEntering, setArchitectureEntering] = useState(false);
  const [architectureIntro, setArchitectureIntro] = useState(false);
  const [architectureReturning, setArchitectureReturning] = useState<'travel' | 'handoff' | null>(null);
  const enterArchitecture = useCallback(() => {
    if (architectureEntering || architectureReturning || warping?.current) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { navigate('architecture'); return; }
    setArchitectureEntering(true);
  }, [architectureEntering, architectureReturning, isStaticTheme, navigate, warping]);
  const returnFromArchitecture = useCallback(() => {
    if (architectureReturning || architectureEntering) return;
    setArchitectureIntro(false);
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.querySelector('.ea-shell[data-motion="off"]')) { navigate('home'); return; }
    setArchitectureReturning('travel');
  }, [architectureReturning, architectureEntering, isStaticTheme, navigate]);
  useEffect(() => {
    if (!architectureEntering) return;
    let firstFrame = 0, secondFrame = 0, finish = 0, handoff = 0;
    let cancelled = false, completed = false;
    const animations: Animation[] = [];
    const showArchitecture = () => {
      if (cancelled || completed) return;
      completed = true;
      setArchitectureIntro(true);
      navigate('architecture');
      // Keep the original orb and atmosphere mounted underneath EA until its
      // own atmosphere and orb have finished fading in.
      handoff = window.setTimeout(() => setArchitectureEntering(false), 1050);
    };
    const startedAt = performance.now();
    const startTravel = () => {
      if (cancelled) return;
      const source = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      const target = document.querySelector<HTMLElement>('.ea-shell[data-preparing] .ea-theme-orb .studio-login-core');
      if (!source || !target) {
        if (performance.now() - startedAt < 5000) secondFrame = requestAnimationFrame(startTravel);
        else showArchitecture();
        return;
      }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { showArchitecture(); return; }
      const { dx, dy, scale } = geometry;
      const travel = source.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx}px,${dy}px) scale(${scale})` }], { delay: 650, duration: 1350, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'forwards' });
      animations.push(travel);
      travel.finished.then(showArchitecture).catch(() => {});
      finish = window.setTimeout(showArchitecture, 5000);
    };
    firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(startTravel); });
    return () => { cancelled = true; cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); window.clearTimeout(finish); window.clearTimeout(handoff); animations.forEach(animation => animation.cancel()); };
  }, [architectureEntering, themeId, navigate]);
  useEffect(() => {
    if (architectureReturning !== 'travel') return;
    let frame = 0, second = 0, fallback = 0;
    let cancelled = false, completed = false;
    let travel: Animation | undefined;
    const handoff = () => { if (!cancelled && !completed) { completed = true; setArchitectureReturning('handoff'); } };
    frame = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
      const source = document.querySelector<HTMLElement>('.ea-shell .ea-orb');
      const target = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      if (!source || !target) { fallback = window.setTimeout(handoff, 550); return; }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { fallback = window.setTimeout(handoff, 550); return; }
      const { dx, dy, scale } = geometry;
      travel = source.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx}px,${dy}px) scale(${scale})` }], { delay: 550, duration: 1350, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'forwards' });
      travel.finished.then(handoff).catch(() => {});
      fallback = window.setTimeout(handoff, 5000);
    }); });
    return () => { cancelled = true; cancelAnimationFrame(frame); cancelAnimationFrame(second); window.clearTimeout(fallback); if (!completed) travel?.cancel(); };
  }, [architectureReturning, themeId]);
  useEffect(() => {
    if (architectureReturning !== 'handoff') return;
    const timer = window.setTimeout(() => { navigate('home'); setArchitectureReturning(null); }, 1050);
    return () => window.clearTimeout(timer);
  }, [architectureReturning, navigate]);
  useEffect(() => {
    if (!architectureIntro) return;
    const timer = window.setTimeout(() => setArchitectureIntro(false), 8500);
    return () => window.clearTimeout(timer);
  }, [architectureIntro]);
  return {architectureEntering,architectureIntro,architectureReturning,enterArchitecture,returnFromArchitecture};
}
