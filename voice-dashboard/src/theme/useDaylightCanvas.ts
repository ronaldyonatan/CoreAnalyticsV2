import { useCallback, useLayoutEffect, useMemo } from 'react';
import { useThemeCanvas } from './useThemeCanvas';
import { smooth } from './aureumMath';

type DaylightPainter = (
  ctx: CanvasRenderingContext2D,
  time: number,
  phase: number,
  intensity: number,
) => void;

// A single phase keeps the clouds and the planet in sync during handoff.
// No new cycle is started when a panel temporarily pauses the scene.
const clock = { viewers: 0, last: 0, elapsed: 0 };
export function useDaylightCanvas(
  create: () => DaylightPainter,
  paused: boolean,
  width: number,
  height: number,
) {
  const paint = useMemo(() => create(), [create]);
  useLayoutEffect(() => {
    clock.viewers++;
    return () => {
      if (--clock.viewers === 0) clock.last = clock.elapsed = 0;
    };
  }, []);
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, now: number, moving: boolean) => {
      if (moving && now > clock.last) {
        if (clock.last) clock.elapsed += Math.min(0.1, now - clock.last);
        clock.last = now;
      }
      const t = clock.elapsed;
      const phase = t % 18;
      const intensity = smooth((phase - 0.42) / 2.65) * (1 - smooth((phase - 4.02) / 3.08));
      paint(ctx, t, phase, intensity);
    },
    [paint],
  );
  return useThemeCanvas(draw, paused, width, height);
}
