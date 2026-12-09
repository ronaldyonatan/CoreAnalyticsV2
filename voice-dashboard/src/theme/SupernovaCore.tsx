import { useEffect, useRef } from 'react';
import './supernova-core.css';

type Ejecta = { angle: number; speed: number; size: number; hue: number; offset: number };
const cycle = 22;
const epoch = typeof performance === 'undefined' ? 0 : performance.now();
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (a: number, b: number, n: number) => { const x = clamp((n - a) / (b - a)); return x * x * (3 - 2 * x); };
const rand = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
// One shared schedule keeps every mounted copy in sync through transitions.
// Gaps are deliberately longer than the burst itself, and both size and
// timing vary between visits without changing during a handoff.
const burstSeed = Math.random() * 100000;
const bursts: { start: number; scale: number }[] = [];
const burstScaleFor = (choice: number) => choice < .32 ? .45 : choice < .85 ? 1 : 3;
function burstAt(seconds: number) {
  if (!bursts.length) bursts.push({ start: 10 + rand(burstSeed) * 10, scale: burstScaleFor(rand(burstSeed + 17)) });
  while (seconds >= bursts[bursts.length - 1].start + cycle) {
    const index = bursts.length;
    const previous = bursts[index - 1];
    const choice = rand(burstSeed + index * 17);
    bursts.push({ start: previous.start + cycle + 18 + rand(burstSeed + index * 29) * 20, scale: burstScaleFor(choice) });
  }
  const burst = [...bursts].reverse().find(item => item.start <= seconds);
  return burst && seconds < burst.start + cycle ? { t: seconds - burst.start, scale: burst.scale } : { t: 21.5, scale: burst?.scale ?? 1 };
}
const ejecta: Ejecta[] = Array.from({ length: 260 }, (_, i) => ({
  angle: rand(i + 1) * Math.PI * 2, speed: .3 + rand(i + 221) * .7,
  size: .45 + rand(i + 89) * 1.9, hue: rand(i + 307), offset: rand(i + 51),
}));

function radial(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, stops: [number, string][]) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  stops.forEach(([at, color]) => gradient.addColorStop(at, color));
  ctx.fillStyle = gradient; ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
}

