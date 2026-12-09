import { useMemo } from 'react';
import { atmosphereClock } from './atmosphereClock';
import './saturn-atmosphere.css';

export default function SaturnAtmosphere({ paused = false }: { paused?: boolean }) {
  const clock = useMemo(atmosphereClock, []);
  return <div className="saturn-atmosphere" style={clock} data-paused={paused || undefined} aria-hidden="true">
    <i className="saturn-atmosphere__haze" /><i className="saturn-atmosphere__stars" /><i className="saturn-atmosphere__dust" />
  </div>;
}
