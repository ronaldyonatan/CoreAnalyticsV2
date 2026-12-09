export function smooth(edge: number, end: number, value: number) {
  const normalized = Math.max(0, Math.min(1, (value - edge) / (end - edge)));
  return normalized * normalized * (3 - 2 * normalized);
}

function grain(x: number, y: number) {
  const hash = Math.imul(x + 127, 374761393) + Math.imul(y + 329, 668265263);
  return ((Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 0) & 0xffff) / 65535;
}

export function noise(x: number, y: number) {
  const column = Math.floor(x);
  const row = Math.floor(y);
  const u = smooth(0, 1, x - column);
  const v = smooth(0, 1, y - row);
  const a = grain(column, row) * (1 - u) + grain(column + 1, row) * u;
  const b = grain(column, row + 1) * (1 - u) + grain(column + 1, row + 1) * u;
  return a * (1 - v) + b * v;
}

let windTexture: ImageData | undefined;

/** Paint a translucent cloud of plasma once. The sky moves it with CSS. */
export function paintSolarWind(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) return false;
  if (!windTexture) {
    const { width, height } = canvas;
    const image = context.createImageData(width, height);
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const x = column / width;
        const y = row / height;
        const center = .76 - .29 * Math.sin((x - .12) * 2.85) + .087 * Math.sin(x * 6.3);
        const offset = y - center + .13 * (noise(x * 4.7 + 7, y * 3.6) - .5);
        const u = x * 6 + .85 * noise(x * 3.5, y * 4.2 + 9);
        const v = offset * 11.8 + 2.4 * noise(x * 4.9 + 1, y * 4.4);
        const density = .53 * noise(u, v) + .30 * noise(u * 2.75, v * 2.1 + 8) + .17 * noise(u * 5.8, v * 4.8);
        const cloud = Math.exp(-((offset / .24) ** 2)) * smooth(.29, .79, density);
        const wisps = Math.exp(-(((offset + .19) / .16) ** 2)) * smooth(.48, .86, density);
        const edges = smooth(.04, .46, x) * (1 - smooth(.86, 1, x)) *
          smooth(0, .18, y) * (1 - smooth(.82, 1, y));
        const light = cloud + wisps * .27;
        const index = (row * width + column) * 4;
        image.data[index] = 240 + 15 * light;
        image.data[index + 1] = 94 + 112 * light;
        image.data[index + 2] = 41 + 68 * light;
        image.data[index + 3] = 116 * light * edges;
      }
    }
    windTexture = image;
  }
  context.putImageData(windTexture, 0, 0);
  return true;
}
