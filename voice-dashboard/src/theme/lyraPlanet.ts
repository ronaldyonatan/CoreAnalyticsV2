import { blend as mix, clamp as sat, smooth, seededNoise } from './aureumMath';
import { cloudField, ramp } from './daylightSky';
import { disk, halo, star, glimmer } from './lyraLight';

const { sin, cos, PI, min, sqrt, pow, exp } = Math;
const tau = PI * 2;
function stops(gradient: CanvasGradient, colors: [number, string][]) {
  for (const [offset, c] of colors) gradient.addColorStop(offset, c);
  return gradient;
}
function moon(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.save();
  g.translate(x, y);
  g.scale(r, r);
  halo(g, 0, 0, 1.8, '#fef3ec55');
  const f = stops(g.createRadialGradient(-0.49, -0.74, 0, -0.53, -0.68, 1.56), [
    [0, '#fff7ec'],
    [0.21, '#ffddc7'],
    [0.42, '#d58d9f'],
    [0.52, '#65324e'],
    [0.67, '#28203f'],
    [0.95, '#190f2c'],
    [1, '#402344'],
  ]);
  disk(g, 0, 0, 1, f);
  g.strokeStyle = '#ffbcb7';
  g.lineWidth = 0.036;
  g.beginPath();
  g.arc(0, 0, 1, 2.79, 5.32);
  g.stroke();
  g.restore();
}

