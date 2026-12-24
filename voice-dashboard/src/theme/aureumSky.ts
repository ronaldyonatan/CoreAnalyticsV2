import { blend, clamp, smooth, seededNoise } from './aureumMath';
import { cloudField, ramp, driftingSky } from './daylightSky';

const { sin, cos } = Math;

// Bake the nebula layers and their rim lighting once, then displace them
// with a low-resolution wind field instead of rebuilding the noise per frame.
export function createAureumSky() {
  const { noiseTable, random } = seededNoise();
  function firmament(W: number, H: number) {
    const cloud = cloudField(noiseTable);
    function bell(x: number) {
      return Math.exp(-x * x);
    }
    const palette = [
      [0, 96, 111, 131],
      [0.25, 151, 167, 183],
      [0.46, 197, 211, 224],
      [0.64, 229, 235, 240],
      [0.84, 252, 249, 241],
      [1, 255, 254, 250],
    ];
    const sun = [
      [0, 166, 117, 54],
      [0.19, 203, 149, 71],
      [0.35, 230, 183, 106],
      [0.52, 247, 212, 149],
      [0.7, 255, 223, 162],
      [0.85, 255, 242, 204],
      [1, 255, 253, 241],
    ];
    const blue = ramp(palette),
      gold = ramp(sun);
    const color = new Uint8ClampedArray(4 * W * H);
    for (let j = 0; j < H; j++) {
      const y = j / H;
      for (let i = 0; i < W; i++) {
        const x = i / W - 0.5;
        const u = 630 * x + 84 * y,
          v = 520 * y + 220 * x;
        const q = cloud(u * 0.57, v * 0.81),
          m = cloud(u * 0.81 + 163, v + 113);
        const a = u + 41 * q + 23 * m,
          b = v + 58 * m - 21 * q;
        const w = cloud(a, b),
          n = cloud(a * 1.47 + 129, b * 1.78 + 29 * w);
        const mass = 0.39 * q + 0.34 * m + 0.26 * w + 0.12 * n;
        const sweep = y - 0.57 + 0.56 * x + 0.105 * sin(9 * x) + 0.174 * mass + 0.023 * w;
        const ridge = bell(sweep * 8.9);
        const shore = bell((sweep + 0.107) * 8);
        // A second, broken cloud bank catches sunlight along its upper edge.
        const bank = sweep + 0.085 + 0.062 * n + 0.035 * q;
        const veil = bell(bank * 21) * smooth(0.63 + w + 0.45 * m);
        const rim = bell((bank + 0.022) * 64) * smooth(0.48 + w + n);
        const shade =
          0.81 +
          mass * 0.29 +
          0.07 * cos(y * 9 + x * 5) -
          0.64 * shore -
          0.18 * ridge +
          0.1 * w -
          0.16 * bell((sweep - 0.18) * 5) +
          0.15 * bell((y - 0.03) * 5);
        const fract = cloud(a * 1.45 + 162, 888 * sweep + 0.4 * b + 36 * n);
        const mix = smooth(0.78 * ridge + 0.32 * bell(sweep * 4) + 0.38 * mass + 0.15 * fract + 0.49 * veil);
        const lava =
          0.40 - 0.18 * veil +
          0.68 * mass +
          0.14 * w +
          0.21 * bell((sweep + 0.04) * 21) +
          0.09 * sin(27 * sweep) +
          0.14 * fract;
        const i1 = 3 * ((4095 * clamp(shade)) | 0),
          i2 = 3 * ((4095 * clamp(lava)) | 0);
        const pos = 4 * (j * W + i);
        const depth = shore * (1 - mix) * smooth(0.55 - 1.1 * mass);
        for (let c = 0; c < 3; c++) {
          const pearl = blend(blue[i1 + c], palette[0][c + 1] * 0.48, depth * 0.56);
          const cloudColor = blend(pearl, gold[i2 + c], mix);
          color[pos + c] = blend(cloudColor, sun[5][c + 1], 0.63 * rim);
        }
        color[pos + 3] = 255;
      }
    }
    return color;
  }
  const width = 672,
    height = 448;
  const advection = driftingSky(firmament(width, height), width, height, {
    fixedView: true, shimmer: 0.32,
  });

  // A stationary light source above the right edge. Only the light passing
  // through each opening varies, so there is no camera movement.
  const rays = Array.from({ length: 13 }, () => ({
    slope: 0.3 + random() * 1.03, spread: 0.012 + random() ** 2 * 0.11,
    phase: random() * 6.28, strength: 0.06 + random() * 0.18,
  }));
  const dust = Array.from({ length: 143 }, () => [
    random(),
    (random() + random() - 1) * 0.31,
    random(),
    random() * Math.PI * 2,
  ]);
  return (ctx: CanvasRenderingContext2D, t: number) => {
    // Keep the sky independent of the orb's pulse. The wind varies smoothly
    // without reversing or resetting when the planet enters its next cycle.
    const wind = 0.36 * t + 1.35 * sin(0.071 * t) + 0.74 * sin(0.1137 * t);
    const mist = advection(wind, 0);
    const { width, height } = ctx.canvas;
    ctx.drawImage(mist, 0, 0, width, height);
    ctx.save();
    ctx.save();
    ctx.scale(width, height);
    ctx.globalCompositeOperation = 'screen';
    // Shearing a feathered strip keeps the light shafts soft at any aspect ratio.
    for (const ray of rays) {
      ctx.save();
      ctx.transform(1, 0, -ray.slope, 1, 0.96 - 0.1 * ray.slope, 0);
      const light = ctx.createLinearGradient(-ray.spread, 0, ray.spread, 0);
      light.addColorStop(0, '#ffdf8800');
      light.addColorStop(0.46, '#ffedb7');
      light.addColorStop(1, '#fff7d000');
      ctx.fillStyle = light;
      ctx.globalAlpha = ray.strength * (0.8 + 0.2 * sin(ray.phase + t * (0.07 + ray.spread)));
      ctx.fillRect(-ray.spread, 0, ray.spread * 2, 1);
      ctx.restore();
    }
    ctx.restore();
    for (const [origin, offset, size, angle] of dust) {
      const x = ((origin + t * (0.0025 + size * 0.004)) % 1) - 0.5;
      const y = 0.57 - 0.56 * x - 0.105 * sin(9 * x) + offset + 0.012 * sin(t * 0.21 + angle + x * 7);
      const px = (x + 0.5) * width, py = y * height;
      if (size > 0.82) {
        const pulse = (0.5 + 0.5 * sin(angle + t * (0.29 + angle * 0.09))) ** 16;
        const radius = 4 + pulse * 10;
        const glow = ctx.createRadialGradient(px, py, 0, px, py, radius);
        glow.addColorStop(0, '#fffffc');
        glow.addColorStop(0.24, '#ffeaaf88');
        glow.addColorStop(1, '#ffc25000');
        ctx.globalAlpha = 0.3 + 0.68 * pulse;
        ctx.fillStyle = glow;
        ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
        if (pulse > 0.1) {
          ctx.globalAlpha = pulse * 0.87;
          ctx.fillStyle = '#fffef0';
          ctx.fillRect(px - radius * 0.55, py - 0.4, radius * 1.1, 0.8);
          ctx.fillRect(px - 0.4, py - radius * 0.55, 0.8, radius * 1.1);
        }
      }
      ctx.globalAlpha = 0.34 + 0.24 * cos(angle + t * (0.34 + size * 0.51));
      ctx.fillStyle = angle < 1.5 ? '#9b6419' : '#fffceb';
      ctx.beginPath();
      ctx.arc(px, py, 0.26 + size * 0.93, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };
}
