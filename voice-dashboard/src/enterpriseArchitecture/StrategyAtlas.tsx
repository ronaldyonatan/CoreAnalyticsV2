import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { LoginIdleCore } from '../LoginPortal';
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { useTheme } from '../theme/ThemeContext';
import loginGatewayStyles from '../design-system/components/styles/login-gateway.css?raw';

const auroraOrbStart = loginGatewayStyles.indexOf('.aurora-orb-visual {');
const auroraOrbEnd = loginGatewayStyles.indexOf('           SOLARIS AZURE LOGIN', auroraOrbStart);
const auroraOrbStyles = auroraOrbStart >= 0 && auroraOrbEnd > auroraOrbStart
  ? loginGatewayStyles.slice(auroraOrbStart, loginGatewayStyles.lastIndexOf('/*', auroraOrbEnd))
  : '';

export const nodes = [
  { id: 'renstra', short: 'Renstra', title: 'Renstra 5 Tahun', note: 'Arah strategis', x: 11, y: 59, icon: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15' },
  { id: 'kpi', short: 'Corporate KPI', title: 'Corporate KPI', note: 'Target tahunan', x: 28, y: 30, icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18m0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 4v2' },
  { id: 'annual', short: 'Annual RKAT', title: 'Annual RKAT', note: 'Activity & budget', x: 50, y: 64, icon: 'M5 4h14v17H5zM9 4V2h6v2M9 9h6m-6 4h6m-6 4h4' },
  { id: 'unit', short: 'Konsolidasi', title: 'Unit & Konsolidasi RKAT', note: 'Cabang & corporate', x: 72, y: 30, icon: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4' },
  { id: 'finance', short: 'P&L', title: 'P&L Projection', note: 'Proyeksi finansial', x: 89, y: 59, icon: 'M3 3v18h18M7 16l4-5 4 2 5-7M16 6h4v4' },
  { id: 'cascade', short: 'KPI Cascading', title: 'KPI Cascading', note: 'Sampai individu', x: 66, y: 75, icon: 'M7 4v10a5 5 0 0 0 5 5h5M7 9h10M7 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4M19 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4M19 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4' },
  { id: 'project-management', short: 'Project', title: 'Project Management', note: 'Gantt & task', x: 34, y: 75, icon: 'M3 7h18v13H3zM8 7V4h8v3M3 12h18m-11 0v2h4v-2' },
] as const;
const availableWorkspaces = new Set(['renstra', 'kpi', 'annual', 'project-management']);
export type Workspace = 'atlas' | 'template' | typeof nodes[number]['id'] | 'activity' | 'budget' | 'coa' | 'project';
// Each leg travels for 1.5 seconds and leaves a brief pause at the destination.
const legInterval = 1.7;
const legTravel = 1.5;
const paths = [
  'M110 295 Q175 138 280 150',
  'M280 150 Q410 150 500 320',
  'M500 320 Q590 150 720 150',
  'M720 150 Q824 138 890 295',
  'M890 295 Q820 428 660 375',
  'M660 375 Q500 465 340 375',
];

export function StrategyAtlas({ canOpen, year, start, counts, paused, onNavigate }: {
  canOpen: (page: Workspace) => boolean; year: number; start: number; counts: number[]; paused: boolean; onNavigate: (page: Workspace, origin?: Element) => void;
}) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const nodeText: Record<string, [string, string, string]> = { renstra:['Five-year strategic plan','Strategic plan','Strategic direction'], kpi:['Corporate KPI','Corporate KPI','Annual targets'], annual:['Annual RKAT','Annual RKAT','Activities & budget'], unit:['Unit & RKAT consolidation','Consolidation','Branches & corporate'], finance:['P&L Projection','P&L','Financial projection'], cascade:['KPI Cascading','KPI Cascading','Individual targets'], 'project-management':['Project Management','Project','Gantt & tasks'] };
  const [focus, setFocus] = useState<number | null>(null);
  const { themeId } = useTheme();
  return <>
    {themeId === 'aurora' && <style>{`@scope (.ea-theme-orb) { ${auroraOrbStyles} }`}</style>}
    <header className="ea-intro">
      <div className="ea-intro-content"><div><p className="ea-kicker">CoreAnalytics / Strategy Atlas</p><h1>Where Strategy Connects.</h1>
        <p>{en ? 'Explore the connections between company strategy, annual planning, financial projections, and individual KPIs.' : 'Jelajahi hubungan strategi perusahaan, perencanaan tahunan, proyeksi keuangan, dan KPI individu.'}</p></div>
      <div className="ea-period"><strong>{start} — {start + 4}</strong><span>Renstra · RKAT {year}</span></div></div>
    </header>
    <section className="ea-atlas" aria-label="Strategic Flightpath">
      <span className="ea-flight-label">Strategic Flightpath / {year}</span>
      <div className="ea-stars" aria-hidden="true"><i /><i /></div>
      <svg className="ea-flight" viewBox="0 0 1000 500" preserveAspectRatio="none" aria-hidden="true">
        {paths.map((d, i) => <g key={d} className={focus === i || focus === i + 1 ? 'ea-path-focus' : ''}>
          <path className="ea-track" d={d} />
          <path pathLength="100" className="ea-energy" style={{ '--delay': `${i * legInterval}s` } as CSSProperties} d={d} />
        </g>)}
      </svg>
      <div className="ea-orb" aria-hidden="true">
        <div className="ea-ring ea-ring-solid"><i /></div><div className="ea-ring ea-ring-dotted"><i /></div>
        <div className="ea-ring ea-ring-dashed"><i /></div>
        <div className="ea-theme-orb"><LoginIdleCore paused={paused} motionRate={0.75} /></div>
      </div>
      {nodes.map((node, i) => availableWorkspaces.has(node.id) && !canOpen(node.id) ? null : <button type="button" key={node.id} data-ea-node={node.id}
        aria-label={availableWorkspaces.has(node.id) ? (en ? nodeText[node.id][0] : node.title) : `${en ? nodeText[node.id][0] : node.title} · ${en ? 'coming soon' : 'tersedia nanti'}`}
        title={availableWorkspaces.has(node.id) ? (en ? nodeText[node.id][0] : node.title) : `${en ? nodeText[node.id][0] : node.title} · ${en ? 'coming soon' : 'tersedia nanti'}`}
        disabled={!availableWorkspaces.has(node.id)}
        className={`ea-node ${node.id === 'annual' ? 'is-central' : ''} ${focus !== null && focus !== i ? 'is-subdued' : ''}`}
        style={{ '--x': `${node.x}%`, '--y': `${node.y}%`, '--delay': `${i === 0 ? 0 : (i - 1) * legInterval + legTravel}s` } as CSSProperties}
        onMouseEnter={() => setFocus(i)} onMouseLeave={() => setFocus(null)} onFocus={() => setFocus(i)}
        onBlur={() => setFocus(null)} onClick={event => onNavigate(node.id, event.currentTarget.querySelector('svg') ?? event.currentTarget)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={node.icon} /></svg>
        <strong><span className="ea-node-full">{en ? nodeText[node.id][0] : node.title}</span><span className="ea-node-short" aria-hidden="true">{en ? nodeText[node.id][1] : node.short}</span></strong><small>{en ? nodeText[node.id][2] : node.note}</small>
      </button>)}
    </section>
    <footer className="ea-atlas-footer"><dl className="ea-summary">{(en ? ['Strategic objectives', 'Corporate KPI', 'Activities', 'Cascaded KPIs'] : ['Sasaran Renstra', 'Corporate KPI', 'Activities', 'KPI turunan']).map((label, i) =>
      <div key={label}><dt>{label}</dt><dd>{counts[i]}</dd></div>)}</dl>
    {canOpen('renstra') && <section className="ea-next"><div><h2>{en ? 'Start with strategic direction' : 'Mulai dari arah strategis'}</h2><p>{en ? 'Review strategic objectives before planning KPIs and the annual budget.' : 'Tinjau sasaran Renstra sebelum menyusun KPI dan RKAT.'}</p></div><button type="button" onClick={() => onNavigate('renstra')}>{en ? 'Open strategic plan' : 'Buka Renstra'} →</button></section>}</footer>
  </>;
}
