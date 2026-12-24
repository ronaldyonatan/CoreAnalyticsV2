import { blend as mix, clamp as sat, smooth, seededNoise } from './aureumMath';
import { cloudField, ramp, driftingSky } from './daylightSky';
import { halo, star, glimmer } from './lyraLight';

const { abs, sin, cos, exp, PI } = Math;
const tau = 2 * PI;
type Cloud = ReturnType<typeof cloudField>;

// The dark center is open space between the lit inner edges of two dust banks.
// Use the same seed when switching screens so the landscape stays in place.
const bellCurve = (x: number) => exp(-x * x);
const hotGas = ramp([
  [0, 16, 16, 46],
  [0.16, 42, 24, 69],
  [0.3, 91, 39, 97],
  [0.43, 161, 55, 111],
  [0.61, 235, 97, 148],
  [0.76, 255, 161, 181],
  [0.87, 255, 211, 211],
  [0.94, 255, 234, 225],
  [1, 255, 252, 244],
]);
const coldGas = ramp([
  [0, 14, 18, 48],
  [0.17, 36, 36, 86],
  [0.29, 58, 61, 121],
  [0.46, 103, 99, 159],
  [0.6, 151, 146, 205],
  [0.79, 213, 209, 242],
  [0.91, 243, 232, 251],
  [1, 255, 253, 249],
]);
function nebula(w: number, h: number, cloud: Cloud) {
  const dust = new Uint8ClampedArray(w * h * 4);
  for (let j = 0, k = 0; j < h; j++) {
    const y = j / h - 0.58;
    for (let i = 0; i < w; i++) {
      const x = i / w - 0.5,
        axis = y + 0.64 * x + 0.044 * sin(x * 9.6 + 0.6);
      const u = x * 936 - y * 173 + 19,
        v = axis * 815 + 372;
      const q = cloud(0.73 * u, 0.72 * v),
        r = cloud(0.54 * u + 211, 0.91 * v + 50);
      const a = u + 95 * q - 25 * r,
        b = v + 64 * r + 38 * q;
      const n = cloud(a, b),
        m = cloud(a * 0.94 - 44 * n, b * 1.64 + 164 + 28 * n);
      const k1 = cloud(a * 2.34 - 67 * m, b * 3.16 + 31 * n),
        s = cloud(u * 5 + 84 * k1, v * 7 + 46 * m);
      const field = 0.12 * q + 0.26 * r + 0.46 * n + 0.24 * m + 0.1 * k1 + 0.048 * s;
      const d = axis + 0.105 * field + 0.043 * r + 0.028 * q;
      const size = 0.157 + 0.052 * sin(11 * x + 1.26) + 0.034 * sin(17 * x - 2.7);
      const aperture = bellCurve(d / size),
        central = bellCurve(x * 3.8) * bellCurve(y * 3.3);
      const l = cloud(a + 47 * n, 875 * d + 55 * m + 6 * k1);
      const lit = abs(d + 0.051 * l - 0.016 * k1);
      const rim = bellCurve((lit - size * 0.87) * 24),
        tuft = bellCurve((lit - size * 0.9 - 0.04 * field) * 88);
      const ash = bellCurve((d + 0.035 + 0.013 * n - 0.035 * l) * 19);
      const filament =
        aperture * (0.09 + 0.26 * field + 0.08 * k1 + 0.08 * bellCurve((d + 0.018 * n + 0.02 * m) * 65));
      // Backlit, folded edges give the cloud banks depth without moving
      // the camera or changing the speed of the surrounding dust.
      const fold = lit - 1.21 * size + 0.056 * m - 0.023 * k1;
      const shadow = bellCurve(fold * 22) * sat(0.68 + n + 0.5 * q);
      const silver = bellCurve((fold + 0.037) * 76) * sat(0.52 + l + k1);
      const stream = bellCurve((d + 0.022 * sin(18 * x) + 0.037 * m) * 44)
        * sat(0.44 + 1.4 * field + 0.6 * k1);
      const plasma =
        0.89 - 0.24 * shadow + 0.24 * stream -
        0.87 * aperture -
        0.16 * central +
        0.36 * field +
        0.14 * l +
        0.048 * s +
        0.2 * rim +
        0.105 * tuft -
        0.1 * ash +
        filament;
      const glow = sat(
        0.93 - 0.21 * shadow + 0.32 * stream -
          0.93 * aperture -
          0.07 * central +
          0.46 * field +
          0.12 * l -
          0.083 * ash +
          0.12 * rim +
          filament,
      );
      const warm = sat(
        0.65 +
          0.36 * sin(7 * x + 8 * y - 0.83) +
          0.36 * l +
          0.36 * rim +
          0.27 * n +
          0.17 * tuft +
          0.19 * aperture,
      );
      const c = 3 * ((4095 * sat(plasma)) | 0),
        f = 3 * ((4095 * glow) | 0);
      const depth = sat(0.22 + 0.92 * bellCurve(d * 3.55) + 0.41 * central + 0.25 * field);
      const edge = bellCurve((d + 0.13 + 0.055 * n) * 75) * 0.28 * rim + 0.13 * tuft + 0.68 * silver;
      // Deepen only the open sky. Preserve illuminated rims and foreground gas.
      const clearSky = smooth((aperture - 0.29) / 0.54) * (1 - smooth((Math.max(plasma, glow) - 0.12) / 0.39));
      const pearl = 0.96 + 0.035 * field;
      for (let channel = 0; channel < 3; channel++) {
        const gas =
          mix(coldGas[f + channel], hotGas[c + channel], warm) + edge * (channel === 0 ? 127 : 89);
        const color = mix(channel === 0 ? 255 : channel === 1 ? 250 * pearl : 253, gas, depth);
        dust[k++] = color * (1 - 0.72 * clearSky);
      }
      dust[k++] = 255;
    }
  }
  return dust;
}

