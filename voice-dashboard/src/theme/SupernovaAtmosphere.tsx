import { useMemo } from 'react';
import { atmosphereClock } from './atmosphereClock';
import './supernova-atmosphere.css';

export default function SupernovaAtmosphere({ paused = false }: { paused?: boolean }) {
  const clock = useMemo(atmosphereClock, []);
  return <div className="supernova-atmosphere" style={clock} data-paused={paused || undefined} aria-hidden="true">
    <i className="supernova-nebula" /><i className="supernova-dust" />
    <i className="supernova-pressure" /><i className="supernova-wave supernova-wave--one" /><i className="supernova-wave supernova-wave--two" />
    <i className="supernova-ejecta supernova-ejecta--one" /><i className="supernova-ejecta supernova-ejecta--two" /><i className="supernova-ejecta supernova-ejecta--three" />
    <i className="supernova-stars" />
  </div>;
}