// Asymmetric puffs form a dispersing shell; the second wave is a tilted disk.
function shockwave(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, opacity: number, seed: number, detailScale: number, flatten = 1, tilt = 0) {
  if (opacity <= 0 || radius < 16) return;
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(tilt);
  const segments = 76;
  for (let i = 0; i < segments; i++) {
    const angle = rand(seed + i * 7 + 4) * Math.PI * 2;
    const variation = rand(seed + i * 3);
    const r = radius + (variation - .5) * (14 + radius * .14)
      + Math.sin(angle * 5 + seed) * radius * .025;
    const x = Math.cos(angle) * r, y = Math.sin(angle) * r * flatten;
    const size = (.6 + rand(seed + i * 7 + 2) * 1.8) * detailScale;
    const alpha = opacity * (.32 + rand(seed + i * 3 + 2) * .48);
    const rotation = rand(seed + i * 11 + 3) * Math.PI * 2;
    const length = size * (1.3 + rand(seed + i * 9) * 1.8);
    ctx.save(); ctx.translate(x, y); ctx.rotate(rotation);
    ctx.fillStyle = `rgba(255,221,240,${alpha})`;
    ctx.beginPath(); ctx.moveTo(-length, -size * .25); ctx.lineTo(size * .2, -size * .6);
    ctx.lineTo(length, 0); ctx.lineTo(-size * .15, size * .55); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = `rgba(255,175,215,${alpha * .48})`;
    ctx.lineWidth = Math.max(.25, size * .35); ctx.beginPath(); ctx.moveTo(-length * 2.8, 0); ctx.lineTo(-length * .4, 0); ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/** Original particle-based stellar eruption with bounded resolution and particle count. */
export default function SupernovaCore({ paused = false }: { paused?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current; const ctx = element?.getContext('2d', { alpha: true });
    if (!element || !ctx) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, alive = true, lastPaint = 0, previousScale = 0, canvasClear = true;
    const size = 512; const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);
    element.width = Math.round(size * pixelRatio); element.height = Math.round(size * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    const draw = (seconds: number) => {
      const { t, scale: burstScale } = burstAt(seconds);
      if (burstScale !== previousScale) {
        element.style.transform = `scale(${burstScale})`;
        element.dataset.burstScale = String(burstScale);
        previousScale = burstScale;
      }
      const dissolve = 1 - smooth(14, 21, t);
      const ignition = smooth(.8, 2.5, t) * dissolve;
      // A quick initial burst is followed by continuing outward drift until
      // the last light fades, instead of freezing halfway through the cycle.
      const elapsed = Math.max(0, t - 2.4);
      const expansion = smooth(0, 1, elapsed) * (.82 * (1 - Math.exp(-elapsed / 2.8)) + .18 * clamp(elapsed / 18.6));
      const cloud = expansion * dissolve;
      const peak = smooth(1.8, 3, t) * (1 - smooth(6, 12, t));
      const cx = size / 2, cy = size / 2;
      if (!ignition && !cloud && !peak) {
        if (!canvasClear) ctx.clearRect(0, 0, size, size);
        canvasClear = true;
        return;
      }
      ctx.clearRect(0, 0, size, size);
      canvasClear = false;
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 18; i++) {
        const angle = i * 2.39996; const drift = (30 + 95 * rand(i + 15)) * expansion;
        const x = cx + Math.cos(angle) * drift; const y = cy + Math.sin(angle) * drift * .78;
        const alpha = cloud * (.12 + .18 * rand(i + 81));
        const rgb = i % 3 === 0 ? '233,83,183' : i % 3 === 1 ? '91,105,255' : '164,84,234';
        radial(ctx, x, y, 45 + 75 * rand(i + 102), [[0, `rgba(${rgb},${alpha})`], [1, `rgba(${rgb},0)`]]);
      }
      const largeBurst = burstScale === 3;
      const detailScale = largeBurst ? 1 / burstScale : 1;
      const innerElapsed = Math.max(0, t - 4);
      const innerExpansion = smooth(0, 1, innerElapsed) * (.82 * (1 - Math.exp(-innerElapsed / 2.8)) + .18 * clamp(innerElapsed / 17));
      shockwave(ctx, cx, cy, 14 + 165 * expansion, smooth(2.4, 4, t) * dissolve, 30, detailScale);
      shockwave(ctx, cx, cy, 12 + 190 * innerExpansion, smooth(4, 5.5, t) * dissolve, 330, detailScale, .30, -.12);
      const particleCount = largeBurst ? ejecta.length : 110;
      for (let i = 0; i < particleCount; i++) {
        const p = ejecta[i];
        const distance = (8 + 212 * p.speed * expansion) * (.8 + p.offset * .2);
        const x = cx + Math.cos(p.angle) * distance, y = cy + Math.sin(p.angle) * distance * .82;
        const alpha = cloud * (.25 + p.offset * .65);
        const color = p.hue < .25 ? '255,210,192' : p.hue < .65 ? '195,189,255' : '244,174,232';
        // The large canvas is displayed at 3x, so compensate particle and
        // trail size while keeping their travel distance three times wider.
        const particleSize = p.size * detailScale;
        const trailLength = (3 + expansion * 13) * detailScale;
        ctx.lineWidth = particleSize; ctx.strokeStyle = `rgba(${color},${alpha * .65})`;
        ctx.beginPath(); ctx.moveTo(x - Math.cos(p.angle) * trailLength, y - Math.sin(p.angle) * trailLength); ctx.lineTo(x, y); ctx.stroke();
        ctx.fillStyle = `rgba(${color},${alpha})`; ctx.beginPath(); ctx.arc(x, y, particleSize, 0, Math.PI * 2); ctx.fill();
      }
      // The transparent layer is fully clear between cycles, so changing its
      // scale cannot cause a visible jump while the next burst starts.
      ctx.globalAlpha = ignition;
      const glow = 22 + peak * 105 + ignition * 14;
      radial(ctx, cx, cy, glow, [[0, `rgba(242,241,255,${.38 + peak * .32})`], [.12, `rgba(194,213,255,${.28 + peak * .27})`], [.4, `rgba(123,119,245,${.15 + peak * .13})`], [1, 'rgba(114,70,220,0)']]);
      const core = 3 + ignition * 5 + peak * 8;
      radial(ctx, cx, cy, core, [[0, 'rgba(255,250,244,.95)'], [.4, 'rgba(229,229,255,.85)'], [1, 'rgba(183,145,255,0)']]);
      ctx.lineWidth = 1; ctx.strokeStyle = `rgba(198,205,255,${.10 + peak * .22})`;
      ctx.beginPath(); ctx.moveTo(cx - 38 - peak * 120, cy); ctx.lineTo(cx + 38 + peak * 120, cy); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    const tick = (now: number) => {
      if (!alive) return;
      if (!document.hidden && now - lastPaint >= 33) { draw((now - epoch) / 1000); lastPaint = now; }
      frame = requestAnimationFrame(tick);
    };
    const start = () => { cancelAnimationFrame(frame); if (paused || media.matches) draw(media.matches ? 9 : (performance.now() - epoch) / 1000); else frame = requestAnimationFrame(tick); };
    media.addEventListener('change', start); start();
    return () => { alive = false; cancelAnimationFrame(frame); media.removeEventListener('change', start); };
  }, [paused]);

  return <div className="login-solaris-core supernova-core" data-paused={paused || undefined} aria-hidden="true">
    <canvas ref={canvas} className="supernova-core__canvas" />
    <div className="login-solaris-core-shell supernova-core__shell"><div className="supernova-core__star" /></div>
  </div>;
}
