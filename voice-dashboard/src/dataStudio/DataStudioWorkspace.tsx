import { coreConfirm } from '../components/coreDialog';
import DataNotifications, {type AlertTarget} from '../components/DataNotifications';
import type { KeyDraft } from './DatasetQuality';
import { studioRoutes } from '../menuAccess';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent } from 'react';
import { StudioManagementContext } from './StudioManagementContext';
import Connections from './Connections';
import Datasets from './Datasets';
import ChartLibrary from './ChartLibrary';
import DashboardCatalog from './DashboardCatalog';
import DataExplorer from './DataExplorer';
import ETLWorkspace from './ETLWorkspace';
import Scheduler from './Scheduler';
import type {ScheduleTarget} from './Scheduler';
import { LoginAtmosphere } from '../LoginPortal';
import { ComponentStyles } from '../design-system/ComponentStyles';
import WorkspaceTools, {type WorkspaceProfile} from '../components/WorkspaceTools';
import {CircleHelp, PlayCircle} from 'lucide-react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import DataForensics from './DataForensics';
import DataStudioOverview from './DataStudioOverview';
import PostLoginSpotlightTour from '../onboarding/PostLoginSpotlightTour';
import { INDONESIAN_MODULES, STUDIO_MODULES } from './modules';
import StudioIcon from './StudioIcon';
import type { StudioModule, StudioModuleId } from './modules';
import './data-studio-executive.css';
import './data-universe-unified-v6.css';
import './data-universe-guide-link.css';
import '../design-system/components/universe/universe.css';
import './studio-catalog-header-standard.css';
import { readNavigation, writeNavigation } from '../navigationSession';

function ComingSoon({ module }: { module: StudioModule }) {
  return <div className="studio-placeholder"><span className="studio-placeholder-icon"><StudioIcon module={module} /></span><span className="studio-placeholder-badge">COMING SOON</span><h1>{module.label}</h1><p>{module.description}. This module is planned for a future Data Studio release.</p></div>;
}

