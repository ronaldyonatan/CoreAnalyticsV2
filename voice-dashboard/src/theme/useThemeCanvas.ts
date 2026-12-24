import { useLayoutEffect, useRef } from 'react';

type DrawThemeFrame = (context: CanvasRenderingContext2D, time: number, moving: boolean) => void;

export function useThemeCanvas(draw: DrawThemeFrame, paused: boolean, maxWidth: number, maxHeight: number) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let lastFrame = 0;
    const canMove = () => !paused && !document.hidden && !reducedMotion.matches;
    const paint = (now: number) => {
      if (canvas.width > 1 && canvas.height > 1) draw(context, now / 1000, canMove());
    };
    const tick = (now: number) => {
      frame = 0;
      // A media preference can change before the change event reaches us.
      // Render the still frame so transient effects are not frozen mid-burst.
      if (!canMove()) {
        paint(now);
        return;
      }
      if (now - lastFrame >= 32) {
        paint(now);
        lastFrame = now;
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      lastFrame = performance.now();
      paint(lastFrame);
      if (canMove()) frame = requestAnimationFrame(tick);
    };
    const resize = () => {
      const { clientWidth, clientHeight } = canvas;
      if (!clientWidth || !clientHeight) return;
      const scale = Math.min(window.devicePixelRatio || 1, maxWidth / clientWidth, maxHeight / clientHeight);
      const width = Math.round(clientWidth * scale);
      const height = Math.round(clientHeight * scale);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      sync();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    document.addEventListener('visibilitychange', sync);
    reducedMotion.addEventListener('change', sync);
    resize();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reducedMotion.removeEventListener('change', sync);
    };
  }, [draw, paused, maxWidth, maxHeight]);
  return canvasRef;
}
