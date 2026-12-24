import { blend, clamp, smooth, seededNoise } from './aureumMath';

const { cos, sin, min, max, pow, sqrt, abs, PI: pi } = Math;
const tau = 2 * pi;

// Precompute the latitude, longitude and pearl veins once per mounted scene.
// Only the illumination and longitude offset change as the planet rotates.
export function createAureumPlanet() {
  const { random, noiseTable } = seededNoise();
  const px = document.createElement('canvas'),
    N = 256,
    S = 512;
  px.width = px.height = N;
  const map = px.getContext('2d')!,
    globe = map.createImageData(N, N),
    pixels = globe.data;

  function noise(u: number, v: number, period: number) {
    const i = Math.floor(u),
      j = Math.floor(v),
      a = smooth(u - i),
      b = smooth(v - j);
    const x0 = i & (period - 1),
      x1 = (i + 1) & (period - 1),
      y0 = (j & 255) * 256,
      y1 = ((j + 1) & 255) * 256;
    return blend(
      blend(noiseTable[y0 + x0], noiseTable[y0 + x1], a),
      blend(noiseTable[y1 + x0], noiseTable[y1 + x1], a),
      b,
    );
  }
  const marble = new Float32Array(S * S),
    metal = new Float32Array(S * S);
  function makeMarble() {
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const s = i / S,
          t = j / S,
          l = j * S + i;
        const wobble =
          0.25 * noise(4 * s, t * 9, 4) +
          0.11 * noise(8 * s, t * 22, 8) +
          0.044 * noise(16 * s, t * 25, 16) +
          0.018 * noise(32 * s, t * 54, 32);
        const u = s + 0.057 * sin(t * 15 + wobble * 21),
          v = t + wobble * 0.61;
        const strata = sin(46 * v + 1.9 * noise(8 * u, v * 17, 8) + 0.42 * sin(185 * v)) * 0.5 + 0.5;
        const cloud =
          0.5 * noise(u * 8, v * 12, 8) +
          0.24 * noise(u * 16, v * 34, 16) +
          0.16 * noise(u * 64, v * 85, 64) +
          0.1 * noise(u * 128, v * 212, 128);
        const vein = abs(0.58 * cloud + 0.22 * strata + 0.2 * noise(s * 4, t * 8, 4) - 0.49);
        marble[l] = clamp(cloud * 0.93 + strata * 0.32 - 0.13 + (random() - 0.5) * 0.08);
        metal[l] =
          (1 - smooth(vein * 46)) * (0.1 + 0.9 * smooth((cloud - 0.28) * 3.8)) + 0.065 * pow(strata, 14);
      }
  }
  const nx = new Float32Array(N * N),
    ny = new Float32Array(N * N),
    nz = new Float32Array(N * N);
  const uv = new Uint32Array(N * N),
    rim = new Float32Array(N * N),
    ids: number[] = [];
  function makeGlobe() {
    makeMarble();
    for (let k = 0; k < N * N; k++) {
      const x = (((k % N) + 0.5) * 2) / N - 1,
        y = ((Math.floor(k / N) + 0.5) * 2) / N - 1;
      const d = x * x + y * y;
      if (d > 1) continue;
      const z = sqrt(1 - d);
      const ax = 0.936 * x - 0.352 * y,
        ay = 0.352 * x + 0.936 * y;
      const lon = 0.5 + Math.atan2(ax, z) / tau,
        lat = 0.5 + Math.asin(ay) / pi;
      uv[k] = Math.floor(lat * (S - 1)) * S + Math.floor(lon * S);
      nx[k] = x;
      ny[k] = y;
      nz[k] = z;
      rim[k] = pow(1 - z, 3);
      ids.push(k);
      pixels[k * 4 + 3] = 255 * clamp((1 - d) * N * 0.32);
    }
  }
  function shade(time: number, e: number, angle: number) {
    const offset = (time * 9) % S,
      off = offset | 0,
      lerp = offset - off;
    const tilt = blend(1.16, 3.03, e),
      lx = cos(angle) * sin(tilt),
      ly = sin(angle) * sin(tilt),
      lz = cos(tilt);
    const c = 1 / max(0.15, sqrt(2 + 2 * lz)),
      hx = lx * c,
      hy = ly * c,
      hz = (1 + lz) * c;

    for (let n = 0; n < ids.length; n++) {
      const k = ids[n],
        x = nx[k],
        y = ny[k],
        z = nz[k],
        v = uv[k],
        row = v & ~511;
      const a = row + ((v + off) & 511),
        b = row + ((v + off + 1) & 511);
      const rock = marble[a] + (marble[b] - marble[a]) * lerp;
      const vein = metal[a] + (metal[b] - metal[a]) * lerp;
      const cosine = x * lx + y * ly + z * lz;
      const lit = smooth((cosine + 0.2 + 0.1 * (rock - 0.5)) * 1.22);
      const mid = smooth((cosine + 0.42) * 1.7);
      const highlight = max(0, x * hx + y * hy + z * hz);
      let h = highlight * highlight;
      h = h * h;
      h = h * h;
      h = h * h;
      const light = lit * (0.77 + 0.26 * rock),
        ambient = (0.76 - y * 0.33) * (0.3 + rock * 0.96) * (1 - e * 0.49);
      const sheen = rim[k] * (0.38 + 0.72 * e + lit * 0.4);
      const reflect = h * h * 55 + h * h * h * h * h * h * 125;
      const gild = clamp(vein * (0.25 + 0.75 * mid) * (0.4 + 0.6 * (1 - e)));

      const red = 6 + ambient * 25 + mid * 76 + light * 164 + sheen * 213;
      const green = 19 + ambient * 39 + mid * 56 + light * 156 + sheen * 146;
      const blue = 34 + ambient * 53 + mid * 32 + light * 141 + sheen * 73;
      const p = k * 4;
      pixels[p] = red + (183 + lit * 70 - red) * gild + reflect;
      pixels[p + 1] = green + (111 + lit * 95 - green) * gild + reflect;
      pixels[p + 2] = blue + (31 + lit * 65 - blue) * gild + reflect;
    }
    map.putImageData(globe, 0, 0);
  }
  const rays = Array.from({ length: 420 }, () => ({
    a: random() * tau,
    l: random(),
    k: random(),
    q: random() * tau,
  }));
  const sparks = Array.from({ length: 85 }, () => ({ u: random(), r: random(), q: random() * tau }));
  makeGlobe();

  return (ctx: CanvasRenderingContext2D, t: number, p: number, e: number) => {
    function blob(x: number, y: number, r: number, stops: [number, string][], squish = 1) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1, squish);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      stops.forEach(([t, col]) => grad.addColorStop(t, col));
      ctx.fillStyle = grad;
      ctx.fillRect(-r, -r, 2 * r, 2 * r);
      ctx.restore();
    }
    function disk(x: number, y: number, r: number, col: string | CanvasGradient) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, tau);
      ctx.fill();
    }
    function line(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      width: number,
      col: string | CanvasGradient,
    ) {
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    function arc(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
      width: number,
      col: string | CanvasGradient,
    ) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, rot, start, end);
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    function star(x: number, y: number, r: number, big = false) {
      ctx.save();
      ctx.translate(x, y);
      if (big) {
        blob(0, 0, r * 1.05, [
          [0, '#fff'],
          [0.09, '#fffef6'],
          [0.19, '#ffe99bdb'],
          [0.45, '#ffac335c'],
          [1, '#ff912800'],
        ]);
        blob(
          0,
          0,
          r * 3.3,
          [
            [0, '#fff'],
            [0.32, '#ffda80a6'],
            [1, '#d28b1c00'],
          ],
          0.022,
        );
      }
      for (let i = 0; i < 4; i++) {
        ctx.rotate(pi / 4);
        const radius = r * (i % 2 ? 0.94 : 0.47);
        const width = big ? r * 0.044 : r * 0.19;
        ctx.fillStyle = big ? '#fffef4' : i % 2 ? '#d3a246' : '#ffdb8a';
        ctx.beginPath();
        ctx.moveTo(-radius, 0);
        ctx.quadraticCurveTo(-width * 0.2, -width * 0.25, 0, -width);
        ctx.quadraticCurveTo(width * 0.2, -width * 0.25, radius, 0);
        ctx.quadraticCurveTo(width * 0.2, width * 0.25, 0, width);
        ctx.quadraticCurveTo(-width * 0.2, width * 0.25, -radius, 0);
        ctx.fill();
      }
      disk(0, 0, big ? r * 0.09 : r * 0.24, '#fff');
      ctx.restore();
    }
    function compass(t: number, e: number) {
      const alpha = 0.84 - 0.12 * e;
      ctx.globalAlpha = alpha;
      arc(0, 0, 1.68, 1.68, 0, 0, tau, 0.018, '#9b5b14');
      arc(0, 0, 1.68, 1.68, 0, 0, tau, 0.011, '#ffecac');
      arc(0, 0, 1.54, 1.54, 0, 0, tau, 0.004, '#a47125');
      arc(0, 0, 1.755, 1.755, 0, 0, tau, 0.006, '#ffefbf');
      const ph = t * 0.038;
      for (let i = 0; i < 120; i++) {
        const a = ph + (i * tau) / 120,
          x = cos(a),
          y = sin(a),
          r = i % 10 === 0 ? 1.555 : i % 5 === 0 ? 1.59 : 1.637;
        line(x * r, y * r, x * 1.667, y * 1.667, i % 10 === 0 ? 0.016 : 0.01, '#fff9d4');
      }
      ctx.globalAlpha = 1;
      for (let i = 0; i < 4; i++) {
        const a = -t * 0.079 + (i * pi) / 2 + 0.65;
        arc(0, 0, 1.71, 1.71, 0, a, a + 0.57, 0.012, '#be8d37');
        ctx.save();
        ctx.rotate(a);
        ctx.translate(1.68, 0);
        ctx.rotate(pi / 4);
        ctx.fillStyle = '#fff8dd';
        ctx.fillRect(-0.033, -0.033, 0.066, 0.066);
        ctx.lineWidth = 0.012;
        ctx.strokeStyle = '#9d6111';
        ctx.strokeRect(-0.033, -0.033, 0.066, 0.066);
        ctx.restore();
      }
    }
    function corona(t: number, e: number, phase: number) {
      const intensity = 0.82;
      ctx.save();
      ctx.globalAlpha = min(1, 0.34 + intensity * 0.75);
      blob(0, 0, 2.43, [
        [0, '#502c08'],
        [0.37, '#83551a'],
        [0.413, '#b4670e'],
        [0.46, '#efab38c2'],
        [0.59, '#fbc65861'],
        [0.8, '#ffeebb42'],
        [1, '#ffefca00'],
      ]);
      ctx.globalAlpha = (0.46 + 0.53 * e) * intensity;
      for (const b of rays) {
        const a = b.a + t * 0.034 + sin(t * 0.36 + b.q) * 0.035;
        const filament = 0.55 + 0.23 * sin(a * 6 - t * 0.8) + 0.2 * sin(a * 13 + t * 0.53);
        const len = (0.26 + b.l * b.l * 0.93) * (0.42 + e * 0.82) * filament;
        const x = cos(a),
          y = sin(a),
          f = 0.96 + len;
        ctx.beginPath();
        ctx.moveTo(x * 0.96, y * 0.96);
        ctx.quadraticCurveTo(
          x * (f + 0.96) * 0.5 - y * 0.09 * len,
          y * (f + 0.96) * 0.5 + x * 0.09 * len,
          x * f,
          y * f,
        );
        ctx.strokeStyle = b.k > 0.5 ? '#ffd47791' : b.k > 0.22 ? '#fffce6b0' : '#b5630b61';
        ctx.lineWidth = 0.003 + 0.012 * b.k;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      blob(0, 0, 1.4, [
        [0, '#ffd87c'],
        [0.69, '#ffffe2'],
        [0.716, '#fff9da'],
        [0.75, '#ffc63d9e'],
        [0.92, '#ffdf8f28'],
        [1, '#fff3ba00'],
      ]);
      for (let j = 0; j < 9; j++) {
        ctx.beginPath();
        for (let i = 0; i <= 180; i++) {
          const a = (tau * i) / 180,
            d =
              1.004 +
              (0.03 + 0.08 * e) *
                (0.44 +
                  0.28 * sin(15 * a + t * 1.19 + j * 0.63) +
                  0.12 * sin(31 * a - t * 2 + j * 0.34) +
                  0.16 * cos(42 * a - t + j));
          if (!i) ctx.moveTo(d, 0);
          else ctx.lineTo(d * cos(a), d * sin(a));
        }
        ctx.closePath();
        ctx.lineWidth = 0.005;
        ctx.strokeStyle = j % 2 ? '#fffeeee6' : '#d7871d83';
        ctx.stroke();
      }
      if (phase > 0) {
        for (let i = 0; i < 3; i++) {
          const u = (phase - i * 0.46) / 3.6;
          if (u < 0 || u > 1) continue;
          const r = 1 + 0.18 * u + 3.98 * (1 - (1 - u) * (1 - u));
          ctx.globalAlpha = pow(1 - u, 1.45) * intensity;
          arc(0, 0, r, r * (1 - u * 0.32), -0.17, 0, tau, 0.018, '#c48828');
          arc(0, 0, r + 0.04, r * (1 - u * 0.32) + 0.04, -0.17, 0, tau, 0.035, '#fffef8');
        }
      }
      ctx.globalAlpha = 1;
      for (const b of sparks) {
        const u = (b.u + t * 0.084) % 1,
          a = b.q + t * 0.11 + u * 0.3;
        const r = 1.06 + u * (1.15 + b.r + 0.45 * e) + max(0, min(1, phase * 0.7)) * e * 0.5;
        ctx.globalAlpha = 4 * u * (1 - u) * (0.5 + 0.43 * e);
        const x = r * cos(a),
          y = r * sin(a);
        if (b.r > 0.93) star(x, y, 0.05 + 0.032 * sin(t * 2.2 + a));
        else disk(x, y, 0.005 + b.r * 0.011, b.r > 0.5 ? '#a37628' : '#fff');
      }
      ctx.restore();
    }
    function band(t: number, front: boolean, e: number) {
      const twist = -0.28 + sin(t * 0.26) * 0.055,
        w = 2.11,
        h = 0.405 + sin(t * 0.43) * 0.105;
      ctx.save();
      ctx.rotate(twist);
      const a = front ? 0 : pi;
      const gold = ctx.createLinearGradient(-w, 0, w, 0);
      const metals = [
        '#a77528',
        '#fff2ab',
        '#b97920',
        '#fffbd6',
        '#dca345',
        '#936019',
        '#fff6bd',
        '#a3701f',
      ];
      metals.forEach((col, i) => gold.addColorStop(i / 7, col));
      arc(0, 0, w, h, 0, a, a + pi, 0.025, '#9454097a');
      arc(0, 0, w, h, 0, a, a + pi, 0.016, gold);
      arc(0, 0, w + 0.104, h + 0.045, 0, a, a + pi, 0.007, front ? '#bd8a3f' : '#c4994c');
      arc(0, 0, w - 0.13, h - 0.068, 0, a, a + pi, 0.004, front ? '#ffeda6' : '#c38e38');
      for (let i = 0; i < 3; i++) {
        const angle = (t * 0.58 + i * 2.13 + 0.4) % tau;
        if (sin(angle) >= 0 !== front) continue;
        const x = cos(angle) * w,
          y = sin(angle) * h,
          r = (i === 0 ? 0.092 : 0.052) * (1 + 0.26 * sin(angle));
        const bead = ctx.createRadialGradient(x - r * 0.36, y - r * 0.46, 0, x, y, r);
        ['#fff', '#ffe9a5', '#c99744', '#88551c', '#432710'].forEach((c, j) =>
          bead.addColorStop(j * 0.25, c),
        );
        blob(x, y, r * 2.3, [
          [0, '#fff7bd'],
          [1, '#ffc15400'],
        ]);
        disk(x, y, r, bead);
        if (i === 0) star(x - 0.28 * r, y - 0.48 * r, 0.12 + e * 0.05);
      }
      ctx.restore();
    }
    const { width, height } = ctx.canvas;
    const radius = min(width, height) * 0.198;
    const energy = 0.82,
      phase = p - 2.7;
    const angle =
      -2.28 + 1.64 * smooth((p - 0.3) / 3.3) + 0.12 * sin(t * 0.65) - 1.64 * smooth((p - 7.5) / 9.8);
    const show = smooth(phase * 3) * (1 - smooth((phase - 2.3) / 2));
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(radius, radius);
    compass(t, e);
    const lift = -0.039 * sin(t * 1.25);
    ctx.translate(0, lift);
    const scale = 1 + e * 0.064;
    ctx.scale(scale, scale);
    corona(t, e, phase);
    band(t, false, e);
    shade(t, e, angle);
    ctx.drawImage(px, -1, -1, 2, 2);
    arc(0, 0, 1, 1, 0, 0, tau, 0.011, '#ffe7a0');
    arc(0, 0, 1.018, 1.018, 0, angle - 0.88, angle + 0.75, 0.023, '#fffdf1');
    band(t, true, e);
    const lightPos = angle + 0.06 * sin(t * 0.51),
      f = cos(lightPos),
      g = sin(lightPos);
    const flare = 0.38 + energy * (0.2 + e * 0.43 + 0.16 * cos(t * 2.15) + 0.22 * show);
    star(f, g, flare, true);
    ctx.globalAlpha = 0.68;
    star(-f, -g, 0.108 + 0.059 * sin(t * 1.4), true);
    ctx.globalAlpha = 1;
    if (e > 0.1) {
      ctx.globalAlpha = e * energy;
      blob(-f * 0.63, -g * 0.63, 0.19, [
        [0, '#ffe5a02b'],
        [0.8, '#fad76d09'],
        [1, '#fac05500'],
      ]);
      arc(-f * 1.24, -g * 1.24, 0.06, 0.06, 0, 0, tau, 0.008, '#f7be621f');
    }
    ctx.restore();
  };
}
