import { blend, smooth } from './aureumMath';
const { sin, cos, max, min, abs, hypot } = Math;

// Tileable fractal noise. Baking the octaves also keeps the planetary seam invisible.
export function cloudField(noiseTable: Float32Array, gain = 1.04, falloff = 0.57) {
  function periodic(i: number, j: number, n: number) {
    const x = (i * n) / 512,
      y = (j * n) / 512,
      u = x | 0,
      v = y | 0,
      y0 = v * 256,
      y1 = ((v + 1) & (n - 1)) * 256;
    const x1 = (u + 1) & (n - 1),
      du = smooth(x - u);
    return blend(
      blend(noiseTable[y0 + u], noiseTable[y0 + x1], du),
      blend(noiseTable[y1 + u], noiseTable[y1 + x1], du),
      smooth(y - v),
    );
  }
  const tile = new Float32Array(512 * 512);
  for (let j = 0; j < 512; j++)
    for (let i = 0; i < 512; i++) {
      let f = 0,
        amp = gain;
      for (let n = 4; n <= 256; n *= 2) {
        f += amp * (periodic(i, j, n) - 0.5);
        amp *= falloff;
      }
      tile[j * 512 + i] = f;
    }
  return function cloud(x: number, y: number) {
    const u = Math.floor(x),
      v = Math.floor(y),
      du = x - u,
      dv = y - v;
    const a = (v & 511) * 512,
      b = ((v + 1) & 511) * 512,
      i = u & 511,
      h = (u + 1) & 511;
    return blend(blend(tile[a + i], tile[a + h], du), blend(tile[b + i], tile[b + h], du), dv);
  };
}

export function ramp(r: number[][]) {
  const lookup = new Float32Array(4096 * 3);
  for (let k = 0, m = 1; k < 4096; k++) {
    const z = k / 4095;
    while (z > r[m][0]) m++;
    const a = r[m - 1],
      b = r[m],
      v = (z - a[0]) / (b[0] - a[0]);
    for (let c = 0; c < 3; c++) lookup[3 * k + c] = blend(a[1 + c], b[1 + c], v);
  }
  return lookup;
}

// Width and height are multiples of the 32px displacement grid.
export function driftingSky(
  texture: Uint8ClampedArray,
  MW: number,
  MH: number,
  { shimmer = 1, speed = 1, fixedView = false } = {},
) {
  const mist = document.createElement('canvas'),
    atmosphere = mist.getContext('2d')!;
  mist.width = MW;
  mist.height = MH;
  const skyPaint = atmosphere.createImageData(MW, MH),
    sheet = skyPaint.data;

  const step = 32,
    columns = MW / step + 1;
  const nodes = new Float32Array((MH / step + 1) * columns * 3);
  let prevTime = -1,
    prevPhase = -1;
  // Advect the dust along the diagonal flow. Interpolate the changing wind field
  // on a coarse lattice and sample the cloud detail at full resolution.
  return function advection(time: number, e: number) {
    if (abs(prevTime - time) < 0.053 && abs(prevPhase - e) < 0.035) return mist;

    prevTime = time;
    prevPhase = e;

    // Slow the flow, not the frame cadence. A fixed view leaves only local cloud motion.
    const t = time * speed;
    const move = fixedView ? 1 : 1 - 0.081 * e - 0.016 * sin(t * 0.36);
    const pan = fixedView ? 0 : sin(t * 0.32);
    const tilt = fixedView ? 0 : e;
    let off = 0;
    for (let y = 0; y <= MH; y += step)
      for (let x = 0; x <= MW; x += step) {
        const u = x / MW - 0.5,
          v = y / MH - 0.58,
          r = hypot(u, v * 0.67);
        const a = sin(u * 8 + v * 4 + t * 0.41),
          b = cos(9 * v + u * 5 - t * 0.34),
          f = sin(u * 20 - v * 13 + t * 0.54);
        const wave = 0.5 + 0.5 * cos((u + v * 0.7) * 10 + 1.9 * a - t * 0.72);
        nodes[off++] =
          MW * (0.5 + 0.91 * u * move) - 13 * pan + 6 * a + 4 * b + 2 * f - 10 * v * tilt;
        nodes[off++] =
          MH * (0.58 + 0.89 * v * move) + 6 * pan + 8 * b - 3 * a + 2 * f + 17 * u * tilt;
        nodes[off++] =
          1 + shimmer * (-0.073 + 0.125 * wave + 0.055 * b + 0.06 * e * cos(r * 27 - 5 * e));
      }
    for (let y = 0; y < MH; y++) {
      const v = (y % step) / step;
      let i = ((y / step) | 0) * columns * 3;
      let x0 = blend(nodes[i], nodes[i + columns * 3], v),
        y0 = blend(nodes[i + 1], nodes[i + 1 + columns * 3], v);
      let lum = blend(nodes[i + 2], nodes[i + 2 + columns * 3], v),
        p = y * MW * 4;
      for (let j = 0; j < MW; j += step) {
        i += 3;
        const x1 = blend(nodes[i], nodes[i + columns * 3], v),
          y1 = blend(nodes[i + 1], nodes[i + 1 + columns * 3], v),
          l1 = blend(nodes[i + 2], nodes[i + 2 + columns * 3], v);
        const dx = (x1 - x0) / step,
          dy = (y1 - y0) / step,
          dl = (l1 - lum) / step;
        for (let m = 0; m < step; m++) {
          const x = min(MW - 1.01, max(0, x0)),
            z = min(MH - 1.01, max(0, y0));
          const f = x - (x | 0),
            g = z - (z | 0),
            q = ((x | 0) + (z | 0) * MW) * 4,
            q2 = q + MW * 4;
          for (let k = 0; k < 3; k++)
            sheet[p++] =
              lum *
              blend(
                blend(texture[q + k], texture[q + k + 4], f),
                blend(texture[q2 + k], texture[q2 + k + 4], f),
                g,
              );
          sheet[p++] = 255;
          x0 += dx;
          y0 += dy;
          lum += dl;
        }
        x0 = x1;
        y0 = y1;
        lum = l1;
      }
    }
    atmosphere.putImageData(skyPaint, 0, 0);
    return mist;
  };
}
