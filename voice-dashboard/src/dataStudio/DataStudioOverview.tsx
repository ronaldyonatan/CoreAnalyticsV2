import { useContext, useState } from 'react';
import { STUDIO_MODULES } from './modules';
import StudioIcon from './StudioIcon';
import type { StudioModule, StudioModuleId } from './modules';
import { coraOrbState } from '../theme/orbState';
import { LoginIdleCore } from '../LoginPortal';
import coreLogo from '../../img/logohorizontal.png';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { VoiceControlContext } from '../components/VoiceCommandToggle';

export const INDONESIAN_MODULES: Record<string, {label:string; description:string}> = {
  forensics:{label:'Data Forensics',description:'Pantau pemeriksaan dan tinjau perubahan historis'},
  connections:{label:'Koneksi',description:'Kelola sumber data Anda'}, datasets:{label:'Dataset',description:'Katalog, pratinjau, dan jelajahi data'},
  pipelines:{label:'ETL & Pipeline',description:'Rancang ETL, pantau proses dan hasil'}, charts:{label:'Pustaka Chart',description:'Kelola chart yang dapat digunakan kembali'},
  designer:{label:'Perancang Dashboard',description:'Buat dashboard secara visual'}, scheduler:{label:'Penjadwalan',description:'Kelola jadwal, tugas dan riwayat proses'},
};

// Organic, staggered command-center layout inspired by the original 4/3 orbital arrangement.
// Keep six non-duplicated modules, with Scheduler independent on the right and the orb central.
// Routes follow the staggered card centers on a 1000 x 560 SVG stage; hidden in compact mode.
const NODE_PATHS: Record<string, string> = {
  connections: 'M 481 239 C 411 224 391 101 299 101 L 280 101',
  datasets: 'M 465 277 C 401 274 391 252 322 252 L 300 252',
  forensics: 'M 484 325 C 420 415 370 489 307 491 L 282 491',
  pipelines: 'M 482 322 C 410 349 388 448 302 448 L 280 448',
  charts: 'M 517 241 C 590 223 625 134 707 134 L 725 134',
  designer: 'M 536 282 C 601 293 637 319 688 319 L 705 319',
  scheduler: 'M 517 324 C 586 349 618 476 710 476 L 730 476',
};

function ModuleCard({ module, index, onSelect, onHighlight, indonesian }: { module: StudioModule; index: number; onSelect: (id: StudioModuleId, origin: HTMLElement) => void; onHighlight: (id: StudioModuleId | null) => void; indonesian:boolean }) {
  const text = indonesian ? INDONESIAN_MODULES[module.id] ?? module : module;
  return <button type="button" data-tour={`studio-${module.id}`} className={`studio-command-card studio-command-card--${module.id}`} onClick={event => onSelect(module.id, event.currentTarget)} onMouseEnter={() => onHighlight(module.id)} onMouseLeave={() => onHighlight(null)} onFocus={() => onHighlight(module.id)} onBlur={() => onHighlight(null)}>
    <span className="studio-command-node-icon"><StudioIcon module={module} /><i aria-hidden="true" /></span>
    <span className="studio-command-card-copy"><span className="studio-node-index">0{index} / DATA STUDIO</span><strong>{text.label}</strong><small>{text.description}</small><span className={`studio-node-status${module.status !== 'planned' ? ' is-available' : ''}`}><i />{indonesian ? (module.status === 'preview' ? 'PRATINJAU' : module.status === 'available' ? 'TERSEDIA' : 'SEGERA HADIR') : (module.status === 'preview' ? 'PREVIEW' : module.status === 'available' ? 'AVAILABLE' : 'COMING SOON')}</span></span>
    <span className="studio-command-arrow" aria-hidden="true">↗</span>
  </button>;
}

export default function DataStudioOverview({ onSelect, paused = false }: { onSelect: (id: StudioModuleId, origin: HTMLElement) => void; paused?: boolean }) {
  const {language} = useSpotlightLanguage();
  const voice = useContext(VoiceControlContext);
  const coraWake = voice?.coraWake ?? 'idle';
  const [highlighted, setHighlighted] = useState<StudioModuleId | null>(null);
  const modules = STUDIO_MODULES.filter(module => module.id !== 'overview' && module.id !== 'explorer' && module.id !== 'jobs');
  return <div className="studio-command">
    <div className="studio-command-heading"><div><img className="studio-command-brand" src={coreLogo} alt="CoreAnalytics"/><div className="studio-command-eyebrow"><span /> DATA STUDIO / {language === 'id' ? 'PUSAT KENDALI' : 'COMMAND CENTER'}</div><h1>{language === 'id' ? 'Semesta data Anda' : 'Your data universe'}<span>.</span></h1><p>{language === 'id' ? 'Hubungkan, kelola, dan jelajahi data dalam satu ruang kerja.' : 'Connect, organize and explore your data from one workspace.'}</p></div></div>
    <div className={`studio-command-stage studio-command-stage--left3-right3${modules.some(module => module.id === 'forensics') ? ' has-forensics' : ''}${highlighted ? ' has-highlight' : ''}`}>
      <svg className="studio-network" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true">{modules.map(module => <g key={module.id} className={`studio-network-route${highlighted === module.id ? ' is-highlighted' : ''}`}><path className="studio-network-track" d={NODE_PATHS[module.id]} /><path className="studio-network-pulse" d={NODE_PATHS[module.id]} /></g>)}</svg>
      <div className={`studio-orb-area${coraWake === 'listening' ? ' is-cora-listening' : ''}`} aria-label="Data Studio command center"><div className="studio-core-reticle" aria-hidden="true"><i /><i /><i /><i /></div><LoginIdleCore paused={paused} motionRate={0.75} state={coraOrbState(coraWake, voice?.isListening)} /><div className="studio-orb-caption"><span>CORE ANALYTICS / DATA STUDIO</span><strong>DATA COMMAND</strong><small>CONNECT · PROCESS · EXPLORE</small></div></div>
      {modules.map((module, index) => <ModuleCard key={module.id} module={module} index={index + 1} onSelect={onSelect} onHighlight={setHighlighted} indonesian={language === 'id'} />)}
    </div>
  </div>;
}
