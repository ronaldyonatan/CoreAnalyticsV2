import { useContext, useState } from 'react';
import { INDONESIAN_MODULES, STUDIO_MODULES } from './modules';
import StudioIcon from './StudioIcon';
import DataUniverseGuide from './DataUniverseGuide';
import type { StudioModule, StudioModuleId } from './modules';
import { coraOrbState } from '../theme/orbState';
import { LoginIdleCore } from '../LoginPortal';
import coreLogo from '../../img/logohorizontal.png';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { VoiceControlContext } from '../components/VoiceCommandToggle';

const modules = STUDIO_MODULES.filter(({ id }) => id !== 'overview' && id !== 'explorer' && id !== 'jobs');
const hasForensics = modules.some(({ id }) => id === 'forensics');

// The curves meet the inside edges of the cards on a 1000 × 560 stage.
const routes: Partial<Record<StudioModuleId, string>> = {
  connections: 'M 500 290 L 500 90',
  datasets: hasForensics ? 'M 481 284 C 411 269 391 101 299 101 L 280 101'
                         : 'M 481 284 C 411 269 391 168 299 168 L 280 168',
  pipelines: hasForensics ? 'M 465 325 C 401 280 391 280 322 280 L 300 280'
                          : 'M 465 345 C 401 392 391 392 322 392 L 300 392',
  forensics: 'M 482 367 C 403 381 388 459 302 459 L 280 459',
  charts: 'M 517 286 C 590 268 625 101 707 101 L 725 101',
  designer: 'M 536 325 C 601 280 637 280 688 280 L 705 280',
  scheduler: 'M 517 369 C 597 381 618 459 710 459 L 730 459',
};

function ModuleCard({module, index, indonesian, onSelect, onHighlight}: {
  module: StudioModule;
  index: number;
  indonesian: boolean;
  onSelect: (id: StudioModuleId, origin: HTMLElement) => void;
  onHighlight: (id: StudioModuleId | null) => void;
}) {
  const {id, status} = module;
  const text = indonesian ? INDONESIAN_MODULES[id] ?? module : module;
  const statusLabel = status === 'preview' ? (indonesian ? 'PRATINJAU' : 'PREVIEW') :
    status === 'available' ? (indonesian ? 'TERSEDIA' : 'AVAILABLE') : (indonesian ? 'SEGERA HADIR' : 'COMING SOON');
  return <button type="button" data-tour={`studio-${id}`} className={`studio-command-card studio-command-card--${id}`}
    onClick={event => onSelect(id, event.currentTarget)}
    onMouseEnter={() => onHighlight(id)} onMouseLeave={() => onHighlight(null)}
    onFocus={() => onHighlight(id)} onBlur={() => onHighlight(null)}>
    <span className="studio-command-node-icon"><StudioIcon module={module} /><i aria-hidden="true" /></span>
    <span className="studio-command-card-copy">
      <span className="studio-node-index">0{index} / DATA STUDIO</span>
      <strong>{text.label}</strong>
      <small>{text.description}</small>
      <span className={`studio-node-status${status !== 'planned' ? ' is-available' : ''}`}><i />{statusLabel}</span>
    </span>
    <span className="studio-command-arrow" aria-hidden="true">↗</span>
  </button>;
}

export default function DataStudioOverview({ allowed, onSelect, paused = false }: { allowed: (id: StudioModuleId) => boolean; onSelect: (id: StudioModuleId, origin: HTMLElement) => void; paused?: boolean }) {
  const {language} = useSpotlightLanguage();
  const visible = modules.filter(module => allowed(module.id));
  const hasSlides=visible.some(module=>module.id==='presentations');
  const paths = hasSlides ? {...routes,
    charts:'M 517 286 C 590 235 625 67 707 67 L 725 67',
    designer:'M 536 325 C 601 266 637 209 688 209 L 705 209',
    presentations:'M 536 345 C 601 345 637 351 688 351 L 705 351',
    scheduler:'M 517 369 C 597 381 618 493 710 493 L 730 493',
  } : routes;
  const voice = useContext(VoiceControlContext);
  const coraWake = voice?.coraWake ?? 'idle';
  const [highlighted, setHighlighted] = useState<StudioModuleId | null>(null);
  return <div className="studio-command">
    <div className="studio-command-heading"><div><img className="studio-command-brand" src={coreLogo} alt="CoreAnalytics"/><div className="studio-command-eyebrow"><span /> DATA STUDIO / {language === 'id' ? 'PUSAT KENDALI' : 'COMMAND CENTER'}</div>
      <div className="du-title">
        <h1>{language === 'id' ? 'Semesta data Anda' : 'Your data universe'}<span>.</span></h1>
        <DataUniverseGuide modules={visible} language={language} onSelect={onSelect}/>
      </div>
      <p>{language === 'id' ? 'Hubungkan, kelola, dan jelajahi data dalam satu ruang kerja.' : 'Connect, organize and explore your data from one workspace.'}</p></div></div>
    <div className={`studio-command-stage studio-command-stage--left3-right3 studio-module-stage${hasForensics ? ' has-forensics' : ''}${hasSlides?' has-slides':''}`}>
      <svg className="studio-network" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true">
        {visible.map(({ id }) => <g key={id} className={`studio-network-route${highlighted === id ? ' is-highlighted' : ''}`}>
          <path className="studio-network-track" d={paths[id]} />
          <path className="studio-network-pulse" d={paths[id]} />
        </g>)}
      </svg>
      <div className={`studio-orb-area${coraWake === 'listening' ? ' is-cora-listening' : ''}`} aria-hidden="true">
        <LoginIdleCore paused={paused} motionRate={0.75} state={coraOrbState(coraWake, voice?.isListening)} />
        <div className="studio-orb-caption"><span>CORE ANALYTICS / DATA STUDIO</span><strong>DATA COMMAND</strong><small>CONNECT · PROCESS · EXPLORE</small></div>
      </div>
      {visible.map((module, index) => <ModuleCard key={module.id} module={module} index={index + 1}
        onSelect={onSelect} onHighlight={setHighlighted} indonesian={language === 'id'} />)}
    </div>
  </div>;
}