// Bake seamless trails in nebula coordinates. Only the gas moves along the
// diagonal banks. The camera, planet and constellation stay in their frames.
function gasTrail(cloud: Cloud, seed: number) {
  const tile = document.createElement('canvas');
  tile.width = 1024;
  tile.height = 144;
  const ctx = tile.getContext('2d')!;
  const image = ctx.createImageData(tile.width, tile.height);
  for (let j = 0, k = 0; j < tile.height; j++) {
    const y = j / tile.height - 0.5;
    for (let i = 0; i < tile.width; i++) {
      const u = i * 0.5 + seed;
      const bend = cloud(u, seed + 85 * y);
      const v = 156 * y + 48 * bend + seed;
      const haze = cloud(u * 2, v);
      const fiber = cloud(u * 4, 2.6 * v + haze * 49);
      const density = sat(0.24 + haze + 0.54 * fiber);
      const edge = bellCurve((y + 0.23 * bend + 0.09 * haze) * 4.5);
      image.data[k++] = 255;
      image.data[k++] = 139 + density * 90;
      image.data[k++] = 201 + density * 42;
      image.data[k++] = 139 * edge * density * (1 - 4 * y * y) ** 2;
    }
  }
  ctx.putImageData(image, 0, 0);
  return tile;
}

// Use the shared scene clock so a handoff cannot restart a passing meteor.
const meteorSeed = Math.random() * tau;
function meteor(g: CanvasRenderingContext2D, t: number) {
  const slot = Math.floor(t / 17);
  const sample = (key: number) => {
    const n = sin(meteorSeed + slot * 31.73 + key * 87.17) * 43758.5453;
    return n - Math.floor(n);
  };
  const age = t - slot * 17 - 2.5 - sample(1) * 6;
  if (age < 0 || age > 2) return;
  const progress = age / (1.2 + 0.7 * sample(2));
  if (progress >= 1) return;

  const {width, height} = g.canvas;
  // Cross one exposed shoulder of the nebula, clear of the central planet.
  // Portrait screens crop the outer edges of the sky canvas.
  const visible = width * Math.min(1, window.innerWidth / (1.22 * window.innerHeight));
  const side = sample(3) < 0.5 ? -1 : 1;
  const centerX = side * visible * (0.17 + 0.11 * sample(4));
  const centerY = height * (0.55 - 0.64 * centerX / width + 0.09 * (sample(5) - 0.5));
  const dx = (sample(6) < 0.7 ? -1 : 1) * visible * (0.21 + 0.13 * sample(7));
  const dy = height * (0.14 + 0.12 * sample(8));
  const length = Math.hypot(dx, dy) * Math.min(progress, 0.42);
  const size = Math.max(0.65, Math.min(1.2, height / 640));
  g.save();
  g.translate(width / 2 + centerX + dx * (progress - 0.5), centerY + dy * (progress - 0.5));
  g.rotate(Math.atan2(dy, dx));
  g.globalAlpha = smooth(progress / 0.21) * smooth((1 - progress) / 0.42);
  g.globalCompositeOperation = 'screen';
  const tail = g.createLinearGradient(-length, 0, 0, 0);
  tail.addColorStop(0, '#b396ff00');
  tail.addColorStop(0.58, '#ffabd65c');
  tail.addColorStop(0.92, '#ffe1edf0');
  tail.addColorStop(1, '#ffffff');
  g.fillStyle = tail;
  g.beginPath();
  g.moveTo(-length, 0);
  g.lineTo(0, -1.35 * size);
  g.lineTo(0, 1.35 * size);
  g.fill();
  halo(g, 0, 0, 12 * size, '#ffa8d5ba');
  star(g, 0, 0, 6 * size, -0.35);
  g.restore();
}

