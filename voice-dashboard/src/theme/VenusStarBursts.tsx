import type { CSSProperties } from 'react';
import './venus-star-bursts.css';

const directions = [
  [15,-72],[36,-60],[61,-44],[76,-15],[54,12],[27,25],
  [-12,-58],[-37,-47],[-60,-27],[-72,3],[-49,20],[-23,29],
  [8,-92],[53,-70],[92,-33],[83,21],[-51,-76],[-91,-13],
];

/** Decorative particles positioned outside the clipped planetary surface. */
export default function VenusStarBursts() {
  return <span className="venus-star-bursts" aria-hidden="true">
    {[0,1].map(group => <span className={`venus-star-burst venus-star-burst--${group}`} key={group}>
      <i className="venus-star-burst-glow" />
      {directions.map(([x,y],index) => <i className="venus-star-particle" key={index}
        style={{'--spark-x':`${group ? -x : x}px`,'--spark-y':`${group ? -y : y}px`,'--spark-size':`${index % 5 === 0 ? 5 : index % 3 === 0 ? 2 : 3}px`,'--spark-lag':`${(index % 5) * .08}s`} as CSSProperties} />)}
    </span>)}
  </span>;
}
