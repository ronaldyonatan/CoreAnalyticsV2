export const clamp = (x: number) => Math.min(1, Math.max(0, x));
export function smooth(x: number) {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
}
export const blend = (a: number, b: number, k: number) => a + (b - a) * k;

// Both canvases use the same field throughout Lobby / Studio transitions.
export function seededNoise(seed = 6473) {
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return { random, noiseTable: Float32Array.from({ length: 65536 }, random) };
}
