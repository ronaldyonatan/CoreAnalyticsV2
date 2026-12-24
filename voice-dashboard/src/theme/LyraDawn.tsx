import { useDaylightCanvas } from './useDaylightCanvas';
import { createLyraPlanet } from './lyraPlanet';
import { createLyraSky } from './lyraSky';
import { createLyraConstellation } from './lyraConstellation';
import './lyra-dawn.css';

export function LyraAtmosphere({ paused = false }: { paused?: boolean }) {
  const ref = useDaylightCanvas(createLyraSky, paused, 1152, 768);
  const constellation = useDaylightCanvas(createLyraConstellation, paused, 960, 704);
  return <div className="lyra-sky" aria-hidden="true">
    <canvas ref={ref} className="lyra-nebula" />
    <canvas ref={constellation} className="lyra-constellation" />
  </div>;
}

export function LyraCore({ paused = false }: { paused?: boolean }) {
  const ref = useDaylightCanvas(createLyraPlanet, paused, 640, 640);
  return <div className="login-solaris-core lyra-core" aria-hidden="true">
    <div className="login-solaris-core-shell lyra-core__sphere" />
    <canvas ref={ref} />
  </div>;
}
