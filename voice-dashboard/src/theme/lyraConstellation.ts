import { disk, halo, star, glimmer } from './lyraLight';

const radians = Math.PI / 180;
// Sky & Telescope's Lyra figure (September 2021, p. 47). Approximate J2000
// right ascension and declination in degrees, brightest member of each pair.
// https://en.wikipedia.org/wiki/List_of_stars_in_Lyra
const stars = [
  [279.234, 38.783, 1], // Vega
  [281.095, 39.613, 0.44], // Epsilon
  [281.193, 37.605, 0.47], // Zeta (shared by the two shapes)
  [283.626, 36.899, 0.48], // Delta
  [284.736, 32.69, 0.63], // Sulafat
  [282.52, 33.363, 0.57], // Sheliak
].map(([ra, dec, size]) => ({
  x: (282.2 - ra) * Math.cos(36 * radians),
  y: 36.15 - dec,
  size,
}));

// A loose field of unresolved stars around the six anchors, with no chart lines.
// The fixed distribution keeps each point in place between scene transitions.
const dust = Array.from({ length: 108 }, (_, i) => {
  const angle = i * 2.39996;
  const r = Math.sqrt((i + 0.5) / 108);
  return {
    x: 1.25 * r * Math.cos(angle) + 0.45 * Math.sin(i * 1.84),
    y: 3.65 * r * Math.sin(angle),
    size: 0.013 + 0.016 * (0.5 + 0.5 * Math.sin(i * 5.36)),
  };
});

function paintConstellation(ctx: CanvasRenderingContext2D, t: number) {
  const { width, height } = ctx.canvas;
  const unit = Math.min(width / 10.4, height / 7.4);
  const angle = 0.66 + 0.018 * Math.sin(t * 0.08);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(angle);
  ctx.scale(unit, unit);

  // Haze and distant pinpoints move more slowly than the foreground stars.
  halo(ctx, 0.42, -1.32, 1.98, '#9582ff30');
  halo(ctx, -0.68, 1.65, 1.74, '#ff96ce2e');
  const dx = Math.sin(t * 0.08) * 0.18;
  const dy = Math.sin(t * 0.1) * 0.12;
  dust.forEach(({ x, y, size }, i) => {
    ctx.globalAlpha = 0.38 + 0.14 * Math.sin(0.53 * t + i * 2.3);
    disk(ctx, x + dx * 0.24, y + dy * 0.24, Math.max(size, 0.38 / unit), i % 3 ? '#fff5fa' : '#c5d8ff');
  });

  ctx.translate(dx, dy);
  stars.forEach(({ x, y, size }, i) => {
    const pulse = glimmer(t, i + 0.13);
    const twinkle = Math.sin(t * (1.13 + i * 0.13) + i * 4.2);
    const radius = size * (0.49 + 0.04 * twinkle + 0.21 * pulse);
    const tint = i === 0 ? '#89bcff' : i % 2 ? '#ffb7c9' : '#ceadff';
    ctx.globalAlpha = Math.min(1, 0.75 + 0.11 * twinkle + 0.46 * pulse);
    halo(ctx, x, y, radius * 2.28, tint + '56');
    halo(ctx, x, y, radius, tint + 'bf');
    halo(ctx, x, y, radius * 0.42, '#fff9f1ee');
    star(ctx, x, y, radius * ((i === 0 ? 1.34 : 0.69) + pulse * 0.83), 0.17 - angle);
    disk(ctx, x, y, Math.max(0.17 * radius, 1 / unit), '#fff');
  });
  ctx.restore();
}

export function createLyraConstellation() {
  return paintConstellation;
}
