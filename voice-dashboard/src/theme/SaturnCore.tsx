import { useEffect, useRef } from 'react';
import './saturn-core.css';

const random = (n: number) => { const value = Math.sin(n * 127.1 + 311.7) * 43758.5453; return value - Math.floor(value); };
const particles = Array.from({ length: 900 }, (_, i) => {
  const angle = random(i + 1) * Math.PI * 2;
  const distance = 142 + random(i + 601) * 75 + (random(i + 3500) - .5) * 9;
  return { x: 250 + Math.cos(angle) * distance, y: 250 + Math.sin(angle) * distance,
    radius: .5 + Math.pow(random(i + 1400), 2) * 2,
    opacity: .2 + random(i + 2000) * .7, color: random(i + 2700) > .7 ? '#e7b8d6' : '#fff0f7', layer: i % 3 };
});

function MeteorImpact({ paused }: { paused: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current, ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const size = 500, center = 250, tilt = -19 * Math.PI / 180;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.25);
    el.width = size * ratio; el.height = size * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, last = 0, elapsed = 0, next = 5 + Math.random() * 5, start = -20;
    let from = [0, 0], hit = [0, 0], fragments: { x: number; y: number; delay: number; size: number }[] = [];
    const ringPoint = (angle: number, distance: number) => {
      const x = Math.cos(angle) * distance, y = Math.sin(angle) * distance * .32;
      return [center + x * Math.cos(tilt) - y * Math.sin(tilt), center + x * Math.sin(tilt) + y * Math.cos(tilt)];
    };
    const draw = () => {
      if (elapsed >= next) {
        start = elapsed; next = elapsed + 28 + Math.random() * 22;
        const impactAngle = Math.random() * Math.PI * 2;
        hit = [center + Math.cos(impactAngle) * 91, center + Math.sin(impactAngle) * 91];
        const approach = impactAngle + (Math.random() - .5) * .8;
        from = [hit[0] + Math.cos(approach) * 210, hit[1] + Math.sin(approach) * 210];
        fragments = Array.from({ length: 38 }, () => {
          const point = ringPoint(impactAngle + (Math.random() - .5) * 2.8, 142 + Math.random() * 75);
          return { x: point[0], y: point[1], delay: Math.random() * .8, size: .45 + Math.random() * 1.15 };
        });
      }
      const t = elapsed - start;
      ctx.clearRect(0, 0, size, size);
      if (t < 0 || t > 8) return;
      ctx.globalCompositeOperation = 'lighter';
      if (t < 2) {
        const p = t / 2, x = from[0] + (hit[0] - from[0]) * p, y = from[1] + (hit[1] - from[1]) * p;
        const dx = hit[0] - from[0], dy = hit[1] - from[1], length = Math.hypot(dx, dy);
        const tailX = x - dx / length * 75, tailY = y - dy / length * 75;
        const glow = ctx.createLinearGradient(tailX, tailY, x, y);
        glow.addColorStop(0, 'rgba(249,166,212,0)'); glow.addColorStop(1, 'rgba(255,220,238,.85)');
        ctx.strokeStyle = glow; ctx.lineWidth = 3.2; ctx.beginPath(); ctx.moveTo(tailX, tailY); ctx.lineTo(x, y); ctx.stroke();
        const head = ctx.createRadialGradient(x, y, 0, x, y, 11);
        head.addColorStop(0, 'rgba(255,250,253,1)'); head.addColorStop(.25, 'rgba(255,203,232,.85)'); head.addColorStop(1, 'rgba(255,162,214,0)');
        ctx.fillStyle = head; ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill();
      } else {
        const age = t - 2, flash = Math.max(0, 1 - age / .9);
        if (flash > 0) {
          const glow = ctx.createRadialGradient(hit[0], hit[1], 0, hit[0], hit[1], 24 + age * 12);
          glow.addColorStop(0, `rgba(255,242,249,${flash * .85})`); glow.addColorStop(1, 'rgba(255,163,211,0)');
          ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(hit[0], hit[1], 24 + age * 12, 0, Math.PI * 2); ctx.fill();
        }
        for (const particle of fragments) {
          const p = Math.max(0, Math.min(1, (age - particle.delay) / 4));
          const eased = 1 - (1 - p) ** 3;
          const x = hit[0] + (particle.x - hit[0]) * eased, y = hit[1] + (particle.y - hit[1]) * eased;
          const alpha = Math.min(1, age * 3) * Math.max(0, Math.min(1, (6 - age) / 1.5));
          ctx.fillStyle = `rgba(255,218,237,${alpha * .85})`; ctx.beginPath(); ctx.arc(x, y, particle.size, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    };
    const tick = (now: number) => {
      if (now - last >= 33) { if (!document.hidden) { elapsed += Math.min((now - last) / 1000, .1); draw(); } last = now; }
      frame = requestAnimationFrame(tick);
    };
    const begin = () => { cancelAnimationFrame(frame); last = performance.now(); if (!paused && !media.matches) frame = requestAnimationFrame(tick); };
    media.addEventListener('change', begin); begin();
    return () => { cancelAnimationFrame(frame); media.removeEventListener('change', begin); };
  }, [paused]);
  return <canvas ref={canvas} className="saturn-core__meteor" aria-hidden="true" />;
}

function Rings({ front = false }: { front?: boolean }) {
  return <div className={`saturn-core__rings${front ? ' saturn-core__rings--front' : ''}`}>
    <svg className="saturn-core__particles" viewBox="0 0 500 500" aria-hidden="true">
      {[0, 1, 2].map(layer => <g key={layer} className={`saturn-core__particle-layer saturn-core__particle-layer--${layer}`}>
        {particles.filter(p => p.layer === layer).map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={p.radius} fill={p.color} opacity={p.opacity} />)}
      </g>)}
    </svg>
  </div>;
}

export default function SaturnCore({ paused = false }: { paused?: boolean }) {
  return <div className="login-solaris-core saturn-core" data-paused={paused || undefined} aria-hidden="true">
    <div className="saturn-core__halo" /><Rings />
    <div className="login-solaris-core-shell saturn-core__shell"><div className="saturn-core__planet" /></div>
    <Rings front />
    <MeteorImpact paused={paused} />
  </div>;
}