let cloudTexture: Uint8ClampedArray | undefined;
let trails: HTMLCanvasElement[] | undefined;
export function createLyraSky() {
  const { noiseTable, random } = seededNoise(83192);
  const w = 768,
    h = 512;
  if (!cloudTexture || !trails) {
    const cloud = cloudField(noiseTable, 1, 0.555);
    cloudTexture = nebula(w, h, cloud);
    trails = [gasTrail(cloud, 37), gasTrail(cloud, 241)];
  }
  const [upper, lower] = trails;
  const drift = driftingSky(cloudTexture, w, h, { shimmer: 0.06, speed: 0.54, fixedView: true });
  // Distribute stars around the axis, independent of the diagonal clouds.
  // Seeded positions keep the sky continuous when changing workspaces.
  const sparks = Array.from({ length: 1250 }, () => {
    const angle = random() * tau;
    const depth = random() * 2 - 1;
    const radius = 3 + random() * 6;
    const plane = Math.sqrt(1 - depth * depth) * radius;
    return [cos(angle) * plane, sin(angle) * plane, random(), random() * tau, random(), 11 - depth * radius];
  });

  return (g: CanvasRenderingContext2D, t: number) => {
    const { width: span, height } = g.canvas;
    const cx = span * 0.5,
      cy = height * 0.58;
    const cloudTime = t * 0.9;
    g.drawImage(drift(cloudTime, 0), 0, 0, span, height);
    g.save();
    g.translate(cx, cy);
    g.scale(span, height);
    g.transform(1, -0.64, 0, 1, 0, 0);
    g.globalCompositeOperation = 'screen';
    function stream(tile: HTMLCanvasElement, offset: number, y: number, depth: number) {
      const x = offset - Math.floor(offset) - 1.5;
      g.drawImage(tile, x, y - depth / 2, 1, depth);
      g.drawImage(tile, x + 1, y - depth / 2, 1, depth);
    }
    stream(upper, cloudTime * 0.011, -0.106 + 0.009 * sin(cloudTime * 0.26), 0.36);
    stream(lower, -cloudTime * 0.0067, 0.089 + 0.013 * cos(cloudTime * 0.18), 0.45);
    g.restore();
    g.save();
    const focal = height / (2 * Math.tan(26 * PI / 180));
    for (let i = 0; i < sparks.length; i++) {
      const [u, v, r, s, q, distance] = sparks[i];
      const scale = focal / distance;
      const a = cx + u * scale;
      const b = cy + v * scale;
      if (a < -24 || a > span + 24 || b < -24 || b > height + 24) continue;
      const intensity = 0.56 + 0.44 * sin(t * (0.55 + 0.8 * q) + s);
      const sz = (0.36 + 0.83 * r * r) * Math.min(1.65, 12 / distance);
      g.globalAlpha = 0.21 + intensity * 0.73;
      if (i % 83 === 0) {
        const pulse = glimmer(t, i * 0.071 + 2);
        g.globalAlpha = 0.52 + 0.46 * pulse;
        star(g, a, b, 3.6 + r * r * 5.2 + pulse * 9, 0.14);
        halo(g, a, b, 10 + 12 * pulse, '#ffd3e68a');
      } else {
        if (i % 29 === 0) halo(g, a, b, sz * 6, '#fff4ddcc');
        g.fillStyle = i % 3 ? '#fffaf9' : '#d3e2ff';
        g.fillRect(a - sz / 2, b - sz / 2, sz * 1.25, sz * 1.25);
      }
    }
    g.restore();
    meteor(g, t);
  };
}
