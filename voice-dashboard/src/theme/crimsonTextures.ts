import type { LightWave } from './crimsonFlare';

// A shared, seamless noise field keeps the per-frame work independent of
// octave count. The sky and the rotating atmosphere sample it at different scales.
const unit = (n: number) => Math.max(0, Math.min(1, n));
const mix = (a: number, b: number, t: number) => a + t * (b - a);
const smooth = (n: number) => n * n * (3 - 2 * n);
const TAU = 2 * Math.PI;
let field: Float32Array | undefined;

function cloudField() {
  if (field) return field;
  let seed = 36425;
  const noise = Float32Array.from({ length: 65536 }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  });
  field = new Float32Array(512 * 512);
  for (let size = 8, weight = .49; size <= 256; size *= 2, weight *= .52) {
    const mask = size - 1;
    for (let y = 0; y < 512; y++) {
      const v = y * size / 512;
      const row = Math.floor(v), ty = smooth(v - row);
      const a = row * size, b = ((row + 1) & mask) * size;
      for (let x = 0; x < 512; x++) {
        const u = x * size / 512;
        const p = Math.floor(u), q = (p + 1) & mask, tx = smooth(u - p);
        field[y * 512 + x] += weight * mix(mix(noise[a + p], noise[a + q], tx),
          mix(noise[b + p], noise[b + q], tx), ty);
      }
    }
  }
  return field;
}

function sample(map: Float32Array, x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y);
  const a = (j & 511) << 9, b = ((j + 1) & 511) << 9;
  const p = i & 511, q = (i + 1) & 511;
  return mix(mix(map[a + p], map[a + q], x - i), mix(map[b + p], map[b + q], x - i), y - j);
}

// The two gas currents distort each other. Their bright folds move along
// the diagonal dust lane, while the darker gaps stay translucent.
export function paintGas(image: ImageData, time: number, wave: LightWave | null) {
  const map = cloudField();
  const { width, height, data } = image;
  const dx = 430 / width, dy = 236 / height;
  const wind = time * 6, tide = Math.sin(time * .43) * 11;
  for (let y = 0, i = 0; y < height; y++) {
    const v = y * dy;
    for (let x = 0; x < width; x++, i += 4) {
      const u = x * dx;
      const lane = v + u * .38 - 207;
      const warp = sample(map, u * .72 - wind, v * .8 + wind * .38) - .5;
      const fold = sample(map, u + wind * .65 + warp * 80, lane * 1.35 + warp * 90 + tide) - .5;
      const offset = lane + 100 * warp + 40 * fold;
      const gas = sample(map, u * 1.6 - wind * 1.9 + 77 * fold, offset * 2.1 + 42 * warp + 70);
      const envelope = 1 / (1 + offset * offset * .00052);
      const core = offset + 20 * (gas - .55);
      const filament = 1 / (1 + core * core * .045);
      const density = unit(.42 + (gas - .48) * 1.55 + fold * .82);
      let light = density * (.52 + filament * .62) * envelope;
      if (wave && wave.strength) {
        // Light echoes catch the bright filaments first, leaving empty sky dark.
        const distance = Math.sqrt((x - wave.x) ** 2 + (y - wave.y) ** 2);
        const edge = (distance - wave.radius + fold * 22) / (width * .054);
        light += Math.min(.9, 2.05 * light / (1 + edge * edge)) * wave.strength;
      }
      data[i] = 147 + 126 * light;
      data[i + 1] = 18 + 112 * light;
      data[i + 2] = 53 + 65 * light;
      data[i + 3] = 10 * envelope + 124 * light;
    }
  }
}

const ruby = [[25,4,15], [62,10,31], [113,20,47], [169,47,64], [220,115,99], [255,209,165]];
const diameter = 344;
const circumference = 1024;

// Build a cylindrical cloud map and a front hemisphere lookup once.
// Advancing longitude turns the surface without rotating the light source.
function createGlobe() {
  const map = cloudField();
  const texture = new Uint8ClampedArray(circumference * diameter * 3);
  const projection = new Float32Array(diameter * diameter * 5);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = diameter;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(diameter, diameter);
  const rows: {start: number; shear: number}[] = [];
  for (let y = 0; y < diameter; y++) {
    const b = (y + .5) * 2 / diameter - 1;
    const radius = Math.sqrt(1 - b * b);
    const start = Math.ceil((1 - radius) * diameter / 2 - .5);
    const v = 190 + 175 * Math.asin(b);
    rows.push({ start, shear: 8 * Math.cos(b * 10) });
    for (let x = 0; x < circumference; x++) {
      const u = x * 512 / circumference;
      const warp = sample(map, u, v * .8) - .5;
      const curl = sample(map, u + 72 * warp, v + 50 * warp + 150) - .5;
      const f = sample(map, u * 2 + 88 * warp, v * 1.8 + 110 * curl + 45 * warp);
      const w = sample(map, u * 4 + 50 * f, v * 4 + 75 * f);
      const score = 5 * unit((f - .26) * 1.42 + w * .24 + .09 * Math.sin(12 * f + v * .13 + w * 2));
      const k = Math.min(4, Math.floor(score));
      const offset = (y * circumference + x) * 3;
      for (let c = 0; c < 3; c++) texture[offset + c] = mix(ruby[k][c], ruby[k + 1][c], score - k);
    }
    for (let x = start; x < diameter - start; x++) {
      const a = (x + .5) * 2 / diameter - 1;
      const z = Math.sqrt(Math.max(0, radius * radius - a * a));
      const i = y * diameter + x, p = i * 5;
      const rim = (1 - z) ** 3.2, light = unit(.58 - .55 * b - .24 * a);
      const glint = unit(-.17 * a - .68 * b + .714 * z) ** 14;
      projection[p] = circumference * (.5 + Math.atan2(a, z) / TAU);
      projection[p + 1] = .09 + 1.02 * unit(-.28 * a - .84 * b + .48 * z + .13) ** .75;
      projection[p + 2] = rim * (131 + 169 * light) + 71 * glint + 9;
      projection[p + 3] = rim * (39 + 188 * light) + 58 * glint + 2;
      projection[p + 4] = rim * (64 + 128 * light) + 53 * glint + 9;
      image.data[i * 4 + 3] = 255 * unit(z * z * 90);
    }
  }
  return (time: number) => {
    const pixels = image.data;
    for (let y = 0; y < diameter; y++) {
      const { start, shear } = rows[y];
      const spin = time * 30 + shear * Math.sin(time * .36);
      const row = y * circumference;
      for (let x = start; x < diameter - start; x++) {
        const i = y * diameter + x, p = i * 5;
        const longitude = projection[p] - spin, u = Math.floor(longitude);
        const left = (row + (u & (circumference - 1))) * 3;
        const right = (row + ((u + 1) & (circumference - 1))) * 3;
        for (let c = 0; c < 3; c++) {
          pixels[i * 4 + c] = mix(texture[left + c], texture[right + c], longitude - u)
            * projection[p + 1] + projection[p + 2 + c];
        }
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  };
}

let renderGlobe: ReturnType<typeof createGlobe> | undefined;

export function globeAt(time: number) {
  renderGlobe ??= createGlobe();
  return renderGlobe(time);
}
