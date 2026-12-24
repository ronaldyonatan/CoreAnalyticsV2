type Context = CanvasRenderingContext2D;
export function disk(g: Context, x: number, y: number, r: number, color: string | CanvasGradient) {
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}

export function halo(g: Context, x: number, y: number, r: number, color: string) {
  const light = g.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, color);
  light.addColorStop(1, color.slice(0, 7) + '00');
  disk(g, x, y, r, light);
}

export function star(g: Context, x: number, y: number, r: number, angle = 0) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  halo(g, 0, 0, r * 1.5, '#ffe6cc86');
  const beam = g.createLinearGradient(0, 0, r, 0);
  beam.addColorStop(0, '#fff');
  beam.addColorStop(0.32, '#fffbf3f0');
  beam.addColorStop(1, '#ffeff100');
  g.fillStyle = beam;
  g.beginPath();
  for (let k = 0; k < 4; k++) {
    g.rotate(Math.PI / 2);
    g.moveTo(0, -r * 0.22);
    g.quadraticCurveTo(r * 0.04, -r * 0.022, r, 0);
    g.quadraticCurveTo(r * 0.04, r * 0.022, 0, r * 0.22);
  }
  g.fill();
  disk(g, 0, 0, 0.072 * r, '#fff');
  g.restore();
}

// Smooth, independently timed flares. The same scene time gives the same
// light across page transitions, without a timer or per-frame randomness.
export function glimmer(t: number, seed: number) {
  const phase = t * (0.53 + 0.19 * Math.sin(seed)) + seed * 2.39;
  const wave = Math.cos(phase + 1.12 * Math.sin(0.219 * t + seed * 5.17));
  const strength = 0.72 + 0.28 * Math.cos(0.371 * t + seed * 3.67);
  return strength * (0.5 + 0.5 * wave) ** 6;
}