export default function DataStudioWorkspace({ profile, organization, initialAlert, onExit, onManageGroups, onManageUsers, openDesigner = false, initialDashboardId, initialDashboardNative = false, tourUserId, authorizedRoutes = [], transition, inUniverse = false  }: { profile?: WorkspaceProfile; organization?: {
  name:string;
  render?:(id:StudioModuleId,select:(id:StudioModuleId)=>void)=>React.ReactNode;
}; initialAlert?:AlertTarget; onExit?: () => void; onManageGroups?: () => void; onManageUsers?: () => void; openDesigner?: boolean; initialDashboardId?: string; initialDashboardNative?: boolean; tourUserId?: string; authorizedRoutes?: string[]; transition?: 'prepare' | 'intro' | 'travel' | 'handoff' | null; inUniverse?: boolean } = {}) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const allowed = (id: StudioModuleId) => id === 'overview' || authorizedRoutes.includes(studioRoutes[id]);
  const [restoredNavigation] = useState(() => organization ? null : readNavigation<{ page?: StudioModuleId; explorerDataset?: string; explorerParquet?: boolean }>('studio-context', tourUserId));
  const [selected, setSelected] = useState<StudioModuleId>(() => {
    if (organization) return 'overview';
    if (initialAlert && allowed(initialAlert.module)) return initialAlert.module;
    if ((openDesigner || initialDashboardId) && allowed('designer')) return 'designer';
    if (allowed('explorer') && restoredNavigation?.page === 'explorer' && restoredNavigation.explorerDataset) return 'explorer';
    try {
      const stored = JSON.parse(sessionStorage.getItem('coreanalytics:studio-page') || 'null');
      return stored?.userId === tourUserId && STUDIO_MODULES.some(module => module.id === stored.page)
        && allowed(stored.page) ? stored.page : 'overview';
    } catch { return 'overview'; }
  });
  const [openingDashboard, setOpeningDashboard] = useState(initialDashboardId);
  const [connectionsOpened, setConnectionsOpened] = useState(selected === 'connections');
  const [designerDirty, setDesignerDirty] = useState(false);
  const [datasetDirty, setDatasetDirty] = useState(false);
  const [explorerDataset, setExplorerDataset] = useState(restoredNavigation?.explorerDataset ?? '');
  const [explorerParquet,setExplorerParquet]=useState(!!restoredNavigation?.explorerParquet);
  const [forensicFocus,setForensicFocus] = useState<{id:string;draft?:KeyDraft}|undefined>(
    initialAlert?.module==='forensics' && allowed('forensics') ? {id:initialAlert.datasetId} : undefined);
  const [healthFocus,setHealthFocus] = useState(initialAlert?.module==='datasets' && allowed('datasets') ? initialAlert.datasetId : undefined);
  useEffect(()=>{ if(selected!=='datasets')setHealthFocus(undefined); },[selected]);
  const [schedulerFocus,setSchedulerFocus]=useState<ScheduleTarget|null>(null);
  const [fullPage, setFullPage] = useState(true);
  useEffect(() => {
    if (!tourUserId || transition === 'prepare') return;
    const page = selected === 'explorer' ? 'datasets' : selected;
    try { sessionStorage.setItem('coreanalytics:studio-page', JSON.stringify({ userId: tourUserId, page })); } catch { /* Storage is optional. */ }
    writeNavigation('studio-context', tourUserId, { page:selected, explorerDataset:selected === 'explorer' ? explorerDataset : '', explorerParquet:selected === 'explorer' && explorerParquet });
  }, [selected, tourUserId, transition, explorerDataset, explorerParquet]);
  const [tourReplaySignal, setTourReplaySignal] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dimAnimationRef = useRef<Animation | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const originRectRef = useRef<DOMRect | null>(null);
  const animationRef = useRef<Animation | null>(null);
  const closingRef = useRef(false);
  const [portalTarget] = useState(() => {
    const element = document.createElement('div');
    element.className = 'studio-portal-mount';
    return element;
  });
  useLayoutEffect(() => {
    if (inUniverse) return;
    const target = fullPage ? document.body : containerRef.current;
    target?.appendChild(portalTarget);
    return () => { portalTarget.remove(); };
  }, [fullPage, inUniverse, portalTarget]);
  useLayoutEffect(() => {
    if (selected === 'overview') {
      animationRef.current?.cancel();
      animationRef.current = null;
      openerRef.current?.focus();
      return;
    }
    const dialog = dialogRef.current;
    // Clear a completed closing effect before measuring the full-size dialog.
    animationRef.current?.cancel();
    animationRef.current = null;
    closeRef.current?.focus();
    if (!dialog || !originRectRef.current || document.documentElement.dataset.performance === 'static' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const origin = originRectRef.current;
    const destination = dialog.getBoundingClientRect();
    if (!destination.width || !destination.height) return;
    const dx = origin.left + origin.width / 2 - (destination.left + destination.width / 2);
    const dy = origin.top + origin.height / 2 - (destination.top + destination.height / 2);
    const sx = Math.max(.05, Math.min(1, origin.width / destination.width));
    const sy = Math.max(.05, Math.min(1, origin.height / destination.height));
    const animation = dialog.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.8 },
      { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
    ], { duration: 467, easing: 'cubic-bezier(.22, .72, .2, 1)' });
    const overlay = overlayRef.current;
    dimAnimationRef.current?.cancel();
    if (overlay) dimAnimationRef.current = overlay.animate([{backgroundColor:'transparent'}, {backgroundColor:getComputedStyle(overlay).backgroundColor}], {duration:467,easing:'cubic-bezier(.22, .72, .2, 1)'});
    animationRef.current = animation;
    return () => { animation.cancel(); dimAnimationRef.current?.cancel(); dimAnimationRef.current = null; if (animationRef.current === animation) animationRef.current = null; };
  }, [selected]);
  const current = STUDIO_MODULES.find(module => module.id === selected)!;
  const selectModule = async (id: StudioModuleId, origin?: HTMLElement) => {
    if (!allowed(id)) return;
    if (selected === 'datasets' && id !== 'datasets' && datasetDirty && !await coreConfirm('Draft akses data belum disimpan. Tutup dan buang perubahan?')) return;
    if (id === 'overview' && selected === 'designer' && designerDirty && !await coreConfirm('Dashboard belum disimpan. Tutup editor dan buang perubahan?')) return;
    if (id === 'overview' && selected === 'designer') setOpeningDashboard(undefined);
    if (id === 'overview' && selected !== 'overview') {
      if (closingRef.current) return;
      const dialog = dialogRef.current;
      animationRef.current?.cancel();
      const originRect = openerRef.current?.getBoundingClientRect() ?? originRectRef.current;
      if (dialog && originRect && document.documentElement.dataset.performance !== 'static' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const destination = dialog.getBoundingClientRect();
        if (destination.width && destination.height) {
          const dx = originRect.left + originRect.width / 2 - (destination.left + destination.width / 2);
          const dy = originRect.top + originRect.height / 2 - (destination.top + destination.height / 2);
          const sx = Math.max(.05, Math.min(1, originRect.width / destination.width));
          const sy = Math.max(.05, Math.min(1, originRect.height / destination.height));
          closingRef.current = true;
          const animation = dialog.animate([
            { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
            { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.35 },
          ], { duration: 320, easing: 'cubic-bezier(.4, 0, .78, .28)', fill: 'forwards' });
          const overlay = overlayRef.current;
          dimAnimationRef.current?.cancel();
          if (overlay) dimAnimationRef.current = overlay.animate([{backgroundColor:getComputedStyle(overlay).backgroundColor},{backgroundColor:'transparent'}], {duration:320,easing:'cubic-bezier(.4, 0, .78, .28)',fill:'forwards'});
          animationRef.current = animation;
          const finishClose = () => {
            if (!closingRef.current || animationRef.current !== animation) return;
            closingRef.current = false;
            setSelected('overview');
          };
          animation.onfinish = finishClose;
          // Some browsers can suspend animation callbacks during tab transitions.
          window.setTimeout(finishClose, 420);
          return;
        }
      }
      closingRef.current = false;
    }
    if (id !== 'overview') {
      openerRef.current = origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      originRectRef.current = origin?.getBoundingClientRect() ?? openerRef.current?.getBoundingClientRect() ?? null;
      if (id === 'connections') setConnectionsOpened(true);
      if (id === 'explorer') {setExplorerDataset('');setExplorerParquet(false);}
      if (id === 'forensics') setForensicFocus(undefined);
      if (id === 'scheduler') setSchedulerFocus(null);
    }
    setSelected(id);
  };
  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('.explorer-filter-panel')) return;
    if (event.key === 'Escape') { event.stopPropagation(); return; }
    if (event.key !== 'Tab') return;
    const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? []).filter(el => el.getClientRects().length > 0);
    if (!controls.length) { event.preventDefault(); return; }
    const first = controls[0]; const last = controls[controls.length - 1];
    if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  const openScheduler = allowed('scheduler') ? (target: ScheduleTarget) => {
    setSchedulerFocus(target);
    originRectRef.current = null;
    setSelected('scheduler');
  } : undefined;
  const openExplorer = allowed('explorer') ? (id: string, parquet = true) => {
    setExplorerDataset(id);
    setExplorerParquet(parquet);
    originRectRef.current = null;
    setSelected('explorer');
  } : undefined;

  const exitLabel = fullPage && onExit ? (en?'Back to Lobby':'Kembali ke Lobby')
    : fullPage ? (en?'Back to application':'Kembali ke aplikasi') : (en?'Full screen':'Layar penuh');
  const workspace = <section className={`studio-workspace studio-universe-workspace${fullPage ? ' is-full-page' : ''}`} data-studio-transition={transition || undefined} aria-label="Data Studio workspace" aria-hidden={transition === 'prepare' || undefined}>
    <header className="studio-workspace-header lobby-quick-tools" inert={selected !== 'overview' || undefined}>
      <button type="button" className="studio-header-button" data-action="studio-exit"
        title={exitLabel} aria-label={exitLabel} onClick={async ()=>{
          if (fullPage && onExit) {
            if (selected === 'datasets' && datasetDirty && !await coreConfirm('Draft akses data belum disimpan. Keluar dan buang perubahan?')) return;
            onExit();
          } else setFullPage(value=>!value);
        }}>
        {exitLabel}
      </button>
      {organization ? <span className="org-studio-name">{organization.name}</span> : <DataNotifications authorizedRoutes={authorizedRoutes} onOpen={({module,datasetId})=>{
        if(!allowed(module))return;
        selectModule(module);
        if(module==='forensics')setForensicFocus({id:datasetId});
        else setHealthFocus(datasetId);
      }}/>}
      <WorkspaceTools scope="studio" en={en} profile={profile}>
        {closeMore=><>
          <a className="studio-header-button studio-guide-link" href={`${import.meta.env.BASE_URL}data-universe-guide.html`}
            target="_blank" rel="noopener noreferrer" onClick={closeMore}
            aria-label={en?'Open Data Universe guide in a new tab':'Buka panduan Data Universe di tab baru'}>
            <CircleHelp size={16}/>{en?'Guide':'Panduan'}
          </a>
          {tourUserId && <button type="button" className="studio-header-button" data-action="studio-tour"
            onClick={()=>{closeMore();setTourReplaySignal(value=>value+1)}}>
            <PlayCircle size={16}/>{en?'Tour':'Tur'}
          </button>}
        </>}
      </WorkspaceTools>
    </header>
    {tourUserId && <PostLoginSpotlightTour mode="studio" enabled={selected === 'overview'} userId={tourUserId} authorizedRoutes={authorizedRoutes} replaySignal={tourReplaySignal} />}
    <main className="studio-content" aria-label="Data Studio command center" data-paused={selected !== 'overview' || undefined} inert={selected !== 'overview' || undefined}>
      {!inUniverse && <><ComponentStyles name="login-gateway" /><LoginAtmosphere paused={selected !== 'overview'} motionRate={0.75} auroraLightweight /></>}
      <DataStudioOverview allowed={allowed} onSelect={selectModule} paused={selected !== 'overview'} />
    </main>
    <div ref={overlayRef} className="studio-window-overlay" hidden={selected === 'overview'}>
      <div className="studio-window" data-aurora-deck="v5" data-org-module={organization?.render?selected:undefined} role="dialog" aria-modal="true" aria-labelledby="studio-window-title" ref={dialogRef} onKeyDown={handleDialogKeyDown}>
        <header className="studio-window-header"><div className="studio-window-heading"><span className="studio-window-glyph" aria-hidden="true"><StudioIcon module={current} /></span><h2 id="studio-window-title">{en ? current.label : INDONESIAN_MODULES[current.id]?.label ?? current.label}</h2></div><button ref={closeRef} type="button" className="studio-window-close" aria-label={en?'Close and return to Command Center':'Tutup dan kembali ke Pusat Kendali'} onClick={() => selectModule('overview')}><span aria-hidden="true">×</span></button></header>
        <div className="studio-window-content">
          {organization?.render ? (selected!=='overview' && allowed(selected) && organization.render(selected,selectModule)) : <>
          {connectionsOpened && <div className="studio-connections" hidden={selected !== 'connections'}><Connections userId={tourUserId} active={selected === 'connections'} /></div>}
          {selected === 'charts' && <ChartLibrary userId={tourUserId} />}
          {selected === 'designer' && <DashboardCatalog userId={tourUserId} onDirtyChange={setDesignerDirty} initialDashboardId={openingDashboard} initialDashboardNative={initialDashboardNative} />}
          {selected === 'datasets' && <Datasets initialHealthId={healthFocus} en={en} onForensics={allowed('forensics') ? (id,draft)=>{setForensicFocus({id,draft});originRectRef.current=null;setSelected('forensics');} : undefined} canForensics={allowed('forensics')} userId={tourUserId} onDirtyChange={setDatasetDirty} onExplore={(datasetId,parquet=false) => { setExplorerDataset(datasetId);setExplorerParquet(parquet); originRectRef.current = null; setSelected('explorer'); }} onSchedulerDetails={openScheduler} />}
          {selected === 'explorer' && <DataExplorer initialDatasetId={explorerDataset} initialParquet={explorerParquet} onBackToDatasets={() => { originRectRef.current = null; setExplorerDataset(''); setExplorerParquet(false); setSelected('datasets'); }} />}
          {selected === 'forensics' && <DataForensics initialDataset={forensicFocus?.id} keyDraft={forensicFocus?.draft} en={en} onExplore={openExplorer} />}
          {selected === 'pipelines' && <ETLWorkspace userId={tourUserId} onSchedulerDetails={openScheduler} onExplore={openExplorer} onExploreSource={openExplorer} />}
          {selected === 'scheduler' && <Scheduler userId={tourUserId} focusTarget={schedulerFocus} onPreviewDataset={openExplorer} />}
          {selected === 'jobs' && <ETLWorkspace userId={tourUserId} onSchedulerDetails={openScheduler} initialSection="history" onExplore={openExplorer} onExploreSource={openExplorer} />}
          {current.status === 'planned' && selected !== 'datasets' && selected !== 'explorer' && selected !== 'pipelines' && selected !== 'scheduler' && selected !== 'jobs' && <ComingSoon module={current} />}
          </>}
        </div>
      </div>
    </div>
  </section>;
  const leaveForManagement = (action: () => void) => async () => {
    if ((datasetDirty || designerDirty) && !await coreConfirm('Perubahan belum disimpan. Buka pengelolaan dan buang perubahan?')) return;
    action();
  };
  return <StudioManagementContext.Provider value={{ onGroups: onManageGroups ? leaveForManagement(onManageGroups) : undefined, onUsers: onManageUsers ? leaveForManagement(onManageUsers) : undefined }}>
    {inUniverse ? workspace : <><div className="studio-portal-host" ref={containerRef} />{createPortal(workspace, portalTarget)}</>}
  </StudioManagementContext.Provider>;
}
