import './venus-atmosphere.css';
import { atmosphereClock } from './atmosphereClock';
import { useMemo } from 'react';

/** Shared, lightweight Venus sky for login and workspace surfaces. */
export default function VenusAtmosphere({ paused = false }: { paused?: boolean }) {
  const clock = useMemo(atmosphereClock, []);
  return <div className="venus-atmosphere" style={clock} data-paused={paused || undefined} aria-hidden="true">
    <i className="venus-atmosphere-nebula" />
    <i className="venus-atmosphere-clouds" />
    <i className="venus-atmosphere-depth" />
    <i className="venus-atmosphere-sweep" />
    <i className="venus-atmosphere-stardust" />
  </div>;
}
