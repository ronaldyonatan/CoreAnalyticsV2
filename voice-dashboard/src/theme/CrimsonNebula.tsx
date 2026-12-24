import { useCallback, useLayoutEffect, useRef } from 'react';
import { useThemeCanvas } from './useThemeCanvas';
import { globeAt, paintGas } from './crimsonTextures';
import { flareAt, flareOrigin, illuminate, lightWave, paintEcho, paintGlint, paintProminence } from './crimsonFlare';
import './crimson-nebula.css';

type Paint = (ctx: CanvasRenderingContext2D, time: number, flare: ReturnType<typeof flareAt>) => void;

// A handoff can briefly have two planets and a shared sky. Advance the
// scene only once per frame and start fresh when the theme is selected.
const clock = { viewers: 0, last: 0, elapsed: 0 };
function useCrimsonCanvas(paint: Paint, paused: boolean, width: number, height: number) {
  useLayoutEffect(() => {
    clock.viewers++;
    return () => {
      if (--clock.viewers === 0) clock.last = clock.elapsed = 0;
    };
  }, []);
  const draw = useCallback((ctx: CanvasRenderingContext2D, now: number, moving: boolean) => {
    if (moving && now > clock.last) {
      if (clock.last) clock.elapsed += Math.min(.1, now - clock.last);
      clock.last = now;
    }
    paint(ctx, clock.elapsed, moving ? flareAt(clock.elapsed) : null);
  }, [paint]);
  return useThemeCanvas(draw, paused, width, height);
}

const flares = [
  { x: .08, y: .80, delay: 1.8 }, { x: .31, y: .66, delay: 5.2 },
  { x: .62, y: .47, delay: .2 }, { x: .77, y: .32, delay: 7.1 },
  { x: .92, y: .21, delay: 3.3 },
];

export function CrimsonAtmosphere({ paused = false }: { paused?: boolean }) {
  const buffer = useRef<ImageData | null>(null);
  const echo = useRef<HTMLCanvasElement>(null);
  const origin = useRef<ReturnType<typeof flareOrigin>>(null);
  const measuredCycle = useRef(-1);
  const sky = useCallback<Paint>((ctx, time, flare) => {
    const { width, height } = ctx.canvas;
    if (buffer.current?.width !== width || buffer.current.height !== height) {
      buffer.current = ctx.createImageData(width, height);
      origin.current = null;
      measuredCycle.current = -1;
    }
    if (flare && flare.age >= -.35 && measuredCycle.current !== flare.cycle) {
      origin.current = flareOrigin(ctx.canvas, flare.cycle);
      measuredCycle.current = flare.cycle;
    }
    const source = origin.current;
    const wave = flare && source?.cycle === flare.cycle ? lightWave(ctx.canvas, source, flare.age) : null;
    paintGas(buffer.current, time, wave);
    ctx.putImageData(buffer.current, 0, 0);
    // Only the thin streaks need a high-resolution layer. Keep the gas
    // simulation small and release the extra pixels between bursts.
    const layer = echo.current;
    if (layer && wave && source && flare) {
      if (layer.width !== width * 3 || layer.height !== height * 3) {
        layer.width = width * 3;
        layer.height = height * 3;
      }
      const ink = layer.getContext('2d');
      if (ink) {
        ink.setTransform(3, 0, 0, 3, 0, 0);
        ink.clearRect(0, 0, width, height);
        paintEcho(ink, wave, flare, source.radius * width);
      }
    } else if (layer && layer.width > 1) {
      layer.width = layer.height = 1;
    }
    // Stagger the glows so only one or two star nurseries brighten at once.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const star of flares) {
      const t = time + star.delay;
      const light = (.5 + .5 * Math.cos(t * .74)) ** 7;
      if (light < .015) continue;
      const x = width * (star.x + .025 * Math.sin(t * .37));
      const y = height * (star.y + .024 * Math.cos(t * .4));
      const radius = Math.min(width, height) * (.11 + .11 * light);
      ctx.globalAlpha = light;
      illuminate(ctx, x, y, radius, '#e335505c');
      illuminate(ctx, x, y, radius * .28, '#ff98668c');
      illuminate(ctx, x, y, 2.1, '#fff7eb');
      ctx.fillStyle = '#ffe4ca9c';
      ctx.fillRect(x - 6 * light, y, 12 * light, .65);
      ctx.fillRect(x, y - 4 * light, .65, 8 * light);
    }
    ctx.restore();
  }, []);
  const ref = useCrimsonCanvas(sky, paused, 576, 360);
  return <div className="crimson-sky" aria-hidden="true">
    <canvas ref={ref} />
    <canvas ref={echo} width={1} height={1} />
  </div>;
}