// Cache the read-only map, not the output canvas. During a handoff two
// independent renderers may be visible at once.
let surfaceBands: Uint16Array | undefined;
export function createLyraPlanet() {
  // Clouds wrapping around a rotating gas giant.
  const gas = ramp([
    [0, 71, 38, 87],
    [0.23, 129, 54, 115],
    [0.39, 203, 82, 137],
    [0.54, 245, 136, 169],
    [0.66, 255, 178, 184],
    [0.79, 255, 214, 206],
    [0.93, 255, 246, 221],
    [1, 255, 253, 245],
  ]);
  const tw = 768,
    th = 384;
  function prepareBands() {
    const bands = new Uint16Array(tw * th);
    const { noiseTable } = seededNoise(83192);
    const cloud = cloudField(noiseTable, 1, 0.555);
    for (let y = 0, k = 0; y < th; y++)
      for (let x = 0; x < tw; x++) {
        let u = (x * 512) / tw,
          v = (y / th - 0.5) * 256;
        const vortex = (a: number, b: number, r: number) => {
          const X = u - a,
            Y = (v - b) * 2.2,
            d = (X * X + Y * Y) / (r * r),
            f = 3.6 * exp(-d);
          u = a + cos(f) * X - sin(f) * Y;
          v = b + (sin(f) * X + cos(f) * Y) / 2.2;
        };
        vortex(195, -31, 21);
        vortex(264, 28, 17);
        vortex(325, -9, 9);
        vortex(141, 7, 10);
        const n = cloud(u * 2, v * 5),
          m = cloud(u * 4 + 31 * n, v * 12 + 55 * n),
          q = cloud(8 * u + 25 * m, 18 * v + 16 * m);
        const a = v + 3.6 * n + 1.63 * m + 0.75 * q + 0.8 * sin(0.34 * v + 5.3 * n);
        const r =
          0.57 +
          0.144 * sin(0.24 * a + 1.6) +
          0.065 * sin(0.66 * a) +
          0.038 * sin(1.89 * a) +
          0.045 * cos(3.1 * a + n) +
          0.11 * n +
          0.18 * m +
          0.068 * q;
        bands[k++] = 3 * ((4095 * sat(r)) | 0);
      }
    return bands;
  }
  const bands = (surfaceBands ??= prepareBands());
  const N = 300,
    world = document.createElement('canvas');
  world.width = N;
  world.height = N;
  const wc = world.getContext('2d')!,
    surf = wc.createImageData(N, N);
  const map = new Float32Array(N * N * 9);
  const sinTilt = 0.237,
    cosTilt = sqrt(1 - sinTilt * sinTilt);
  let pixels = 0;
  function sphere() {
    for (let j = 0, k = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = ((i + 0.5) / N) * 2 - 1,
          y = ((j + 0.5) / N) * 2 - 1;
        const rr = x * x + y * y;
        if (rr >= 1) continue;
        const z = sqrt(1 - rr),
          lat = y * cosTilt - z * sinTilt,
          lon = Math.atan2(x, z * cosTilt + y * sinTilt);
        const noon = -0.42 * x - 0.858 * y - 0.306 * z;
        const light = smooth((noon + 0.22) / 0.72),
          bounce = pow(sat(0.5 * x + 0.84 * y), 2.5);
        const air = pow(1 - z, 2.9),
          sun = sat(0.17 + 0.87 * noon);
        const radiant = pow(sun, 6) * air;
        const row = min(th - 1, (th * (0.5 + Math.asin(lat) / PI)) | 0);
        map[k++] = 4 * (i + j * N);
        map[k++] = tw * (0.5 + lon / tau);
        map[k++] = row * tw;
        map[k++] = sat(((1 - rr) * N) / 3);
        map[k++] = 0.094 + 0.82 * light + 0.131 * bounce + 0.045 * sun;
        map[k++] = 6 + 39 * bounce + air * (165 + 134 * sun) + radiant * 42;
        map[k++] = 7 + 11 * bounce + air * (83 + 142 * sun) + radiant * 98;
        map[k++] = 32 + 47 * bounce + air * (116 + 42 * sun) + radiant * 96;
        map[k++] = sun * sun * (0.08 + 0.9 * air);
        pixels++;
      }
  }
  sphere();
  function shade(t: number, e: number) {
    const d = surf.data,
      drift = (t * tw) / 42;
    for (let i = 0, k = 0; i < pixels; i++) {
      const p = map[k++] | 0,
        u = (map[k++] + drift) % tw,
        row = map[k++],
        alpha = map[k++];
      const light = map[k++],
        red = map[k++],
        green = map[k++],
        blue = map[k++],
        glow = map[k++] * (0.58 + 0.86 * e);
      const x = u | 0,
        f = u - x,
        a = bands[row + x],
        b = bands[row + ((x + 1) % tw)];
      d[p] = red + light * mix(gas[a], gas[b], f) + 140 * glow;
      d[p + 1] = green + light * mix(gas[a + 1], gas[b + 1], f) + 115 * glow;
      d[p + 2] = blue + light * mix(gas[a + 2], gas[b + 2], f) + 102 * glow;
      d[p + 3] = 255 * alpha;
    }
    wc.putImageData(surf, 0, 0);
  }

  // Keep the dawn concentrated along one limb. The two moons cross at different
  // inclinations, with the planet itself occluding them on the far side.
  return (g: CanvasRenderingContext2D, t: number) => {
    const flare = glimmer(t, 0) + 0.52 * glimmer(t, 3);
    const e = sat(0.22 + 0.68 * flare + 0.09 * sin(0.79 * t + sin(0.21 * t)));
    const { width, height } = g.canvas;
    g.clearRect(0, 0, width, height);
    shade(t, e);
    const tilt = -0.33 + 0.037 * sin(0.144 * t),
      r = min(width, height) * 0.267;
    const a = -2.1 + 0.14 * sin(t * 0.19) + 0.065 * sin(t * 0.317),
      sx = cos(a) * (1.045 + 0.037 * e),
      sy = sin(a) * (1.045 + 0.037 * e);
    g.save();
    g.translate(width / 2, height / 2);
    g.scale(r, r);
    g.rotate(tilt);
    halo(g, 0, 0, 1.73, '#ff93c08c');
    halo(g, sx, sy, 1.12 + 0.65 * e, '#ff8c8399');
    const theta = 0.47 + 0.218 * t,
      q = 3.89 + 0.109 * t;
    const mx = 1.44 * cos(theta),
      my = 0.688 * sin(theta);
    const nx = 1.69 * cos(q),
      ny = 0.84 * sin(q);
    if (sin(theta) < 0) moon(g, mx, my, 0.067);
    if (sin(q) < 0) moon(g, nx, ny, 0.108);
    const atmosphere = stops(g.createRadialGradient(0, 0, 0.975, 0, 0, 1.32), [
      [0, '#ffe1c4de'],
      [0.09, '#ff94a99c'],
      [0.23, '#f765a455'],
      [0.49, '#eb538927'],
      [1, '#ea628600'],
    ]);
    disk(g, 0, 0, 1.32, atmosphere);
    g.drawImage(world, -1, -1, 2, 2);
    g.lineWidth = 0.01;
    g.strokeStyle = '#ffedd6';
    g.beginPath();
    g.arc(0, 0, 1, a - 0.77, a + 0.91);
    g.stroke();
    if (sin(theta) >= 0) moon(g, mx, my, 0.067);
    if (sin(q) >= 0) moon(g, nx, ny, 0.108);
    g.rotate(-tilt);
    const X = sx * cos(tilt) - sy * sin(tilt),
      Y = sx * sin(tilt) + sy * cos(tilt);
    g.save();
    g.translate(X, Y);
    g.globalCompositeOperation = 'screen';
    halo(g, 0, 0, 0.76 + e * 0.5, '#ff7f74c3');
    halo(g, 0, 0, 0.24 + 0.28 * e, '#ffeecddb');
    g.save();
    g.scale(1, 0.049);
    halo(g, 0, 0, 1.01 + 0.67 * e, '#ffb38ae2');
    g.restore();
    g.save();
    g.scale(1, 0.014);
    halo(g, 0, 0, 1.02 + 0.69 * e, '#fffde8d6');
    g.restore();
    g.save();
    g.scale(0.18, 1);
    halo(g, 0, 0, 0.38 + 0.21 * e, '#ffb48974');
    g.restore();
    // A narrow blue-white diffraction spike crosses the warm sunrise.
    g.save();
    g.rotate(0.23);
    g.scale(0.032, 1);
    halo(g, 0, 0, 0.44 + e * 0.53, '#c3d8ffef');
    g.restore();
    star(g, 0, 0, 0.31 + 0.32 * e, 0.23);
    disk(g, 0, 0, 0.041 + 0.042 * e, '#fff');
    g.globalAlpha = 0.59 * e;
    halo(g, -X * 1.52, -Y * 1.52, 0.102, '#f9ac8b99');
    halo(g, -X * 1.73, -Y * 1.73, 0.19, '#9fc5f852');
    g.restore();
    g.restore();
  };
}
