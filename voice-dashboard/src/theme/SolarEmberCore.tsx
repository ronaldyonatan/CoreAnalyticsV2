import { drawSolarEmber } from './solarEmberStorm';
import { useThemeCanvas } from './useThemeCanvas';
import './solar-ember-core.css';

export default function SolarEmberCore({ paused = false }: { paused?: boolean }) {
  const canvas = useThemeCanvas(drawSolarEmber, paused, 540, 540);
  return <div className="login-solaris-core solar-ember-core" data-paused={paused || undefined} aria-hidden="true">
    <div className="solar-ember-core__radiance" />
    <div className="login-solaris-core-shell solar-ember-core__shell">
      <div className="solar-ember-core__disk" />
    </div>
    <canvas ref={canvas} className="solar-ember-core__plasma" />
  </div>;
}
