import { useCallback, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import coreLogo from '../../img/logohorizontal.png';
import { coraOrbState } from '../theme/orbState';
import { LoginAtmosphere, LoginIdleCore } from '../LoginPortal';
import type { AuthenticatedUser } from '../LoginPortal';
import MyAccount from '../components/MyAccount';
import VoiceCommandGuide from '../components/VoiceCommandGuide';
import VoiceCommandToggle, { VoiceControlContext } from '../components/VoiceCommandToggle';
import { ComponentStyles } from '../design-system/ComponentStyles';
import ThemeSwitcher from '../components/ThemeSwitcher';
import LanguageSwitcher from '../components/LanguageSwitcher';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import FolderShell from './FolderShell';
import UserManagement from '../management/UserManagement';
import GroupManagement from '../management/GroupManagement';
import './lobby.css';

type LobbyProps = {
  name: string; canStudio: boolean; onStudio: () => void; onDashboards: (origin:DOMRect | null) => void;
  user: AuthenticatedUser | null; authorizedRoutes: string[]; activeRoute: string; onPasswordChanged: () => void; onLogout: () => void;
  onUsers?: () => void; onGroups?: () => void; onTour?: () => void;
};
type LobbyNode = { id: string; label: string; description: string; symbol: string; action: () => void };
const paths = [
  'M 481 239 C 411 224 391 101 299 101 L 280 101',
  'M 465 277 C 401 274 391 252 322 252 L 300 252',
  'M 482 322 C 410 349 388 448 302 448 L 280 448',
  'M 517 241 C 590 223 625 134 707 134 L 725 134',
  'M 536 282 C 601 293 637 319 688 319 L 705 319',
  'M 517 324 C 586 349 618 476 710 476 L 730 476',
];
const positions = ['connections', 'datasets', 'pipelines', 'charts', 'designer', 'scheduler'];

export default function Lobby({ name, canStudio, onStudio, onDashboards, user, authorizedRoutes, activeRoute, onPasswordChanged, onLogout, onUsers, onGroups, onTour }: LobbyProps) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const voice = useContext(VoiceControlContext);
  const coraWake = voice?.coraWake ?? 'idle';
  const [folder, setFolder] = useState<'account'|'users'|'groups'|'voice'|null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const folderOrigin = useRef<DOMRect | null>(null);
  const folderClose = useRef<(() => void) | null>(null);
  const closeFolder = () => {setFolder(null);setFolderBusy(false);};
  const requestFolderClose = useCallback(() => {folderClose.current?.();}, []);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const guideUrl = `${import.meta.env.BASE_URL}data-universe-guide.html`;
  const voiceInStage = !onUsers;
  const tourInStage = !!onTour && (!onGroups || !canStudio);
  const guideNode: LobbyNode = {id:'guide',label:en?'Guide':'Panduan',description:en?'Explore CoreAnalytics features':'Kenali fitur dan cara menggunakan CoreAnalytics',symbol:'?',action:() => {window.open(guideUrl, '_blank', 'noopener,noreferrer');}};
  const nodes: (LobbyNode | null)[] = [
    { id: 'dashboards', label: en?'Dashboards':'Dasbor', description: en?'Explore your dashboards and insights':'Jelajahi dashboard dan insight Anda', symbol: '▦', action: () => onDashboards(null) },
    { id: 'account', label: en?'My Account':'Akun Saya', description: en?'Manage profile and security':'Kelola profil dan keamanan', symbol: '◎', action: () => setFolder('account') },
    onUsers ? { id: 'users', label: en?'Users':'Pengguna', description: en?'Manage application users':'Kelola pengguna aplikasi', symbol: '♙', action: () => setFolder('users') } : {id:'voice',label:en?'Voice commands':'Perintah suara',description:en?'Explore available voice commands':'Lihat pilihan perintah suara yang tersedia',symbol:'◉',action:() => setFolder('voice')},
    canStudio ? { id: 'studio', label: 'Data Studio', description: en?'Connect, process and visualize data':'Hubungkan, olah dan visualisasikan data', symbol: '◈', action: onStudio } : guideNode,
    onGroups ? { id: 'groups', label: en?'Groups & access':'Grup & akses', description: en?'Manage groups and permissions':'Kelola grup dan izin akses', symbol: '◉', action: () => setFolder('groups') } : canStudio ? guideNode : onTour ? {id:'tour',label:en?'Application tour':'Tur aplikasi',description:en?'Learn to navigate your workspace':'Pelajari cara menjelajahi ruang kerja',symbol:'▷',action:onTour} : null,
    onGroups && canStudio ? guideNode : canStudio && !onGroups && onTour || !canStudio && onGroups && onTour ? {id:'tour',label:en?'Application tour':'Tur aplikasi',description:en?'Learn to navigate your workspace':'Pelajari cara menjelajahi ruang kerja',symbol:'▷',action:onTour!} : null,
  ];
  return createPortal(<section className="studio-workspace is-full-page lobby-command-workspace" aria-label="CoreAnalytics Lobby">
    <ComponentStyles name="login-gateway" />
    <main className="studio-content lobby-command-content" inert={!!folder || undefined}>
      <LoginAtmosphere paused={!!folder} motionRate={0.75} />
      <div className="studio-command lobby-command">
        <header className="studio-command-heading lobby-command-heading"><div><img className="studio-command-brand" src={coreLogo} alt="CoreAnalytics"/><div className="studio-command-eyebrow"><span/> CORE ANALYTICS / LOBBY</div><h1>{en?'Welcome':'Selamat datang'}, {name}<span>.</span></h1><p>{en?'Choose a space to start your data journey.':'Pilih ruang untuk memulai perjalanan data Anda.'}</p></div></header>
        <div className="lobby-command-tools">
          <LanguageSwitcher/>
          <VoiceCommandToggle/>
          <div className="lobby-theme-switcher" data-tour="lobby-theme"><ThemeSwitcher compact align="right" label={en?'Appearance':'Tampilan'} menuZIndex={12050}/></div>
          {!voiceInStage && <button type="button" data-tour="lobby-voice" className="studio-header-button" onClick={event => {folderOrigin.current = event.currentTarget.getBoundingClientRect();setFolder('voice');}}>◉ {en?'Voice commands':'Perintah suara'}</button>}
          {onTour && !tourInStage && <button type="button" className="studio-header-button" onClick={onTour}>▷ {en?'Tour':'Tur'}</button>}
          <button type="button" className="studio-header-button" onClick={onLogout}>↪ {en?'Sign out':'Keluar'}</button>
        </div>

        <div className={`studio-command-stage studio-command-stage--left3-right3 lobby-command-stage${highlighted ? ' has-highlight' : ''}`}>
          <svg className="studio-network" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true">{nodes.map((node, index) => node && <g key={node.id} className={`studio-network-route${highlighted === node.id ? ' is-highlighted' : ''}`}><path className="studio-network-track" d={paths[index]}/><path className="studio-network-pulse" d={paths[index]}/></g>)}</svg>
          <div className={`studio-orb-area${coraWake === 'listening' ? ' is-cora-listening' : ''}`} aria-hidden="true"><div className="studio-core-reticle"><i/><i/><i/><i/></div><LoginIdleCore paused={!!folder} motionRate={0.75} state={coraOrbState(coraWake, voice?.isListening)}/><div className="studio-orb-caption"><span>CORE ANALYTICS / LOBBY</span><strong>YOUR DATA UNIVERSE</strong><small>EXPLORE · CREATE · DISCOVER</small></div></div>
          {nodes.map((node, index) => node && <button type="button" key={node.id} data-tour={`lobby-${node.id}`} className={`studio-command-card studio-command-card--${positions[index]} lobby-node--${node.id}`} onClick={event => {folderOrigin.current = event.currentTarget.getBoundingClientRect(); if(node.id === 'dashboards') onDashboards(event.currentTarget.getBoundingClientRect()); else node.action();}} onMouseEnter={() => setHighlighted(node.id)} onMouseLeave={() => setHighlighted(null)} onFocus={() => setHighlighted(node.id)} onBlur={() => setHighlighted(null)}><span className="studio-command-node-icon"><span aria-hidden="true">{node.symbol}</span><i aria-hidden="true"/></span><span className="studio-command-card-copy"><span className="studio-node-index">0{nodes.slice(0, index).filter(Boolean).length + 1} / LOBBY</span><strong>{node.label}</strong><small>{node.description}</small><span className="studio-node-status is-available"><i/> {en?'AVAILABLE':'TERSEDIA'}</span></span><span className="studio-command-arrow" aria-hidden="true">↗</span></button>)}
        </div>
      </div>
    </main>
    {folder && <FolderShell title={folder === 'account' ? (en?'My Account':'Akun Saya') : folder === 'users' ? (en?'Users':'Pengguna') : folder === 'groups' ? (en?'Groups & access':'Grup & akses') : (en?'Voice commands':'Perintah Suara')} glyph={folder === 'account' ? '◎' : folder === 'users' ? '♙' : folder === 'groups' ? '◉' : '◉'} originRef={folderOrigin} onClose={closeFolder} busy={folderBusy} closeRequestRef={folderClose}>
      {folder === 'account' && <MyAccount open user={user} onClose={requestFolderClose} onPasswordChanged={onPasswordChanged} embedded onBusyChange={setFolderBusy}/>}
      {folder === 'users' && onUsers && <div className="lobby-folder-management"><UserManagement /></div>}
      {folder === 'groups' && onGroups && <div className="lobby-folder-management"><GroupManagement /></div>}
      {folder === 'voice' && <VoiceCommandGuide open authorizedRoutes={authorizedRoutes} activeRoute={activeRoute} onClose={requestFolderClose} embedded/>}
    </FolderShell>}
  </section>, document.body);
}
