import { useLayoutEffect, useRef, useState } from 'react';

/** Keep the grid and its responsive charts at the same width as the full dashboard.
 * Only the outer rendering is scaled to fit between the editor panels. */
export function useDashboardCanvasFit(enabled: boolean) {
  const layoutRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, scale: 1 });

  useLayoutEffect(() => {
    const layout = layoutRef.current;
    const viewport = viewportRef.current;
    const scene = sceneRef.current;
    if (!enabled || !layout || !viewport || !scene) return;

    const measure = () => {
      const width = layout.clientWidth;
      const available = viewport.clientWidth;
      if (!width || !available) return;
      const scale = Math.min(1, available / width);
      // A transform leaves the original layout height behind. Reserve only the visible height.
      const height = Math.ceil(scene.offsetHeight * scale);
      setSize(old => old.width === width && old.scale === scale && old.height === height
        ? old : { width, height, scale });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    observer.observe(viewport);
    observer.observe(scene);
    measure();
    return () => observer.disconnect();
  }, [enabled]);

  const scale = enabled ? size.scale : 1;
  return {
    layoutRef, viewportRef, sceneRef, scale,
    viewportStyle: scale < 1 ? { height: size.height, overflow: 'clip' } : undefined,
    sceneStyle: scale < 1 ? { width: size.width, transform: `scale(${scale})`, transformOrigin: 'top left' } : undefined,
  };
}
