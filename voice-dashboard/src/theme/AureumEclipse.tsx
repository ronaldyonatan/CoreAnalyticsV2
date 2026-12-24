import { useDaylightCanvas } from './useDaylightCanvas';
import { createAureumPlanet } from './aureumPlanet';
import { createAureumSky } from './aureumSky';
import './aureum-eclipse.css';

export function AureumAtmosphere({ paused = false }: { paused?: boolean }) {
  const ref = useDaylightCanvas(createAureumSky, paused, 960, 640);
  return <div className="aureum-sky" aria-hidden="true"><canvas ref={ref} /></div>;
}

export function AureumCore({ paused = false }: { paused?: boolean }) {
  const ref = useDaylightCanvas(createAureumPlanet, paused, 880, 880);
  return <div className="login-solaris-core aureum-core" aria-hidden="true">
    <div className="login-solaris-core-shell aureum-core__sphere" />
    <canvas ref={ref} />
  </div>;
}