const orbits = [
  { x: 337, y: 82, tilt: -.30, phase: .64, rate: .36, opacity: .85 },
  { x: 351, y: 88, tilt: -.30, phase: 3.52, rate: .31, opacity: .45 },
  { x: 303, y: 122, tilt: .66, phase: 2.86, rate: .24, opacity: .32 },
];

const drawCore: Paint = (ctx, time, flare) => {
  const scale = Math.min(ctx.canvas.width, ctx.canvas.height) / 780;
  ctx.setTransform(scale, 0, 0, scale, ctx.canvas.width / 2, ctx.canvas.height / 2);
  ctx.clearRect(-390, -390, 780, 780);
  const pulse = .5 + .5 * Math.sin(time * 1.2);
  illuminate(ctx, -21, -24, 258 + 36 * pulse, '#ff79577a');
  if (flare?.light) paintProminence(ctx, flare);
  // Draw the back half first so the planet occludes satellites and their wakes.
  for (const front of [false, true]) {
    if (front) {
      ctx.save();
      ctx.rotate(-.3);
      ctx.drawImage(globeAt(time), -170, -170, 340, 340);
      ctx.restore();
      if (flare) paintGlint(ctx, flare);
    }
    for (const ring of orbits) {
      ctx.save();
      ctx.rotate(ring.tilt);
      ctx.strokeStyle = '#e8b49a';
      ctx.globalAlpha = ring.opacity;
      ctx.lineWidth = ring === orbits[0] ? 2 : 1.4;
      ctx.beginPath();
      const start = front ? 0 : Math.PI;
      ctx.ellipse(0, 0, ring.x, ring.y, 0, start, start + Math.PI);
      ctx.stroke();
      const phase = ring.phase + time * ring.rate;
      ctx.strokeStyle = '#ffebcc';
      for (let i = 0; i < 16; i++) {
        const angle = phase - i * .028;
        if ((Math.sin(angle) >= 0) !== front) continue;
        const intensity = 1 - i / 16;
        ctx.globalAlpha = intensity ** 2;
        ctx.lineWidth = 1 + 3.5 * intensity;
        ctx.beginPath();
        ctx.ellipse(0, 0, ring.x, ring.y, 0, angle - .03, angle);
        ctx.stroke();
      }
      if ((Math.sin(phase) >= 0) === front) {
        ctx.globalAlpha = 1;
        ctx.translate(ring.x * Math.cos(phase), ring.y * Math.sin(phase));
        illuminate(ctx, 0, 0, 29 + pulse * 8, '#ffb579b0');
        illuminate(ctx, 0, 0, 12, '#fff0be');
        ctx.fillStyle = '#fff9ef';
        ctx.beginPath();
        ctx.arc(0, 0, front ? 5 : 4, 0, 2 * Math.PI);
        ctx.fill();
      }
      ctx.restore();
    }
  }
};

export function CrimsonCore({ paused = false }: { paused?: boolean }) {
  const ref = useCrimsonCanvas(drawCore, paused, 880, 880);
  return <div className="login-solaris-core crimson-core" aria-hidden="true">
    <div className="login-solaris-core-shell crimson-core__sphere" />
    <canvas ref={ref} />
  </div>;
}
