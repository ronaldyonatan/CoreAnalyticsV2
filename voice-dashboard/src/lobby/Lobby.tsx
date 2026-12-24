import SaasAdmin, {AdminButton, OrganizationRegistry} from './SaasAdmin';
import DataNotifications, {type AlertTarget} from '../components/DataNotifications';
import TaskWorkspace from './TaskWorkspace';
import { Building2, LogOut, PanelsTopLeft, PlayCircle, Speech } from 'lucide-react';
import { useCallback, useContext, useRef, useState } from 'react';
import coreLogo from '../../img/logohorizontal.png';
import { coraOrbState } from '../theme/orbState';
import { LoginIdleCore } from '../LoginPortal';
import type { AuthenticatedUser } from '../LoginPortal';
import MyAccount from '../components/MyAccount';
import VoiceCommandGuide from '../components/VoiceCommandGuide';
import { VoiceControlContext } from '../components/VoiceCommandToggle';
import WorkspaceTools, {type WorkspaceProfile} from '../components/WorkspaceTools';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import FolderShell from './FolderShell';
import UserManagement from '../management/UserManagement';
import GroupManagement from '../management/GroupManagement';
import './lobby.css';

type LobbyProps = {
  organization?:{
    profile:WorkspaceProfile;
    nodes:(LobbyNode|null)[];
    controls:React.ReactNode;
    paused:boolean;
  };
  name: string; canStudio: boolean; onStudio: (target?:AlertTarget) => void; onDashboards: (origin:DOMRect | null) => void;
  user: AuthenticatedUser | null; authorizedRoutes: string[]; activeRoute: string; onPasswordChanged: () => void; onLogout: () => void;
  onOrganizationLogin?: () => void;
  onUsers?: () => void; onGroups?: () => void; onTour?: () => void; onArchitecture?: () => void; architectureEntering?: boolean; architectureReturning?: 'travel' | 'handoff' | null;
};
export type LobbyNode = { id: string; label: string; description: string; symbol: string; action: () => void; pendingLabel?: string; comingSoon?: false } | { id: string; label: string; description: string; comingSoon: true };
// Symmetric side rows; the seventh announcement has its own axial route.
const paths = [
  'M 481 239 C 411 224 391 101 299 101 L 280 101',
  'M 465 280 C 401 280 391 280 322 280 L 300 280',
  'M 482 322 C 410 349 388 459 302 459 L 280 459',
  'M 517 241 C 590 223 625 101 707 101 L 725 101',
  'M 536 280 C 601 280 637 280 688 280 L 705 280',
  'M 517 324 C 586 349 618 459 710 459 L 730 459',
  'M 500 250 L 500 38',
];
const positions = ['connections', 'datasets', 'pipelines', 'charts', 'designer', 'scheduler', 'architecture'];
const crownPaths = paths.map((path, index) => index < 6 ? path.replace(/^(M \d+ )(\d+)/, (_, prefix, y) => prefix + (Number(y) + 45)) : path);
const fivePaths = [...paths.slice(0, 3),
  'M 517 241 C 590 223 625 168 707 168 L 725 168',
  'M 517 324 C 586 349 618 392 688 392 L 705 392',
];

function ArchitectureIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 22 8 12 13 2 8 12 3Z"/><path d="m2 12 10 5 10-5M2 16l10 5 10-5"/><path d="M12 6v4m-2-2h4"/></svg>;
}

