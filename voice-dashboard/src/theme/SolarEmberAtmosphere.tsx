import { useEffect, useMemo, useRef, useState } from 'react';
import './solar-ember-atmosphere.css';
import { atmosphereClock } from './atmosphereClock';
import { paintSolarWind } from './solarTexture';
import { useThemeCanvas } from './useThemeCanvas';

export default function SolarEmberAtmosphere({ paused = false }: { paused?: boolean }) {
  const clock = useMemo(atmosphereClock, []);
  const [texture, setTexture] = useState<{ buffer: CanvasRenderingContext2D; source: ImageData; frame: ImageData }>();
  const flowTime = useRef(0);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const source = document.createElement('canvas');
      source.width = 300;
      source.height = 190;
      const buffer = source.getContext('2d');
      if (!buffer || !paintSolarWind(source)) return;
      setTexture({
        buffer,
        source: buffer.getImageData(0, 0, source.width, source.height),
        frame: buffer.createImageData(source.width, source.height),
      });
    }, 260);
    return () => window.clearTimeout(timer);
  }, []);

  const drawWind = useMemo(() => {
    let lastFrame = 0;
    return (context: CanvasRenderingContext2D, now: number, moving: boolean) => {
      if (!texture) return;
      if (moving && lastFrame) flowTime.current += Math.min(now - lastFrame, .06);
      lastFrame = moving ? now : 0;
      const { width, height } = context.canvas;
      const phase = flowTime.current * .23;
      const { buffer, source, frame } = texture;
      // Sample each column at its own fractional displacement for a continuous wave.
      const rowStride = source.width * 4;
      for (let column = 0; column < source.width; column++) {
        const x = column / source.width;
        const wave = .071 * Math.sin(x * 8 - phase) + .036 * Math.sin(x * 14 - phase * 1.31 + 1.4);
        const offset = -wave * source.height;
        const shift = Math.floor(offset);
        const fraction = offset - shift;
        for (let row = 0; row < source.height; row++) {
          const top = Math.max(0, Math.min(source.height - 1, row + shift));
          const bottom = Math.max(0, Math.min(source.height - 1, row + shift + 1));
          const destination = row * rowStride + column * 4;
          const start = top * rowStride + column * 4;
          const end = bottom * rowStride + column * 4;
          for (let channel = 0; channel < 4; channel++) {
            const value = source.data[start + channel];
            frame.data[destination + channel] = value + (source.data[end + channel] - value) * fraction;
          }
        }
      }
      buffer.putImageData(frame, 0, 0);
      context.clearRect(0, 0, width, height);
      context.drawImage(buffer.canvas, 0, 0, width, height);
    };
  }, [texture]);
  const wind = useThemeCanvas(drawWind, paused, 480, 300);
  return <div className="solar-ember-atmosphere" style={clock} data-paused={paused || undefined} aria-hidden="true">
    <i className="solar-ember-nebula" />
    <i className="solar-ember-haze" />
    <canvas ref={wind} className="solar-ember-wind" data-ready={texture ? '' : undefined} />
    <i className="solar-ember-stars" />
  </div>;
}
