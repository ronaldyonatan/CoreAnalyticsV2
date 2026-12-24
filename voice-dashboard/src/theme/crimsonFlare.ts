import { smooth } from './solarTexture';

type Context = CanvasRenderingContext2D;
type Flare = { cycle: number; age: number; angle: number; light: number };
type Origin = { x: number; y: number; radius: number; cycle: number };
export type LightWave = { x: number; y: number; radius: number; strength: number };

// One slow build-up, a single peak and a longer afterglow. Alternate limbs.
export function flareAt(seconds: number): Flare | null {
  const cycle = Math.floor(seconds / 22);
  const age = seconds % 22 - 3.5;
  if (age < -1.6 || age > 5.2) return null;
  const angle = cycle % 2 ? -2.38 : -.82;
  const light = smooth(-1.6, .08, age) * (1 - smooth(.08, 2.35, age));
  return { cycle, age, angle, light };
}

export function illuminate(ctx: Context, x: number, y: number, radius: number, color: string) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, color);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

// Capture the position at ignition, before the wave travels into the sky.
// Login places the planet further right than the Lobby or Data Studio.
export function flareOrigin(canvas: HTMLCanvasElement, cycle: number): Origin | null {
  const scene = canvas.closest('.core-universe-scene,.login-portal-root');
  const orb = scene?.querySelector('.crimson-core__sphere')?.getBoundingClientRect();
  const sky = canvas.getBoundingClientRect();
  if (!orb?.width || !sky.width || !sky.height) return null;
  return {
    cycle, x: (orb.left + orb.width / 2 - sky.left) / sky.width,
    y: (orb.top + orb.height / 2 - sky.top) / sky.height, radius: orb.width / (2 * sky.width),
  };
}

export function lightWave(canvas: HTMLCanvasElement, origin: Origin, age: number): LightWave {
  const progress = Math.max(0, age) / 5.2;
  return {
    x: origin.x * canvas.width, y: origin.y * canvas.height,
    radius: origin.radius * canvas.width + canvas.width * .69 * (1 - (1 - progress) ** 2),
    strength: smooth(-.35, .42, age) * (1 - smooth(.8, 5.2, age)),
  };
}

const random = (i: number) => {
  const n = Math.sin(i * 13.71) * 41904.826;
  return n - Math.floor(n);
};
const dust = Array.from({ length: 176 }, (_, i) => ({
  angle: (random(i) - .5) * (i % 3 ? 1.2 : 5.4),
  delay: random(i + 206) * .7,
  speed: .42 + random(i + 430) * .72,
  size: .36 + random(i + 780) ** 3 * 1.7,
}));

// Draw behind the workspace, in the same coordinates as the gas texture.
export function paintEcho(ctx: Context, wave: LightWave, flare: Flare, radius: number) {
  const { age, angle } = flare;
  if (age <= 0) return;
  ctx.save();
  ctx.translate(wave.x, wave.y);
  ctx.globalCompositeOperation = 'lighter';
  ctx.rotate(-.29);
  ctx.scale(1, .51);
  for (const factor of [1, .86]) {
    const r = wave.radius * factor;
    const band = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    band.addColorStop(.71, 'transparent');
    band.addColorStop(.968, '#ef825d30');
    band.addColorStop(.99, '#ffda9f9e');
    band.addColorStop(1, 'transparent');
    ctx.globalAlpha = wave.strength * (factor === 1 ? .79 : .34);
    ctx.fillStyle = band;
    ctx.fillRect(-r, -r, r * 2, r * 2);
  }
  ctx.restore();

  ctx.save();
  ctx.translate(wave.x, wave.y);
  ctx.rotate(angle);
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (const p of dust) {
    const t = (age - p.delay) * p.speed;
    if (t < 0 || t > 2.5) continue;
    const range = 1 - Math.exp(-1.55 * t);
    const a = p.angle + .05 * t;
    const r = range * radius * (2.5 + p.speed * 1.7);
    const x = radius * .94 + r * Math.cos(a), y = r * Math.sin(a);
    const length = Math.max(.3, p.size * radius * .36 * (1 - range));
    const tipX = x + length * Math.cos(a), tipY = y + length * Math.sin(a);
    const tail = ctx.createLinearGradient(x, y, tipX, tipY);
    tail.addColorStop(0, 'transparent');
    tail.addColorStop(.72, '#ffb376');
    tail.addColorStop(1, '#fff3d4');
    ctx.globalAlpha = smooth(0, .18, t) * (1 - smooth(.24, 2.5, t)) * .88;
    ctx.strokeStyle = tail;
    ctx.lineWidth = Math.max(.36, p.size * radius / 58);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
  }
  ctx.restore();
}

// Arches of incandescent material lift from the rim before the release.
export function paintProminence(ctx: Context, { age, angle, light }: Flare) {
  ctx.save();
  ctx.rotate(angle);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = light;
  illuminate(ctx, 150, 0, 196, '#ff6735cc');
  const lift = smooth(-1.55, .45, age);
  for (let i = 0; i < 40; i++) {
    const base = (random(i) - .5) * 112;
    const height = (60 + random(i + 51) * 148) * lift;
    const swing = 28 * Math.sin(age * 2.1 + i * .34);
    ctx.globalAlpha = light * (.16 + random(i + 136) * .35);
    ctx.lineWidth = 1 + random(i + 298) * 3;
    ctx.strokeStyle = i % 4 ? '#ff7844' : '#ffdeb0';
    ctx.beginPath();
    ctx.moveTo(135, base - 42);
    ctx.bezierCurveTo(163 + height, base - 100 + swing, 158 + height, base + 54 + swing, 136, base + 22);
    ctx.stroke();
  }
  ctx.restore();
}

// Narrow diffraction streak over the sunlit edge, without a screen flash.
export function paintGlint(ctx: Context, { light, angle, age }: Flare) {
  if (!light) return;
  ctx.save();
  ctx.translate(164 * Math.cos(angle), 164 * Math.sin(angle));
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = light;
  illuminate(ctx, 0, 0, 132, '#ff77349c');
  illuminate(ctx, 0, 0, 57, '#ffe59a');
  const peak = light * Math.exp(-age * age * 2);
  ctx.globalAlpha = peak;
  ctx.rotate(-.095);
  ctx.scale(1, .032);
  illuminate(ctx, 0, 0, 262, '#fff4cbeb');
  ctx.restore();
}
