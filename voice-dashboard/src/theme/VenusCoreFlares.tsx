import './venus-core-flares.css';

/** Surface shading, only mounted for Venus Horizon. */
export default function VenusCoreFlares() {
  return <span className="venus-core-flares" aria-hidden="true">
    <i className="venus-core-spin" />
    <i className="venus-core-clouds" />
    <i className="venus-core-detail" />
  </span>;
}