export default function Lobby({ organization, onOrganizationLogin, name, canStudio, onStudio, onDashboards, user, authorizedRoutes, activeRoute, onPasswordChanged, onLogout, onUsers, onGroups, onTour, onArchitecture, architectureEntering = false, architectureReturning = null }: LobbyProps) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const voice = useContext(VoiceControlContext);
  const coraWake = voice?.coraWake ?? 'idle';
  const [folder, setFolder] = useState<'account'|'users'|'groups'|'voice'|'workspace'|'saas'|null>(null);
  const [workspaceDirty,setWorkspaceDirty]=useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const folderOrigin = useRef<DOMRect | null>(null);
  const folderClose = useRef<(() => void) | null>(null);
  const closeFolder = () => {setFolder(null);setFolderBusy(false);setWorkspaceDirty(false);};
  const requestFolderClose = useCallback(() => {folderClose.current?.();}, []);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const voiceInStage = !onUsers;
  // For users without both management permissions, keep the six-card
  // Lobby by using the existing toolbar Tour action instead of its card.
  const tourInToolbar = !onUsers && !onGroups && canStudio && !!onTour;
  const tourInStage = !!onTour && (!onGroups || !canStudio) && !tourInToolbar;
  const canTasks=authorizedRoutes.includes('ea_project_management');
  const canDesign=authorizedRoutes.includes('studio_designer');
  const localAdmin=import.meta.env.VITE_LOCAL_ORGANIZATIONS==='YES_LOCAL_ONLY' && !organization && !!onGroups;
  const registryAdmin=import.meta.env.VITE_NATIVE_REGISTRY==='enabled' && !localAdmin && !organization && !!onGroups;
  const workspaceEnabled=import.meta.env.VITE_STUDIO_PRESENTATION_DESIGNER==='YES_LOCAL_ONLY';
  const workspaceNode: LobbyNode|null = !workspaceEnabled
    ? {id:'workspace',label:'Workspace',description:en?'Organize projects and tasks in one place':'Kelola proyek dan tugas dalam satu tempat',comingSoon:true}
    : canTasks || canDesign ? {id:'workspace',label:'Workspace',symbol:'▤',action:()=>setFolder('workspace'),
        description:[canTasks&&(en?'Tasks across projects':'Tugas lintas proyek'),canDesign&&'Presentation Designer'].filter(Boolean).join(' · ')} : null;
  const nodes: (LobbyNode | null)[] = organization?.nodes ?? [
    authorizedRoutes.includes('dashboard_folder') ? { id: 'dashboards', label: en?'Dashboards':'Dasbor', description: en?'Explore your dashboards and insights':'Jelajahi dashboard dan insight Anda', symbol: '▦', action: () => onDashboards(null) } : null,
    authorizedRoutes.includes('my_account') ? { id: 'account', label: en?'My Account':'Akun Saya', description: en?'Manage profile and security':'Kelola profil dan keamanan', symbol: '◎', action: () => setFolder('account') } : null,
    onUsers ? { id: 'users', label: en?'Users':'Pengguna', description: en?'Manage application users':'Kelola pengguna aplikasi', symbol: '♙', action: () => setFolder('users') } : {id:'voice',label:en?'Voice commands':'Perintah suara',description:en?'Explore available voice commands':'Lihat pilihan perintah suara yang tersedia',symbol:'◉',action:() => setFolder('voice')},
    canStudio ? { id: 'studio', label: 'Data Studio', description: en?'Connect, process and visualize data':'Hubungkan, olah dan visualisasikan data', symbol: '◈', action: onStudio } : workspaceNode,
    onGroups ? { id: 'groups', label: en?'Groups & access':'Grup & akses', description: en?'Manage groups and permissions':'Kelola grup dan izin akses', symbol: '◉', action: () => setFolder('groups') } : canStudio ? workspaceNode : onTour ? {id:'tour',label:en?'Application tour':'Tur aplikasi',description:en?'Learn to navigate your workspace':'Pelajari cara menjelajahi ruang kerja',symbol:'▷',action:onTour} : null,
    onGroups && canStudio ? workspaceNode : tourInStage && (canStudio && !onGroups || !canStudio && onGroups) ? {id:'tour',label:en?'Application tour':'Tur aplikasi',description:en?'Learn to navigate your workspace':'Pelajari cara menjelajahi ruang kerja',symbol:'▷',action:onTour!} : null,
  ];
  // Fill a vacant right-hand slot first for restricted-access layouts.
  const architectureCopy = {
    id: 'enterprise-architecture', label: 'Enterprise Architecture',
    description: en ? 'Business, data & technology blueprint' : 'Cetak biru bisnis, data & teknologi',
  };
  const architecture: LobbyNode = onArchitecture
    ? { ...architectureCopy, symbol: '◇', action: onArchitecture }
    : { ...architectureCopy, comingSoon: true };
  const vacant = nodes.findIndex((node, index) => index >= 3 && node === null);
  if (!organization) {
    if (vacant >= 0) nodes[vacant] = architecture;
    else nodes.push(architecture);
  }
  const paused=!!folder||!!organization?.paused;
  const expanded = nodes.length === positions.length;
  const five = !expanded && nodes.slice(0, 5).every(Boolean) && !nodes[5];
  const activePaths = expanded ? crownPaths : five ? fivePaths : paths;
  return <section className={`studio-workspace is-full-page lobby-command-workspace${architectureEntering ? ' is-entering-architecture' : ''}${architectureReturning ? ` is-returning-architecture is-returning-${architectureReturning}` : ''}`} aria-label="CoreAnalytics Lobby">
    <main className="studio-content lobby-command-content" data-lobby-folder-open={paused || undefined} inert={paused || architectureEntering || !!architectureReturning || undefined}>
      <div className="studio-command lobby-command">
        <header className="studio-command-heading lobby-command-heading"><div><img className="studio-command-brand" src={coreLogo} alt="CoreAnalytics"/><div className="studio-command-eyebrow"><span/> CORE ANALYTICS / LOBBY</div><h1>{en?'Welcome':'Selamat datang'}, {name}<span>.</span></h1><p>{en?'Choose a space to start your data journey.':'Pilih ruang untuk memulai perjalanan data Anda.'}</p></div></header>
        <div className="lobby-command-tools lobby-quick-tools">
          {onOrganizationLogin&&<button type="button" className="studio-header-button lobby-tool-label" onClick={onOrganizationLogin}
            aria-label={en?'Organizations':'Organisasi'}
            title={en?'Sign in with your organization email':'Masuk dengan email organisasi'}>
            <Building2 size={16}/><span>{en?'Organizations':'Organisasi'}</span>
          </button>}
          {(localAdmin || registryAdmin) && <AdminButton key={user?.user_id} open={rect=>{folderOrigin.current=rect;setFolder('saas');}}/>}
          {organization ? organization.controls : <DataNotifications authorizedRoutes={authorizedRoutes} onOpen={canStudio?onStudio:undefined}/>}
          <WorkspaceTools scope="lobby" en={en}
            profile={organization?.profile ?? {name, userId:user?.user_id, detail:user?.username}}
            tourTarget={!organization && !voiceInStage ? 'lobby-voice' : tourInToolbar ? 'lobby-tour' : undefined}>
            {closeMore=><>
              {!organization && !voiceInStage && <button type="button" className="studio-header-button" onClick={() => {
                folderOrigin.current = closeMore();
                setFolder('voice');
              }}><Speech size={16}/>{en?'Voice commands':'Perintah suara'}</button>}
              {onTour && !tourInStage && <button type="button" className="studio-header-button" onClick={()=>{closeMore(); onTour();}}>
                <PlayCircle size={16}/>{en?'Tour':'Tur'}
              </button>}
              <button type="button" className="studio-header-button" data-action="logout" onClick={()=>{closeMore(); onLogout();}}>
                <LogOut size={16}/>{en?'Sign out':'Keluar'}
              </button>
            </>}
          </WorkspaceTools>
        </div>

        <div className={`studio-command-stage studio-command-stage--left3-right3 lobby-command-stage${expanded ? ' lobby-command-stage--crown' : five ? ' lobby-command-stage--five' : ''}${highlighted ? ' has-highlight' : ''}`}>
          <svg className="studio-network" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true">{nodes.map((node, index) => node && <g key={node.id} className={`studio-network-route${highlighted === node.id ? ' is-highlighted' : ''}`}><path className="studio-network-track" d={activePaths[index]}/>{!node.comingSoon && <path className="studio-network-pulse" d={activePaths[index]}/>}</g>)}</svg>
          <div className={`studio-orb-area${coraWake === 'listening' ? ' is-cora-listening' : ''}`} aria-hidden="true"><div className="studio-core-reticle"><i/><i/><i/><i/></div><LoginIdleCore paused={paused} motionRate={0.75} state={coraOrbState(coraWake, voice?.isListening)}/><div className="studio-orb-caption"><span>CORE ANALYTICS / LOBBY</span><strong>YOUR DATA UNIVERSE</strong><small>EXPLORE · CREATE · DISCOVER</small></div></div>
          {nodes.map((node, index) => node && (node.comingSoon === true ? <button type="button" disabled key={node.id} className={`studio-command-card studio-command-card--${positions[index]} lobby-node--${node.id} lobby-node--coming-soon`}><span className="studio-command-node-icon">{node.id === 'workspace' ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M13 13h4M13 16h4"/></svg> : <ArchitectureIcon/>}</span><span className="studio-command-card-copy"><span className="studio-node-index">0{nodes.slice(0, index).filter(Boolean).length + 1} / LOBBY</span><strong>{node.label}</strong><small>{node.description}</small><span className="studio-node-status lobby-coming-soon-status"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5" strokeLinecap="round"/></svg>{en?'COMING SOON':'SEGERA HADIR'}</span></span></button> : <button type="button" key={node.id} disabled={!!node.pendingLabel} aria-busy={!!node.pendingLabel} data-panel={organization ? node.id : undefined} data-tour={`lobby-${node.id}`} className={`studio-command-card studio-command-card--${positions[index]} lobby-node--${node.id}`} onClick={event => {folderOrigin.current = event.currentTarget.getBoundingClientRect(); if(!organization && node.id === 'dashboards') onDashboards(event.currentTarget.getBoundingClientRect()); else node.action();}} onMouseEnter={() => setHighlighted(node.id)} onMouseLeave={() => setHighlighted(null)} onFocus={() => setHighlighted(node.id)} onBlur={() => setHighlighted(null)}><span className="studio-command-node-icon">{node.id==='workspace'?<PanelsTopLeft size={18} aria-hidden="true"/>:<span aria-hidden="true">{node.symbol}</span>}<i aria-hidden="true"/></span><span className="studio-command-card-copy"><span className="studio-node-index">0{nodes.slice(0, index).filter(Boolean).length + 1} / LOBBY</span><strong>{node.label}</strong><small>{node.description}</small><span className={node.pendingLabel?'studio-node-status org-provisioning':'studio-node-status is-available'} aria-live="polite"><i/> {node.pendingLabel || (en?'AVAILABLE':'TERSEDIA')}</span></span>{!node.pendingLabel&&<span className="studio-command-arrow" aria-hidden="true">↗</span>}</button>))}
        </div>
      </div>
    </main>
    {folder && <FolderShell dirty={workspaceDirty} className={folder==='saas'?'sa-folder':folder==='workspace'?'task-hub-folder':folder === 'account' ? 'lobby-account-folder' : undefined} title={folder==='saas'?'SaaS Admin':folder==='workspace'?'Workspace':folder === 'account' ? (en?'My Account':'Akun Saya') : folder === 'users' ? (en?'Users':'Pengguna') : folder === 'groups' ? (en?'Groups & access':'Grup & akses') : (en?'Voice commands':'Perintah Suara')} glyph={folder==='workspace'?'▤':folder === 'account' ? '◎' : folder === 'users' ? '♙' : folder === 'groups' ? '◉' : '◉'} originRef={folderOrigin} onClose={closeFolder} busy={folderBusy} closeRequestRef={folderClose}>
      {folder==='saas' && localAdmin && <SaasAdmin en={en} dirty={setWorkspaceDirty} busy={setFolderBusy}/>}
      {folder==='saas' && registryAdmin && <OrganizationRegistry key={user?.user_id} en={en}/>}
      {folder==='workspace' && workspaceEnabled && <TaskWorkspace canTasks={canTasks} canDesign={canDesign}
        actor={{id:user?.user_id,name}} en={en} dirty={setWorkspaceDirty} busy={setFolderBusy}/>}
      {folder === 'account' && authorizedRoutes.includes('my_account') && <MyAccount open user={user} onClose={requestFolderClose} onPasswordChanged={onPasswordChanged} embedded onBusyChange={setFolderBusy}/>}
      {folder === 'users' && onUsers && <div className="lobby-folder-management"><UserManagement /></div>}
      {folder === 'groups' && onGroups && <div className="lobby-folder-management"><GroupManagement /></div>}
      {folder === 'voice' && <VoiceCommandGuide open authorizedRoutes={authorizedRoutes} activeRoute={activeRoute} onClose={requestFolderClose} embedded/>}
    </FolderShell>}
  </section>;
}
