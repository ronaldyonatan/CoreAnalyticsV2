import { coreAlert, coreConfirm } from './components/coreDialog';
import { grantedRoutes } from './menuAccess';
import { CompanySourceContext } from './dataStudio/companySource';
import type { CompanyMode } from './dataStudio/companyPanels';
import { getCoraLanguage, rememberCoraLanguage, resetCoraLanguage } from './voiceCommand/coraLanguage';
import type { CoraLanguage } from './voiceCommand/coraLanguage';
import { coraGreeting, speakLocalCoraGreeting } from './voiceCommand/coraGateway';
import type { CoraVoiceState } from './theme/orbState';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';

import LoginPortal from './LoginPortal';
import UniverseScene from './UniverseScene';
import type { AuthenticatedUser } from './LoginPortal';
import DashboardManager from './components/DashboardManager';
import { useVoiceCommand, type LocalVoiceCommands } from './hooks/useVoiceCommand';
import { ThemeProvider, useTheme } from './theme/ThemeContext';
import ThemeSwitcher from './components/ThemeSwitcher';
import { DashboardEnvironment } from './design-system/DashboardEnvironment';
import { getShellComposition, getSurfaceFamily } from './theme/themes';
import MyAccount from './components/MyAccount';
import VoiceCommandGuide from './components/VoiceCommandGuide';
import VoiceCommandToggle, { VoiceControlContext } from './components/VoiceCommandToggle';
import { isCoraWakePhrase, isCoraWakeOnly, isArchive101Command, isIncompleteArchiveCommand } from './voiceCommand/specialArchive';
import { getAppLanguage } from './onboarding/spotlightLanguage';
import { speakFriday } from './executiveIntelligence/engine/speech';
import { startArchiveRecording, verifyArchiveSpeaker } from './voiceCommand/verifyArchiveSpeaker';
import {
  GLOBAL_VOICE_COMMANDS,
  COMPANY_PERFORMANCE_VOICE_COMMANDS,
  DAILY_TRACKING_VOICE_COMMANDS,
  containsVoicePhrase,
  normalizeVoiceTranscript,
  resolveVoiceCommand,
} from './voiceCommand/voiceCommandRegistry';
import PostLoginSpotlightTour, {
  type PostLoginTourStepId,
} from './onboarding/PostLoginSpotlightTour';

// Core Analytics brand asset (project-root /img folder)
import dashboardLogo from '../img/logohorizontal.png';
import dashboardJustLogo from '../img/logo.png';

// Import Menu Dashboards
import CompanyPerformance from './dashboards/financial/companyPerformance';
import RevenueComposition from './dashboards/financial/RevenueComposition';
import DailyTracking from './dashboards/financial/DailyTracking';
import WidgetRevenuePage from './dashboards/WidgetRevenuePage';
import IOLUsage from './components/IOLUsage';
import UserManagement from './management/UserManagement';
import GroupManagement from './management/GroupManagement';
import DataStudioWorkspace from './dataStudio/DataStudioWorkspace';
import type {AlertTarget} from './components/DataNotifications';
import Lobby from './lobby/Lobby';
import EnterpriseArchitecture from './enterpriseArchitecture/EnterpriseArchitecture';
import { ARCHITECTURE_ROUTE } from './enterpriseArchitecture/access';
import { checkWorkspaceAccess } from './enterpriseArchitecture/workspaceRepository';
import DashboardFolder from './lobby/DashboardFolder';
import ExecutiveBriefing from './executiveIntelligence/components/ExecutiveBriefing';

import { queueExecutiveBriefingAutoRun } from './executiveIntelligence/engine/executiveBriefingTrigger';

interface HealthcareItem {
  healthcareID: string;
  healthcareName: string;
}

function voiceHealthcareAliases(name: string) {
  const normalized = normalizeVoiceTranscript(name.replace(/@/g, ' '));
  const pieces = normalized.split(' ').filter(Boolean);
  const generic = new Set(['rs', 'mata', 'jec', 'eye', 'center', 'rumah', 'sakit']);
  const meaningful = pieces.filter((piece) => !generic.has(piece));

  const aliases = new Set<string>([normalized]);
  if (meaningful.length) aliases.add(meaningful.join(' '));
  if (meaningful.length) aliases.add(meaningful[meaningful.length - 1]);
  return Array.from(aliases).filter((alias) => alias.length >= 3);
}

function findVoiceHealthcare(
  transcript: string,
  healthcareList: HealthcareItem[]
) {
  const normalizedTranscript = normalizeVoiceTranscript(transcript);
  const aliasOwners = new Map<string, Set<string>>();

  healthcareList.forEach((healthcare) => {
    voiceHealthcareAliases(healthcare.healthcareName).forEach((alias) => {
      const owners = aliasOwners.get(alias) ?? new Set<string>();
      owners.add(healthcare.healthcareID);
      aliasOwners.set(alias, owners);
    });
  });

  const matches: Array<{ id: string; index: number; aliasLength: number }> = [];
  healthcareList.forEach((healthcare) => {
    let bestIndex = -1;
    let bestLength = -1;

    voiceHealthcareAliases(healthcare.healthcareName).forEach((alias) => {
      if ((aliasOwners.get(alias)?.size ?? 0) > 1) return;
      const index = ` ${normalizedTranscript} `.indexOf(` ${alias} `);
      if (index >= 0 && alias.length > bestLength) {
        bestIndex = index;
        bestLength = alias.length;
      }
    });

    if (bestIndex >= 0) {
      matches.push({
        id: healthcare.healthcareID,
        index: bestIndex,
        aliasLength: bestLength,
      });
    }
  });

  const byId = new Map<string, { id: string; index: number; aliasLength: number }>();
  matches.forEach((match) => {
    const current = byId.get(match.id);
    if (!current || match.aliasLength > current.aliasLength) byId.set(match.id, match);
  });

  return Array.from(byId.values()).sort((a, b) => a.index - b.index);
}

interface MenuItem {
  id: string;
  label: string;
  icon?: 'financial' | 'performance' | 'tracking' | 'iol' | 'layers' | 'widget' | 'management' | 'user';
  children?: MenuItem[];
}

// =========================================================
// MANAGEMENT CENTER VIEWS
// =========================================================

function UserManagementView() {
  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <UserManagement />
    </div>
  );
}

function GroupManagementView() {
  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <GroupManagement />
    </div>
  );
}

function ExecutiveBriefingView() {
  return (
    <div className="h-full min-h-0 w-full overflow-hidden">
      <ExecutiveBriefing />
    </div>
  );
}

// =========================================================
// DASHBOARD REGISTRY
// =========================================================

const DASHBOARD_COMPONENTS: Record<
  string,
  React.ComponentType<{
    selectedHealthcareId: string;
    healthcareList: HealthcareItem[];
    onHealthcareChange?: (id: string) => void;
    onHealthcareRefresh?: () => Promise<boolean>;
    healthcareLoading?: boolean;
    healthcareError?: string | null;
    revenueVoiceRequest?: { transcript: string };
  }>
> = {
  company_performance: CompanyPerformance,
  daily_tracking: DailyTracking,
  widget_revenue: WidgetRevenuePage,
  iol_usage: IOLUsage,
  revenue_composition: RevenueComposition,
  user_management: UserManagementView,
  group_management: GroupManagementView,
  executive_briefing: ExecutiveBriefingView,
  data_studio: () => <DataStudioWorkspace />,
};

// =========================================================
// NAVIGATION
// =========================================================

const HARDCODED_MENU: MenuItem[] = [
  {
    id: 'financial',
    label: 'Financial',
    icon: 'financial',
    children: [
      {
        id: 'company_performance',
        label: 'Company Performance',
        icon: 'performance',
      },
      {
        id: 'daily_tracking',
        label: 'Daily Tracking',
        icon: 'tracking',
      },
      {
        id: 'iol_usage',
        label: 'IOL Usage',
        icon: 'iol',
      },
      {
        id: 'revenue_composition',
        label: 'Revenue Composition',
        icon: 'layers',
      },
      // Widget Revenue tetap terdaftar di DASHBOARD_COMPONENTS untuk kebutuhan
      // iframe/autologin, tetapi disembunyikan dari sidebar utama.
    ],
  },
];

const SCREEN_ORDER = [
  ...HARDCODED_MENU.flatMap(category => category.children?.map(menu => menu.id) ?? [category.id]),
  'user_management',
  'group_management',
  'data_studio',
  'dashboard_designer',
  'widget_revenue',
];
const REGISTERED_ROUTES = new Set([...Object.keys(DASHBOARD_COMPONENTS), 'dashboard_designer']);
const LAST_ROUTE_KEY = 'coreanalytics:last-route';
const LAST_WORKSPACE_KEY = 'coreanalytics:last-workspace';

function revenueCompositionDeepLink() {
  return new URLSearchParams(window.location.search).get('dashboard') === 'revenue_composition'
    ? 'revenue_composition' : undefined;
}

function saveLastRoute(userId: string, route: string) {
  try { sessionStorage.setItem(LAST_ROUTE_KEY, JSON.stringify({ userId, route })); } catch { /* Storage is optional. */ }
}

function readLastRoute(userId: string, menus: AuthenticatedUser['menus']): string | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(LAST_ROUTE_KEY) || 'null');
    if (stored?.userId !== userId || typeof stored?.route !== 'string' || (!REGISTERED_ROUTES.has(stored.route) || stored.route === 'executive_briefing')) return null;
    return grantedRoutes(menus).has(stored.route) ? stored.route : null;
  } catch { return null; }
}

function FuturisticMenuIcon({
  type,
  active = false,
}: {
  type?: MenuItem['icon'];
  active?: boolean;
}) {
  const common = `ds-menu-glyph h-[18px] w-[18px] flex-shrink-0 transition-all duration-300 ${active ? 'ds-menu-glyph--active' : ''}`;

  if (type === 'financial') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
        <path d="M4 19V10M10 19V5M16 19v-7M22 19V8" />
        <path d="M2.5 19.5h20M4 7.5l6-4 6 6 5-4" opacity=".75" />
        <circle cx="10" cy="3.5" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  if (type === 'performance') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
        <path d="M3 18.5h18M4.5 16l4-4 3 2 7-8" />
        <path d="M16 6h3v3" />
        <circle cx="8.5" cy="12" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  if (type === 'tracking') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="12" cy="12" r="7.5" />
        <circle cx="12" cy="12" r="3.5" opacity=".65" />
        <path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3" />
        <path d="M12 12l4.2-2.5" />
      </svg>
    );
  }

  if (type === 'layers') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="m3 8 9-5 9 5-9 5-9-5Zm0 4 9 5 9-5M3 16l9 5 9-5" />
      </svg>
    );
  }

  if (type === 'iol') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45">
        <ellipse cx="12" cy="12" rx="5.5" ry="8" />
        <circle cx="12" cy="12" r="2.7" />
        <path d="M6.7 8.8C4.2 7.8 3 5.9 3.2 3.8M17.3 15.2c2.5 1 3.7 2.9 3.5 5" opacity=".8" />
        <path d="M17.3 8.8c2.5-1 3.7-2.9 3.5-5M6.7 15.2c-2.5 1-3.7 2.9-3.5 5" opacity=".45" />
        <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  if (type === 'management') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3.5" y="4" width="17" height="16" rx="3" />
        <path d="M8 9h8M8 13h8M8 17h5" />
        <circle cx="18" cy="17" r="2.2" />
        <path d="M18 13.8v1.1M18 19.1v1.1M14.8 17h1.1M20.1 17h1.1" opacity=".8" />
      </svg>
    );
  }

  if (type === 'user') {
    return (
      <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="12" cy="8" r="3.2" />
        <path d="M5.5 20c.6-4 2.9-6.2 6.5-6.2s5.9 2.2 6.5 6.2" />
        <path d="M18.5 7.5v4M16.5 9.5h4" opacity=".8" />
      </svg>
    );
  }

  return (
    <svg className={common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 9h8M8 13h5M8 17h8" />
    </svg>
  );
}

// =========================================================
// SCI-FI AUDIO
// =========================================================

class SciFiAudio {
  private static ctx: AudioContext | null = null;

  private static getContext() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AudioCtx();
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }

    return this.ctx;
  }

  static playBeep(
    frequency = 800,
    type: OscillatorType = 'sine',
    duration = 0.08,
    vol = 0.05
  ) {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(frequency, ctx.currentTime);
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        ctx.currentTime + duration
      );

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (e) {}
  }
}

// =========================================================
// SPACE BACKGROUND
// Same visual language as Login Portal, slightly calmer.
// =========================================================

// =========================================================
// AUTH SESSION RESTORE
// =========================================================

function readStoredAuthenticatedUser(): AuthenticatedUser | null {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem('core_authenticated_user');
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<AuthenticatedUser> | null;
    if (
      !parsed ||
      typeof parsed.user_id !== 'string' ||
      !parsed.user_id.trim() ||
      typeof parsed.username !== 'string' ||
      !parsed.username.trim()
    ) {
      window.localStorage.removeItem('core_authenticated_user');
      return null;
    }

    return {
      ...parsed,
      display_name:
        typeof parsed.display_name === 'string' && parsed.display_name.trim()
          ? parsed.display_name
          : parsed.username,
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      menus: Array.isArray(parsed.menus) ? parsed.menus : [],
      auth_method: parsed.auth_method ?? 'manual',
      authenticated_at:
        typeof parsed.authenticated_at === 'string'
          ? parsed.authenticated_at
          : new Date().toISOString(),
    } as AuthenticatedUser;
  } catch {
    try { window.localStorage.removeItem('core_authenticated_user'); } catch {}
    return null;
  }
}

function readCompanyReport(mode:CompanyMode,site = '',signal?:AbortSignal) {
  return fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-connection': 'domo',
          'x-token': 'e2e6457d15727d578130f0fc7db54708',
          'Cache-Control': 'no-cache',
        },
        body: JSON.stringify({ Mode: mode, ...(site ? {HealthcareID:site} : {}) }),
        signal,
      });
}

// Session API uses the same-origin nginx /voice-api/ proxy.
const SESSION_API_BASE = '/voice-api/api/auth';

function csrfCookie(): string {
  const entry = document.cookie.split('; ').find(part => part.startsWith('core_csrf='));
  if (!entry) return '';
  try { return decodeURIComponent(entry.slice('core_csrf='.length)); }
  catch { return ''; }
}

async function fetchVerifiedSession(): Promise<{ user: Record<string, unknown>; access?: unknown } | null> {
  const response = await fetch(`${SESSION_API_BASE}/session`, {
    method: 'GET', credentials: 'include', cache: 'no-store',
  });
  if (!response.ok) return null;
  const data = await response.json();
  if (data?.success !== true || data?.code !== 'SESSION_VALID' || !data?.user?.user_id) return null;
  return data;
}

// =========================================================
// APP
// =========================================================

// Some themed spheres do not scale with their responsive wrapper. Measure the
// visible sphere so the transition matches what the user sees.
function orbTravelGeometry(source: HTMLElement, target: HTMLElement, themeId: string) {
  const wrapper = source.getBoundingClientRect();
  const visibleSphere = themeId === 'aurora' ? '.aurora-orb-shell' : themeId === 'solaris' || themeId === 'lunar-dawn' || themeId === 'jec-skywave' || themeId === 'saturn-veil' ? '.login-solaris-core-shell' : null;
  const from = visibleSphere ? source.querySelector<HTMLElement>(visibleSphere)?.getBoundingClientRect() || wrapper : wrapper;
  const to = visibleSphere ? target.querySelector<HTMLElement>(visibleSphere)?.getBoundingClientRect() || target.getBoundingClientRect() : target.getBoundingClientRect();
  if (!wrapper.width || !from.width || !from.height || !to.width || !to.height) return null;
  const scale = to.width / from.width;
  // Viewport rectangles include the presentation zoom. Keyframe offsets use local CSS pixels.
  const zoom = source.currentCSSZoom || Number(getComputedStyle(source.closest('.studio-content, .ea-main') ?? source).zoom) || 1;
  const wrapperX = wrapper.left + wrapper.width / 2, wrapperY = wrapper.top + wrapper.height / 2;
  return {
    scale,
    dx: (to.left + to.width / 2 - (wrapperX + (from.left + from.width / 2 - wrapperX) * scale)) / zoom,
    dy: (to.top + to.height / 2 - (wrapperY + (from.top + from.height / 2 - wrapperY) * scale)) / zoom,
  };
}

function AppContent() {
  const { themeId, theme, isStaticTheme, isLight } = useTheme();
  const [authenticatedUser, setAuthenticatedUser] = useState<AuthenticatedUser | null>(
    () => readStoredAuthenticatedUser()
  );
  // Never treat localStorage as proof of authentication.
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  const [sessionChecking, setSessionChecking] = useState<boolean>(true);
  const [isWidgetMode, setIsWidgetMode] = useState(false);
  const [lobbyPage, setLobbyPage] = useState<'home' | 'dashboards' | 'app' | 'architecture'>('home');
  const [showManager, setShowManager] = useState(false);
  const [architectureEntering, setArchitectureEntering] = useState(false);
  const [architectureIntro, setArchitectureIntro] = useState(false);
  const [architectureReturning, setArchitectureReturning] = useState<'travel' | 'handoff' | null>(null);
  const [studioEntering, setStudioEntering] = useState<'prepare' | 'intro' | null>(null);
  const [studioReturning, setStudioReturning] = useState<'travel' | 'handoff' | null>(null);
  const [architectureGrant, setArchitectureGrant] = useState<string | null>(null);
  const sessionUserId = authenticatedUser?.user_id;
  const authorizedRouteKeys = useMemo(() => grantedRoutes(authenticatedUser?.menus), [authenticatedUser]);
  const hasEaMenu = authorizedRouteKeys.has(ARCHITECTURE_ROUTE);
  const canArchitecture = Boolean(hasEaMenu && isLoggedIn && !isWidgetMode && sessionUserId && architectureGrant === sessionUserId);

  useEffect(() => {
    setArchitectureGrant(null);
    if (!hasEaMenu || !isLoggedIn || isWidgetMode || !sessionUserId) return;
    const controller = new AbortController();
    void checkWorkspaceAccess(controller.signal).then(allowed => {
      if (allowed && !controller.signal.aborted) setArchitectureGrant(sessionUserId);
    }).catch(() => { /* Keep the tile unavailable when permission cannot be verified. */ });
    return () => controller.abort();
  }, [isLoggedIn, isWidgetMode, sessionUserId, hasEaMenu]);
  const [revenueVoiceRequest, setRevenueVoiceRequest] = useState<{ transcript: string }>();
  const [openStudioDesigner, setOpenStudioDesigner] = useState(false);
  const [designerTarget, setDesignerTarget] = useState<string | undefined>();
  const [alertTarget,setAlertTarget] = useState<AlertTarget>();
  const [designerTargetNative, setDesignerTargetNative] = useState(false);
  const [dashboardFolderOrigin, setDashboardFolderOrigin] = useState<DOMRect | null>(null);
  const [universeWarp, setUniverseWarp] = useState(false);
  const warpTimers = useRef<number[]>([]);
  const warping = useRef(false);
  useEffect(() => () => { warpTimers.current.forEach(window.clearTimeout); }, []);
  const [selectedHealthcareId, setSelectedHealthcareId] =
    useState<string>('');

  // Navigation
  const [activeMenuId, setActiveMenuId] = useState<string>(
    'company_performance'
  );
  const authorizedRouteList = useMemo(
    () => Array.from(authorizedRouteKeys),
    [authorizedRouteKeys]
  );
  const canAccess = useCallback((routeKey: string) => (
    isWidgetMode ? routeKey === 'widget_revenue' : authorizedRouteKeys.has(routeKey)
  ), [isWidgetMode, authorizedRouteKeys]);
  const authorizedMenus = HARDCODED_MENU
    .map(category => ({ ...category, children: category.children?.filter(menu => canAccess(menu.id)) }))
    .filter(category => category.children ? category.children.length > 0 : canAccess(category.id));
  const lobbyDashboards = authorizedMenus.flatMap(group => group.children || []).map(item => ({id:item.id,label:item.label}));
  if (canAccess('executive_briefing') && !lobbyDashboards.some(item => item.id === 'executive_briefing')) {
    lobbyDashboards.unshift({id:'executive_briefing',label:'Executive Briefing'});
  }
  if (canAccess('dashboard_designer')) {
    lobbyDashboards.push({id:'dashboard_designer', label:'Dashboard Designer (Legacy)'});
  }
  const firstAuthorizedRoute = SCREEN_ORDER.find(canAccess) ?? '';
  const [expandedGroups, setExpandedGroups] = useState<
    Record<string, boolean>
  >({ financial: true });
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [isSidebarPinned, setIsSidebarPinned] = useState(false);
  const [isMobileView, setIsMobileView] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 768;
  });

  // An unpinned sidebar behaves as a floating drawer on all screen sizes.
  useEffect(() => {
    const handleResize = () => {
      setIsMobileView(window.innerWidth < 768);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Restore only after backend verifies the HttpOnly cookie. An old localStorage
  // identity cannot independently unlock a dashboard.
  useEffect(() => {
    let alive = true;
    const restore = async () => {
      try {
        const verified = await fetchVerifiedSession();
        if (!alive) return;
        const cached = readStoredAuthenticatedUser();
        if (!verified) {
          if (import.meta.env.VITE_LOCAL_ORGANIZATIONS==='YES_LOCAL_ONLY'
              && new URLSearchParams(location.search).get('core_view')==='login'
              && new URLSearchParams(location.search).get('mode')!=='manual') {
            const {organizationApi}=await import('./marketing/organizationApi');
            const profile=await organizationApi('session',{}).catch(()=>null);
            if (!alive) return;
            if (profile) { location.replace('/?core_view=organization'); return; }
          }
          setAuthenticatedUser(null);
          setIsLoggedIn(false);
          localStorage.removeItem('core_authenticated_user');
          return;
        }
        const user = verified.user;
        const uid = String(user.user_id);
        // Only the verified session can restore grants, including revocations.
        const sameUser = cached?.user_id === uid;
        const access = verified.access as Pick<AuthenticatedUser, 'groups' | 'menus'> | undefined;
        const sessionMenus = Array.isArray(access?.menus) ? access.menus : [];
        const restoredRoutes = grantedRoutes(sessionMenus);
        const identity = {
          ...(sameUser ? cached : {}),
          user_id: uid,
          username: String(user.username || (sameUser ? cached?.username : '') || uid),
          display_name: String(user.display_name || (sameUser ? cached?.display_name : '') || user.username || uid),
          groups: Array.isArray(access?.groups) ? access.groups : [],
          menus: sessionMenus,
          auth_method: sameUser ? cached?.auth_method ?? 'manual' : 'manual',
          authenticated_at: sameUser ? cached?.authenticated_at ?? new Date().toISOString() : new Date().toISOString(),
        } as AuthenticatedUser;
        const linkedRoute = restoredRoutes.has('revenue_composition') ? revenueCompositionDeepLink() : undefined;
        const lastRoute = linkedRoute || readLastRoute(uid, identity.menus);
        let savedWorkspace = '';
        try { const stored = JSON.parse(sessionStorage.getItem(LAST_WORKSPACE_KEY) || 'null'); if (stored?.userId === uid) savedWorkspace = stored.workspace; } catch { /* Storage is optional. */ }
        if (!linkedRoute && savedWorkspace === 'architecture' && restoredRoutes.has(ARCHITECTURE_ROUTE)) {
          try { if (await checkWorkspaceAccess(new AbortController().signal) && alive) setLobbyPage('architecture'); } catch { /* Leave the lobby available. */ }
        } else if (!linkedRoute && savedWorkspace === 'data_studio' && restoredRoutes.has('data_studio')) {
          setActiveMenuId('data_studio'); setLobbyPage('app');
        } else if (!linkedRoute && savedWorkspace === 'dashboards' && restoredRoutes.has('dashboard_folder')) {
          setLobbyPage('dashboards');
        } else if (!linkedRoute && savedWorkspace === 'route' && lastRoute) {
          setLobbyPage('app');
        }
        if (!alive) return;
        if (linkedRoute) setLobbyPage('app');
        if (lastRoute && (linkedRoute || savedWorkspace !== 'data_studio')) {
          setShowManager(lastRoute === 'dashboard_designer');
          if (lastRoute !== 'dashboard_designer') setActiveMenuId(lastRoute);
        }
        setAuthenticatedUser(identity);
        setIsLoggedIn(true);
        localStorage.setItem('core_authenticated_user', JSON.stringify(identity));
      } catch {
        if (!alive) return;
        setAuthenticatedUser(null);
        setIsLoggedIn(false);
        try { localStorage.removeItem('core_authenticated_user'); } catch {}
      } finally {
        if (alive) setSessionChecking(false);
      }
    };
    void restore();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (sessionChecking || !isLoggedIn || isWidgetMode || !authenticatedUser?.user_id) return;
    const workspace = lobbyPage === 'architecture' ? 'architecture' : lobbyPage === 'dashboards' ? 'dashboards' : lobbyPage === 'app' && activeMenuId === 'data_studio' && !showManager ? 'data_studio' : lobbyPage === 'app' && (showManager || activeMenuId !== 'executive_briefing') ? 'route' : 'lobby';
    try { sessionStorage.setItem(LAST_WORKSPACE_KEY, JSON.stringify({ userId: authenticatedUser.user_id, workspace })); } catch { /* Storage is optional. */ }
  }, [sessionChecking, isLoggedIn, isWidgetMode, authenticatedUser?.user_id, lobbyPage, activeMenuId, showManager]);

  // Auto-login for iframe / widget mode
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(
      window.location.hash.split('?')[1] || ''
    );

    if (
      params.get('autologin') === 'true' ||
      hashParams.get('autologin') === 'true'
    ) {
      setIsLoggedIn(true);
      setIsWidgetMode(true);
      setActiveMenuId('widget_revenue');
    }
  }, []);

  // Dashboard Manager
  const requestedRoute = showManager ? 'dashboard_designer' : activeMenuId;
  // Resolve before rendering so stale or unauthorized state never mounts a screen.
  const effectiveRoute = canAccess(requestedRoute) ? requestedRoute : firstAuthorizedRoute;
  const navigateTo = useCallback((routeKey: string, voiceTranscript?: string) => {
    if (!isLoggedIn || !REGISTERED_ROUTES.has(routeKey) || !canAccess(routeKey)) return;
    setRevenueVoiceRequest(routeKey === 'revenue_composition' && voiceTranscript ? { transcript: voiceTranscript } : undefined);
    setLobbyPage('app');
    setShowManager(routeKey === 'dashboard_designer');
    if (routeKey !== 'dashboard_designer') setActiveMenuId(routeKey);
    if (!isWidgetMode && authenticatedUser?.user_id && routeKey !== 'executive_briefing') saveLastRoute(authenticatedUser.user_id, routeKey);
  }, [isLoggedIn, canAccess, isWidgetMode, authenticatedUser?.user_id]);
  const transitionUniverse = useCallback((next: () => void) => {
    if (warping.current) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { next(); return; }
    warping.current = true;
    setUniverseWarp(true);
    warpTimers.current = [
      window.setTimeout(next, 330),
      window.setTimeout(() => { warping.current = false; setUniverseWarp(false); warpTimers.current = []; }, 850),
    ];
  }, [isStaticTheme]);
  const enterArchitecture = useCallback(() => {
    if (architectureEntering || warping.current) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setLobbyPage('architecture'); return; }
    setArchitectureEntering(true);
  }, [architectureEntering, isStaticTheme]);
  const returnFromArchitecture = useCallback(() => {
    if (architectureReturning || architectureEntering) return;
    setArchitectureIntro(false);
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.querySelector('.ea-shell[data-motion="off"]')) { setLobbyPage('home'); return; }
    setArchitectureReturning('travel');
  }, [architectureReturning, architectureEntering, isStaticTheme]);
  useEffect(() => {
    if (!isLoggedIn || lobbyPage !== 'app' || effectiveRoute !== 'data_studio') setAlertTarget(undefined);
  }, [isLoggedIn,lobbyPage,effectiveRoute]);
  const enterStudio = useCallback((target?:AlertTarget) => {
    if (studioEntering || studioReturning || warping.current || !canAccess('data_studio')) return;
    setDesignerTarget(undefined);
    setOpenStudioDesigner(false);
    if (target) {
      setAlertTarget(target);
      navigateTo('data_studio');
      return;
    }
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { navigateTo('data_studio'); return; }
    setStudioEntering('prepare');
  }, [studioEntering, studioReturning, canAccess, isStaticTheme, navigateTo]);
  const returnFromStudio = useCallback(() => {
    if (studioReturning || studioEntering) return;
    if (isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setDesignerTarget(undefined); setLobbyPage('home'); return; }
    setStudioReturning('travel');
  }, [studioEntering, studioReturning, isStaticTheme]);
  useEffect(() => {
    if (studioEntering !== 'prepare') return;
    let first = 0, second = 0, fallback = 0;
    let cancelled = false, completed = false;
    let travel: Animation | undefined;
    const handoff = () => { if (!cancelled && !completed) { completed = true; navigateTo('data_studio'); setStudioEntering('intro'); } };
    first = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
      const source = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      const target = document.querySelector<HTMLElement>('.studio-workspace[data-studio-transition="prepare"] .studio-orb-area .studio-login-core');
      if (!source || !target) { fallback = window.setTimeout(handoff, 550); return; }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { fallback = window.setTimeout(handoff, 550); return; }
      const { dx, dy, scale } = geometry;
      travel = source.animate([{ transform:'translate(0,0) scale(1)' }, { transform:`translate(${dx}px,${dy}px) scale(${scale})` }], { delay:650, duration:1350, easing:'cubic-bezier(.45,0,.2,1)', fill:'forwards' });
      travel.finished.then(handoff).catch(() => {});
      fallback = window.setTimeout(handoff, 5000);
    }); });
    return () => { cancelled = true; cancelAnimationFrame(first); cancelAnimationFrame(second); window.clearTimeout(fallback); if (!completed) travel?.cancel(); };
  }, [studioEntering, navigateTo, themeId]);
  useEffect(() => {
    if (studioEntering !== 'intro') return;
    const timer = window.setTimeout(() => setStudioEntering(null), 2400);
    return () => window.clearTimeout(timer);
  }, [studioEntering]);
  useEffect(() => {
    if (studioReturning !== 'travel') return;
    let first = 0, second = 0, fallback = 0;
    let cancelled = false, completed = false;
    let travel: Animation | undefined;
    const handoff = () => { if (!cancelled && !completed) { completed = true; setStudioReturning('handoff'); } };
    first = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
      const source = document.querySelector<HTMLElement>('.studio-workspace[data-studio-transition="travel"] .studio-orb-area .studio-login-core');
      const target = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      if (!source || !target) { fallback = window.setTimeout(handoff, 550); return; }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { fallback = window.setTimeout(handoff, 550); return; }
      const { dx, dy, scale } = geometry;
      travel = source.animate([{ transform:'translate(0,0) scale(1)' }, { transform:`translate(${dx}px,${dy}px) scale(${scale})` }], { delay:550, duration:1350, easing:'cubic-bezier(.45,0,.2,1)', fill:'forwards' });
      travel.finished.then(handoff).catch(() => {});
      fallback = window.setTimeout(handoff, 5000);
    }); });
    return () => { cancelled = true; cancelAnimationFrame(first); cancelAnimationFrame(second); window.clearTimeout(fallback); if (!completed) travel?.cancel(); };
  }, [studioReturning, themeId]);
  useEffect(() => {
    if (studioReturning !== 'handoff') return;
    const timer = window.setTimeout(() => { setDesignerTarget(undefined); setLobbyPage('home'); setStudioReturning(null); }, 1050);
    return () => window.clearTimeout(timer);
  }, [studioReturning]);
  useEffect(() => {
    if (!architectureEntering) return;
    let firstFrame = 0, secondFrame = 0, finish = 0, handoff = 0;
    let cancelled = false, completed = false;
    const animations: Animation[] = [];
    const showArchitecture = () => {
      if (cancelled || completed) return;
      completed = true;
      setArchitectureIntro(true);
      setLobbyPage('architecture');
      // Keep the original orb and atmosphere mounted underneath EA until its
      // own atmosphere and orb have finished fading in.
      handoff = window.setTimeout(() => setArchitectureEntering(false), 1050);
    };
    const startedAt = performance.now();
    const startTravel = () => {
      if (cancelled) return;
      const source = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      const target = document.querySelector<HTMLElement>('.ea-shell[data-preparing] .ea-theme-orb .studio-login-core');
      if (!source || !target) {
        if (performance.now() - startedAt < 5000) secondFrame = requestAnimationFrame(startTravel);
        else showArchitecture();
        return;
      }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { showArchitecture(); return; }
      const { dx, dy, scale } = geometry;
      const travel = source.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx}px,${dy}px) scale(${scale})` }], { delay: 650, duration: 1350, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'forwards' });
      animations.push(travel);
      travel.finished.then(showArchitecture).catch(() => {});
      finish = window.setTimeout(showArchitecture, 5000);
    };
    firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(startTravel); });
    return () => { cancelled = true; cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); window.clearTimeout(finish); window.clearTimeout(handoff); animations.forEach(animation => animation.cancel()); };
  }, [architectureEntering, themeId]);
  useEffect(() => {
    if (architectureReturning !== 'travel') return;
    let frame = 0, second = 0, fallback = 0;
    let cancelled = false, completed = false;
    let travel: Animation | undefined;
    const handoff = () => { if (!cancelled && !completed) { completed = true; setArchitectureReturning('handoff'); } };
    frame = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
      const source = document.querySelector<HTMLElement>('.ea-shell .ea-orb');
      const target = document.querySelector<HTMLElement>('.lobby-command-workspace .studio-orb-area .studio-login-core');
      if (!source || !target) { fallback = window.setTimeout(handoff, 550); return; }
      const geometry = orbTravelGeometry(source, target, themeId);
      if (!geometry) { fallback = window.setTimeout(handoff, 550); return; }
      const { dx, dy, scale } = geometry;
      travel = source.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx}px,${dy}px) scale(${scale})` }], { delay: 550, duration: 1350, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'forwards' });
      travel.finished.then(handoff).catch(() => {});
      fallback = window.setTimeout(handoff, 5000);
    }); });
    return () => { cancelled = true; cancelAnimationFrame(frame); cancelAnimationFrame(second); window.clearTimeout(fallback); if (!completed) travel?.cancel(); };
  }, [architectureReturning, themeId]);
  useEffect(() => {
    if (architectureReturning !== 'handoff') return;
    const timer = window.setTimeout(() => { setLobbyPage('home'); setArchitectureReturning(null); }, 1050);
    return () => window.clearTimeout(timer);
  }, [architectureReturning]);
  useEffect(() => {
    if (!architectureIntro) return;
    const timer = window.setTimeout(() => setArchitectureIntro(false), 8500);
    return () => window.clearTimeout(timer);
  }, [architectureIntro]);
  const firstDashboardRoute = SCREEN_ORDER.find(route => route !== 'dashboard_designer' && canAccess(route));
  const closeDashboardDesigner = () => {
    if (firstDashboardRoute) {
      navigateTo(activeMenuId !== 'dashboard_designer' && canAccess(activeMenuId) ? activeMenuId : firstDashboardRoute);
    } else {
      setShowManager(false);
      setLobbyPage('home');
    }
  };

  // Management / settings dropdown in the global header.
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showMyAccount, setShowMyAccount] = useState(false);
  const [showVoiceCommandGuide, setShowVoiceCommandGuide] = useState(false);
  const lastGlobalVoiceCommandRef = useRef<{ transcript: string; at: number }>({ transcript: '', at: 0 });
  const [postLoginTourReplaySignal, setPostLoginTourReplaySignal] = useState(0);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (
        settingsMenuRef.current &&
        !settingsMenuRef.current.contains(event.target as Node)
      ) {
        setShowSettingsMenu(false);
      }
    };

    if (showSettingsMenu) {
      document.addEventListener('mousedown', handlePointerDown);
    }

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [showSettingsMenu]);

  const openMyAccount = useCallback(() => {
    SciFiAudio.playBeep(735, 'sine', 0.05, 0.028);
    setShowMyAccount(true);
    setShowSettingsMenu(false);
    if (!isSidebarPinned) setIsSidebarExpanded(false);
  }, [isSidebarPinned]);

  const openVoiceCommandGuide = useCallback(() => {
    SciFiAudio.playBeep(805, 'triangle', 0.06, 0.032);
    setShowVoiceCommandGuide(true);
    setShowSettingsMenu(false);
    if (!isSidebarPinned) setIsSidebarExpanded(false);
  }, [isSidebarPinned]);

  const openUserManagement = useCallback(() => {
    if (!canAccess('user_management')) return;
    SciFiAudio.playBeep(760, 'sine', 0.06, 0.035);
    navigateTo('user_management');
    setShowSettingsMenu(false);
    if (!isSidebarPinned) setIsSidebarExpanded(false);
  }, [isSidebarPinned, canAccess, navigateTo]);

  const openGroupManagement = useCallback(() => {
    if (!canAccess('group_management')) return;
    SciFiAudio.playBeep(790, 'sine', 0.06, 0.035);
    navigateTo('group_management');
    setShowSettingsMenu(false);
    if (!isSidebarPinned) setIsSidebarExpanded(false);
  }, [isSidebarPinned, canAccess, navigateTo]);

  const openDashboardDesigner = useCallback(() => {
    if (!canAccess('studio_designer')) return;
    SciFiAudio.playBeep(850, 'sine', 0.08, 0.04);
    setShowSettingsMenu(false);
    setDesignerTarget(undefined);
    setDesignerTargetNative(false);
    navigateTo('data_studio');
    setOpenStudioDesigner(true);
  }, [canAccess, navigateTo]);

  const preparePostLoginTourStep = useCallback((_stepId: PostLoginTourStepId) => {
    setShowMyAccount(false);
    setShowSettingsMenu(false);
    setIsSidebarExpanded(false);
  }, []);

  const [dashboardItems, setDashboardItems] = useState<any[]>(() => {
    const saved = localStorage.getItem('coa_dashboard_layout');

    return saved
      ? JSON.parse(saved)
      : [
          {
            id: '1',
            title: 'Tren Pendapatan',
            x: 0,
            y: 0,
            w: 6,
            h: 4,
            content: 'Quarterly Revenue',
          },
          {
            id: '2',
            title: 'Exsum Revenue',
            x: 6,
            y: 0,
            w: 6,
            h: 4,
            content: 'Revenue Summary',
          },
          {
            id: '3',
            title: 'Exsum Material',
            x: 0,
            y: 4,
            w: 6,
            h: 4,
            content: 'Material Summary',
          },
          {
            id: '4',
            title: 'Exsum Doctor Fee',
            x: 6,
            y: 4,
            w: 6,
            h: 4,
            content: 'Doctor Fee Summary',
          },
        ];
  });

  useEffect(() => {
    localStorage.setItem(
      'coa_dashboard_layout',
      JSON.stringify(dashboardItems)
    );
  }, [dashboardItems]);

  const [healthcareList, setHealthcareList] = useState<HealthcareItem[]>([]);
  const [healthcareLoading, setHealthcareLoading] = useState(false);
  const [healthcareError, setHealthcareError] = useState<string | null>(null);

  // Global Voice Command
  const [voiceStatus, setVoiceStatus] = useState('idle');
  const [coraWake, setCoraWake] = useState<CoraVoiceState>('idle');
  const [archiveRepeatRequired, setArchiveRepeatRequired] = useState(false);
  const [pendingVoiceGreeting, setPendingVoiceGreeting] = useState<{ name: string; language: CoraLanguage; direct: boolean } | null>(null);
  const loginConversationPending = useRef(0);
  const allowLoginConversation = useRef(false);
  const inBriefing = lobbyPage === 'app' && effectiveRoute === 'executive_briefing';
  const [briefingCommands, setBriefingCommands] = useState<LocalVoiceCommands>();
  const { isListening, isEnabled, toggleListening, stopListening, pauseListening, resumeListening } = useVoiceCommand({
    localCommands: inBriefing ? briefingCommands : undefined,
    onStatusChange: setVoiceStatus,
    active: isLoggedIn && !sessionChecking && !isWidgetMode,
    suspended: Boolean(pendingVoiceGreeting) || coraWake === 'verifying' || (inBriefing && !briefingCommands),
  });
  useEffect(() => {
    // A voice-verified entry pauses the recognizer until narration has ended.
    if (inBriefing && briefingCommands) resumeListening();
  }, [inBriefing, briefingCommands, resumeListening]);
  const coraWakeUntil = useRef(0);
  const coraArchiveFragment = useRef('');
  const coraTimer = useRef<number | undefined>(undefined);
  const coraReplyUntil = useRef(0);
  const archiveVerification = useRef<AbortController | null>(null);
  const archiveCapture = useRef<{ controller: AbortController; recording: ReturnType<typeof startArchiveRecording>; ready: boolean } | null>(null);
  const closeCora = useCallback(() => { setArchiveRepeatRequired(false); archiveCapture.current?.controller.abort(); archiveCapture.current = null; coraWakeUntil.current = 0; coraArchiveFragment.current = ''; window.clearTimeout(coraTimer.current); setCoraWake('idle'); }, []);
  const showCoraSuccess = useCallback(() => { closeCora(); setCoraWake('success'); coraTimer.current = window.setTimeout(closeCora, 1800); }, [closeCora]);
  // This is the existing wake window and recording path, also used after an
  // authenticated voice login. Archive verification still requires fresh audio.
  const openCoraWindow = useCallback((durationMs: number) => {
    if (document.hidden || archiveVerification.current) return;
    closeCora();
    const captureController = new AbortController();
    const recording = startArchiveRecording(captureController.signal);
    const capture = { controller: captureController, recording, ready: false };
    archiveCapture.current = capture;
    coraWakeUntil.current = Date.now() + durationMs;
    setCoraWake('preparing');
    coraTimer.current = window.setTimeout(closeCora, durationMs);
    void recording.then(() => {
      if (archiveCapture.current === capture && !captureController.signal.aborted) {
        capture.ready = true;
        setCoraWake('listening');
      }
    }).catch(() => {
      if (archiveCapture.current === capture && !captureController.signal.aborted) {
        archiveCapture.current = null;
        coraWakeUntil.current = 0;
        setCoraWake('verification-error');
        window.clearTimeout(coraTimer.current);
        coraTimer.current = window.setTimeout(closeCora, 10000);
      }
    });
  }, [closeCora]);
  // Navigation is already committed before the greeting starts. The recognizer
  // is suspended until speech actually completes, fails, or reaches its timeout.
  useEffect(() => {
    if (!pendingVoiceGreeting || !isLoggedIn || isWidgetMode) return;
    const controller = new AbortController();
    const { name, language, direct } = pendingVoiceGreeting;
    void speakLocalCoraGreeting(coraGreeting(name, language, direct), language, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (controller.signal.aborted) return;
        loginConversationPending.current = allowLoginConversation.current ? Date.now() + 8000 : 0;
        setPendingVoiceGreeting(null);
      });
    return () => controller.abort();
  }, [pendingVoiceGreeting, isLoggedIn, isWidgetMode]);
  // Wait for microphone readiness, then begin the 10-second follow-up window.
  // If permission is unavailable, retain the existing manual Voice toggle.
  useEffect(() => {
    if (!isLoggedIn || isWidgetMode || pendingVoiceGreeting || !isListening || !isEnabled || document.hidden) return;
    const until = loginConversationPending.current;
    if (!until) return;
    loginConversationPending.current = 0;
    if (Date.now() > until || (lobbyPage === 'app' && effectiveRoute === 'executive_briefing')) return;
    openCoraWindow(10000);
  }, [isLoggedIn, isWidgetMode, pendingVoiceGreeting, isListening, isEnabled, lobbyPage, effectiveRoute, openCoraWindow]);
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) return;
      loginConversationPending.current = 0;
      allowLoginConversation.current = false;
      if (!archiveVerification.current) closeCora();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [closeCora]);
  const toggleVoice = useCallback(() => {
    if (isEnabled) {
      allowLoginConversation.current = false;
      loginConversationPending.current = 0;
      archiveVerification.current?.abort();
      archiveVerification.current = null;
      closeCora();
    }
    toggleListening();
  }, [isEnabled, toggleListening, closeCora]);
  const replyAndResume = useCallback(async (english: boolean, messageId: string, messageEn: string) => {
    pauseListening();
    coraReplyUntil.current = Number.POSITIVE_INFINITY;
    let timeout: number | undefined;
    try {
      await Promise.race([
        speakFriday(english ? messageEn : messageId, { lang: english ? 'en-US' : 'id-ID', cancelExisting: false }),
        new Promise<void>(resolve => { timeout = window.setTimeout(resolve, 8000); }),
      ]);
    } catch {
      // Voice output is optional; keep the visual response and restore listening.
    } finally {
      window.clearTimeout(timeout);
      coraReplyUntil.current = Date.now() + 500;
      resumeListening();
    }
  }, [pauseListening, resumeListening]);
  useEffect(() => () => window.clearTimeout(coraTimer.current), []);
  useEffect(() => { if (!isEnabled && !archiveVerification.current) closeCora(); }, [isEnabled, closeCora]);
  useEffect(() => () => { archiveVerification.current?.abort(); archiveCapture.current?.controller.abort(); }, []);

  // Global voice commands. Commands are resolved from one bounded-phrase registry
  // so one transcript cannot accidentally trigger multiple generic includes().
  useEffect(() => {
    const handleGlobalVoiceCommand = (event: Event) => {
      const rawTranscript = String((event as CustomEvent<string>).detail ?? '');
      let transcript = normalizeVoiceTranscript(rawTranscript);
      if (!transcript || !isLoggedIn || isWidgetMode || pendingVoiceGreeting) return;
      const nowForWake = Date.now();
      if (nowForWake < coraReplyUntil.current) return;
      const wake = isCoraWakePhrase(transcript);
      // A combined wake + archive command must not discard a ready fresh recording.
      if (wake && !(isArchive101Command(transcript) && archiveCapture.current && coraWakeUntil.current > nowForWake)) openCoraWindow(12000);
      if (coraWakeUntil.current > nowForWake && !wake && coraArchiveFragment.current) {
        transcript = `${coraArchiveFragment.current} ${transcript}`;
        coraArchiveFragment.current = '';
      }
      rememberCoraLanguage(transcript);
      const wakeCommand = resolveVoiceCommand(transcript, GLOBAL_VOICE_COMMANDS);
      const archiveRequested = isArchive101Command(transcript) || (coraWakeUntil.current > nowForWake && wakeCommand?.id === 'nav_executive_briefing');
      if (archiveRequested) {
        if (canAccess('executive_briefing')) {
          if (archiveVerification.current) return;
          const capture = archiveCapture.current;
          // A standalone or early command cannot authenticate using audio that
          // has not been recorded. Arm a fresh recording and request repetition.
          if (!capture || coraWakeUntil.current <= nowForWake) {
            openCoraWindow(12000);
            setArchiveRepeatRequired(true);
            return;
          }
          if (!capture.ready) {
            setArchiveRepeatRequired(true);
            return;
          }
          setArchiveRepeatRequired(false);
          archiveCapture.current = null;
          const controller = capture?.controller ?? new AbortController();
          archiveVerification.current = controller;
          coraWakeUntil.current = 0;
          window.clearTimeout(coraTimer.current);
          pauseListening();
          setCoraWake('verifying');
          const english = getCoraLanguage() === 'en';
          void (async () => {
            try {
              if (!capture) throw new Error('RECORDING_UNAVAILABLE');
              const recording = await capture.recording;
              const audio = await recording.finish();
              const verified = await verifyArchiveSpeaker(audio, csrfCookie(), controller.signal);
              if (controller.signal.aborted) return;
              if (!verified) {
                setCoraWake('denied');
                coraTimer.current = window.setTimeout(closeCora, 5000);
                await replyAndResume(english, 'Anda tidak memiliki akses ke arsip ini.', 'You do not have access to this archive.');
                return;
              }
              pauseListening();
              showCoraSuccess();
              queueExecutiveBriefingAutoRun('voice');
              navigateTo('executive_briefing');
            } catch (error) {
              if (!controller.signal.aborted) {
                setCoraWake(error instanceof Error && error.message === 'BACKEND_RESTART_REQUIRED' ? 'backend-outdated' : 'verification-error');
                coraTimer.current = window.setTimeout(closeCora, 10000);
                resumeListening();
              }
            } finally {
              if (archiveVerification.current === controller) archiveVerification.current = null;
            }
          })();
        } else {
          setArchiveRepeatRequired(false);
          archiveCapture.current?.controller.abort();
          archiveCapture.current = null;
          coraWakeUntil.current = 0;
          setCoraWake('denied');
          window.clearTimeout(coraTimer.current);
          coraTimer.current = window.setTimeout(closeCora, 4000);
          const english = getCoraLanguage() === 'en';
          void replyAndResume(english, 'Anda tidak memiliki akses ke arsip ini.', 'You do not have access to this archive.');
        }
        return;
      }
      if (coraWakeUntil.current > nowForWake && wakeCommand && ['nav_company_performance', 'nav_daily_tracking', 'nav_iol_usage', 'nav_revenue_composition', 'nav_data_studio'].includes(wakeCommand.id)) {
        const route = wakeCommand.routeKey;
        closeCora();
        if (route && canAccess(route)) { navigateTo(route, transcript); showCoraSuccess(); }
        return;
      }
      const scopedWakeCommand = lobbyPage === 'app' && resolveVoiceCommand(transcript,
        effectiveRoute === 'company_performance' ? COMPANY_PERFORMANCE_VOICE_COMMANDS :
        effectiveRoute === 'daily_tracking' ? DAILY_TRACKING_VOICE_COMMANDS : []);
      const healthcareWakeCommand = lobbyPage === 'app' &&
        (effectiveRoute === 'company_performance' || effectiveRoute === 'daily_tracking') &&
        ['healthcare', 'cabang', 'unit bisnis', 'business unit', 'site', 'node'].some(term => containsVoicePhrase(transcript, term)) &&
        ['pilih', 'tampilkan', 'munculkan', 'buka', 'ganti', 'ubah', 'filter', 'gunakan', 'set', 'semua', 'seluruh', 'all', 'reset'].some(term => containsVoicePhrase(transcript, term));
      if (coraWakeUntil.current > nowForWake && (scopedWakeCommand || healthcareWakeCommand || (wakeCommand && wakeCommand.id !== 'nav_executive_briefing'))
          && !/\b(?:arsip|archive)\b/.test(transcript)) closeCora();
      if (wake && !scopedWakeCommand && !healthcareWakeCommand && (isCoraWakeOnly(transcript) || !/\b(?:buka|bukakan|open|arsip|archive)\b/.test(transcript))) return;
      if (coraWakeUntil.current > nowForWake) {
        // Speech recognition can split “open archive” and the number into
        // separate final results. Keep the first fragment while waiting.
        if (isIncompleteArchiveCommand(transcript)) {
          coraArchiveFragment.current = transcript;
          return;
        }
        // Ignore isolated filler words or background noise while waiting for
        // an archive command; only reject once a recognizable request arrives.
        if (!/\b(?:arsip|archive|buka|bukakan|open)\b/.test(transcript)) return;
        console.info('[CORA arsip] Transkripsi perintah:', transcript.slice(0, 160));
        archiveCapture.current?.controller.abort();
        archiveCapture.current = null;
        coraWakeUntil.current = 0;
        setCoraWake('not-found');
        window.clearTimeout(coraTimer.current);
        coraTimer.current = window.setTimeout(closeCora, 4000);
        const english = getCoraLanguage() === 'en';
        void replyAndResume(english, 'Data arsip tidak ditemukan.', 'Archive not found.');
        return;
      }

      // Recognition engines can emit the same final transcript more than once.
      const now = Date.now();
      if (
        lastGlobalVoiceCommandRef.current.transcript === transcript &&
        now - lastGlobalVoiceCommandRef.current.at < 1100
      ) return;

      // Healthcare selection is application-level state, so handle it here before
      // scoped dashboard resolution. App owns selectedHealthcareId; processing it
      // here makes Company Performance and Daily Tracking follow the same state path
      // as manual healthcare selection, without relying on dashboard-local listeners.
      const healthcareDashboardActive = lobbyPage === 'app' && (
        effectiveRoute === 'company_performance' || effectiveRoute === 'daily_tracking');

      if (healthcareDashboardActive) {
        const healthcareContext =
          containsVoicePhrase(transcript, 'healthcare') ||
          containsVoicePhrase(transcript, 'cabang') ||
          containsVoicePhrase(transcript, 'unit bisnis') ||
          containsVoicePhrase(transcript, 'business unit') ||
          containsVoicePhrase(transcript, 'site') ||
          containsVoicePhrase(transcript, 'node');

        if (healthcareContext) {
          const resetHealthcareIntent =
            containsVoicePhrase(transcript, 'semua') ||
            containsVoicePhrase(transcript, 'seluruh') ||
            containsVoicePhrase(transcript, 'all') ||
            containsVoicePhrase(transcript, 'reset') ||
            containsVoicePhrase(transcript, 'hapus filter');

          if (resetHealthcareIntent) {
            lastGlobalVoiceCommandRef.current = { transcript, at: now };
            setSelectedHealthcareId('');
            SciFiAudio.playBeep(500, 'sine', 0.1, 0.05);
            return;
          }

          const chooseHealthcareIntent =
            containsVoicePhrase(transcript, 'pilih') ||
            containsVoicePhrase(transcript, 'tampilkan') ||
            containsVoicePhrase(transcript, 'munculkan') ||
            containsVoicePhrase(transcript, 'buka') ||
            containsVoicePhrase(transcript, 'ganti') ||
            containsVoicePhrase(transcript, 'ubah') ||
            containsVoicePhrase(transcript, 'filter') ||
            containsVoicePhrase(transcript, 'gunakan') ||
            containsVoicePhrase(transcript, 'set');

          if (chooseHealthcareIntent) {
            const mentionedHealthcare = findVoiceHealthcare(transcript, healthcareList);
            if (mentionedHealthcare.length === 1) {
              lastGlobalVoiceCommandRef.current = { transcript, at: now };
              setSelectedHealthcareId(mentionedHealthcare[0].id);
              SciFiAudio.playBeep(650, 'square', 0.1, 0.05);
              return;
            }
          }
        }
      }

      // Active dashboard commands take precedence over global navigation/settings.
      // This prevents one sentence from executing both a dashboard action and a
      // global action when phrases happen to overlap.
      const activeScopeCommands =
        lobbyPage !== 'app' ? [] : effectiveRoute === 'company_performance'
          ? COMPANY_PERFORMANCE_VOICE_COMMANDS
          : effectiveRoute === 'daily_tracking'
            ? DAILY_TRACKING_VOICE_COMMANDS
            : [];
      if (activeScopeCommands.length && resolveVoiceCommand(transcript, activeScopeCommands)) {
        return;
      }

      const command = resolveVoiceCommand(transcript, GLOBAL_VOICE_COMMANDS);
      if (!command) return;
      lastGlobalVoiceCommandRef.current = { transcript, at: now };

      switch (command.id) {
        case 'voice_guide_open':
          setShowVoiceCommandGuide(true);
          setShowSettingsMenu(false);
          SciFiAudio.playBeep(805, 'triangle', 0.06, 0.032);
          return;
        case 'voice_guide_close':
          setShowVoiceCommandGuide(false);
          SciFiAudio.playBeep(620, 'sine', 0.05, 0.025);
          return;
        case 'sidebar_open':
          setIsSidebarExpanded(true);
          SciFiAudio.playBeep(700, 'sine', 0.05, 0.03);
          return;
        case 'sidebar_close':
          setIsSidebarExpanded(false);
          SciFiAudio.playBeep(700, 'sine', 0.05, 0.03);
          return;
        case 'nav_company_performance':
          if (canAccess('company_performance')) navigateTo('company_performance');
          return;
        case 'nav_daily_tracking':
          if (canAccess('daily_tracking')) navigateTo('daily_tracking');
          return;
        case 'nav_iol_usage':
          if (canAccess('iol_usage')) navigateTo('iol_usage');
          return;
        case 'nav_revenue_composition':
          if (canAccess('revenue_composition')) navigateTo('revenue_composition', transcript);
          return;
        case 'nav_data_studio':
          if (canAccess('data_studio')) navigateTo('data_studio');
          return;
        default:
          return;
      }
    };

    window.addEventListener('coa-voice-command', handleGlobalVoiceCommand as EventListener);
    return () => window.removeEventListener('coa-voice-command', handleGlobalVoiceCommand as EventListener);
  }, [canAccess, navigateTo, effectiveRoute, lobbyPage, healthcareList, isListening, toggleListening, isLoggedIn, isWidgetMode, closeCora, showCoraSuccess, stopListening, pauseListening, resumeListening, replyAndResume, pendingVoiceGreeting, openCoraWindow]);

  useEffect(() => {
    if (isMobileView && !isSidebarPinned) {
      setIsSidebarExpanded(false);
    }
  }, [isMobileView, isSidebarPinned]);

  const logoutInFlight = useRef(false);
  const handleResetToLogin = useCallback(async () => {
    resetCoraLanguage();
    if (logoutInFlight.current) return;
    logoutInFlight.current = true;
    try {
      const csrf = csrfCookie();
      const response = await fetch(`${SESSION_API_BASE}/logout`, {
        method: 'POST', credentials: 'include', cache: 'no-store',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.success !== true || data?.code !== 'LOGGED_OUT') throw new Error('LOGOUT_FAILED');
    } catch {
      await coreAlert(getAppLanguage() === 'id'
        ? 'Logout gagal. Sesi belum dipastikan berakhir; periksa koneksi lalu coba lagi.'
        : 'Sign out failed. The session may still be active; check your connection and try again.');
      logoutInFlight.current = false;
      return;
    }
    archiveVerification.current?.abort();
    archiveVerification.current = null;
    allowLoginConversation.current = false;
    loginConversationPending.current = 0;
    setPendingVoiceGreeting(null);
    stopListening();
    closeCora();
    SciFiAudio.playBeep(400, 'sawtooth', 0.15, 0.05);
    setIsLoggedIn(false);
    setAuthenticatedUser(null);
    setIsWidgetMode(false);
    setLobbyPage('home');
    setDesignerTarget(undefined);
    setOpenStudioDesigner(false);
    setShowManager(false);
    setShowSettingsMenu(false);
    setShowMyAccount(false);
    setShowVoiceCommandGuide(false);
    setActiveMenuId('company_performance');
    try { sessionStorage.removeItem(LAST_ROUTE_KEY); sessionStorage.removeItem(LAST_WORKSPACE_KEY); } catch { /* Storage is optional. */ }
    try { localStorage.removeItem('core_authenticated_user'); } catch {
      // Reactive identity and widget state are cleared even when storage is unavailable.
    }
    logoutInFlight.current = false;
    return true;
  }, [stopListening, closeCora]);

  // Healthcare master. Kept as a reusable callback so the dashboard can retry
  // manually when the initial BEAM request fails.
  const fetchHealthcareMaster = useCallback(async (): Promise<boolean> => {
    setHealthcareLoading(true);
    setHealthcareError(null);

    try {
      const res = await readCompanyReport('healthcare');

      if (!res.ok) {
        throw new Error(`BEAM healthcare request failed (${res.status})`);
      }

      const json = await res.json();
      const rawData = json?.data || [];

      if (!Array.isArray(rawData)) {
        throw new Error('BEAM healthcare response is not an array');
      }

      const formattedData: HealthcareItem[] = rawData
        .map((item: any) => ({
          healthcareID: String(item?.healthcareID ?? '').trim(),
          healthcareName: String(item?.healthcareName ?? '').trim(),
        }))
        .filter((item: HealthcareItem) => item.healthcareID && item.healthcareName);

      if (formattedData.length === 0) {
        throw new Error('BEAM returned an empty healthcare list');
      }

      setHealthcareList(formattedData);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Gagal mengambil data healthcare';
      setHealthcareError(message);
      console.error('Gagal mengambil data healthcare:', error);
      return false;
    } finally {
      setHealthcareLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchHealthcareMaster();
  }, [fetchHealthcareMaster]);

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  // =======================================================
  // LOGIN
  // =======================================================

  if (sessionChecking && !isWidgetMode) {
    return <div role="status" className="flex h-screen w-screen items-center justify-center bg-slate-950 text-sm text-cyan-100">Validating session…</div>;
  }

  if (!isLoggedIn) {
    return (
      <LoginPortal
        onLoginSuccess={(hcId, session, requestedRoute, voiceCommand) => {
          setSelectedHealthcareId(hcId || '');
          setAuthenticatedUser(session ?? null);
          setIsWidgetMode(false);
          setShowManager(false);

          if (voiceCommand && !requestedRoute) rememberCoraLanguage(voiceCommand.transcript);
          const voiceRoute = voiceCommand && (isArchive101Command(voiceCommand.transcript)
            ? 'executive_briefing'
            : resolveVoiceCommand(voiceCommand.transcript, GLOBAL_VOICE_COMMANDS)?.routeKey);
          const targetRoute = requestedRoute || voiceRoute || revenueCompositionDeepLink();
          const requestedRouteIsAuthorized = Boolean(
            targetRoute &&
            targetRoute !== 'executive_briefing' &&
            REGISTERED_ROUTES.has(targetRoute) &&
            grantedRoutes(session?.menus).has(targetRoute)
          );

          setRevenueVoiceRequest(requestedRouteIsAuthorized && targetRoute === 'revenue_composition' && voiceCommand
            ? { transcript: voiceCommand.transcript } : undefined);
          setLobbyPage(requestedRouteIsAuthorized ? 'app' : 'home');
          if (requestedRouteIsAuthorized && targetRoute) {
            setActiveMenuId(targetRoute);
            if (session?.user_id) saveLastRoute(session.user_id, targetRoute);

          }

          allowLoginConversation.current = session?.auth_method === 'voice' && targetRoute !== 'executive_briefing';
          loginConversationPending.current = 0;
          if (session && targetRoute !== 'executive_briefing') {
            setPendingVoiceGreeting({ name: session.display_name || session.username, language: getCoraLanguage(), direct: requestedRouteIsAuthorized });
          }
          setIsLoggedIn(true);
          if (voiceCommand && targetRoute === 'executive_briefing') {
            const denied = () => {
              setCoraWake('denied');
              window.clearTimeout(coraTimer.current);
              coraTimer.current = window.setTimeout(closeCora, 5000);
              void replyAndResume(getCoraLanguage() === 'en', 'Anda tidak memiliki akses ke arsip ini.', 'You do not have access to this archive.');
            };
            if (!session?.menus?.some(menu => menu?.route_key === 'executive_briefing')) {
              denied();
            } else {
              const controller = new AbortController();
              archiveVerification.current = controller;
              setCoraWake('verifying');
              void verifyArchiveSpeaker(voiceCommand.audio, csrfCookie(), controller.signal).then(verified => {
                if (controller.signal.aborted) return;
                if (!verified) { denied(); return; }
                queueExecutiveBriefingAutoRun('voice');
                setActiveMenuId('executive_briefing');
                setLobbyPage('app');
                showCoraSuccess();
              }).catch(() => {
                if (!controller.signal.aborted) {
                  setCoraWake('verification-error');
                  coraTimer.current = window.setTimeout(closeCora, 10000);
                }
              }).finally(() => { if (archiveVerification.current === controller) archiveVerification.current = null; });
            }
          }
        }}
      />
    );
  }

  // =======================================================
  // DASHBOARD MANAGER
  // =======================================================

  const archiveVoiceFeedback = <>
    {coraWake === 'denied' && createPortal(<div className="cora-access-forbidden" role="alert"><span>ACCESS FORBIDDEN</span></div>, document.body)}
    {archiveRepeatRequired && (coraWake === 'preparing' || coraWake === 'listening') && createPortal(
      <div role="status" style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 10000, padding: '12px 20px', borderRadius: 12, background: '#132436', color: '#fff', border: '1px solid #4386a6', textAlign: 'center', maxWidth: '90vw', pointerEvents: 'none' }}>
        {coraWake === 'preparing'
          ? (getCoraLanguage() === 'en' ? 'Preparing secure voice verification…' : 'Menyiapkan verifikasi suara…')
          : (getCoraLanguage() === 'en' ? 'Please repeat: Archive 101' : 'Silakan ulangi: Arsip 101')}
      </div>, document.body)}
  </>;

  if (lobbyPage === 'app' && effectiveRoute === 'dashboard_designer' && canAccess('dashboard_designer')) {
    return (
      <VoiceControlContext.Provider value={{ isListening, isEnabled, toggleListening: toggleVoice, status: voiceStatus, coraWake }}>
      {archiveVoiceFeedback}
      <div
        data-active-theme={themeId}
        data-surface-family={getSurfaceFamily(theme)}
        data-performance={theme.performance}
        data-shell-composition={getShellComposition(theme)}
        className="fixed inset-0 z-[999] flex h-screen w-screen flex-col overflow-y-auto p-4 font-mono select-none md:p-6"
        style={{ background: 'var(--core-bg)', color: 'var(--core-text)' }}
      >
        <div
          className="mb-4 flex items-center justify-between rounded-xl border px-4 py-3 backdrop-blur-md"
          style={{
            borderColor: 'var(--core-border)',
            background: 'var(--core-panel)',
          }}
        >
          <button
            onClick={closeDashboardDesigner}
            className="cursor-pointer rounded-lg border border-indigo-400/40 bg-indigo-950/35 px-4 py-2 text-xs font-bold text-indigo-200 shadow-[0_0_14px_rgba(99,102,241,.12)] transition-all hover:bg-indigo-900/45"
          >
            {firstDashboardRoute ? '← Back to Main Dashboard' : '← Back to Lobby'}
          </button>

          <span className="text-xs tracking-widest text-indigo-300 uppercase">
            🛠️ DESIGNER / DASHBOARD MANAGER MODE
          </span>
          <VoiceCommandToggle />
          <button onClick={handleResetToLogin} className="rounded-lg border border-rose-400/30 px-3 py-2 text-xs text-rose-300">Logout</button>
        </div>

        <div className="w-full flex-1">
          <DashboardManager
            dashboardItems={dashboardItems}
            setDashboardItems={setDashboardItems}
            onLaunchPresentation={closeDashboardDesigner}
          />
        </div>
      </div>
      </VoiceControlContext.Provider>
    );
  }

  const ActiveDashboardComponent = canAccess(effectiveRoute) ? DASHBOARD_COMPONENTS[effectiveRoute] : undefined;
  const legacyDashboardView = !isWidgetMode && lobbyPage === 'app' && (effectiveRoute === 'executive_briefing' || authorizedMenus.some(group => group.children?.some(item => item.id === effectiveRoute)));
  const dashboardFocus = !isWidgetMode && (lobbyPage === 'dashboards' || legacyDashboardView);
  const showArchitecture = canArchitecture && (architectureEntering || lobbyPage === 'architecture');
  const showStudio = !isWidgetMode && canAccess('data_studio') && (studioEntering || (lobbyPage === 'app' && effectiveRoute === 'data_studio'));
  const showLobby = !isWidgetMode && (
    lobbyPage === 'home' || Boolean(studioEntering || studioReturning) ||
    (lobbyPage === 'architecture' && (!canArchitecture || architectureEntering || Boolean(architectureReturning)))
  );
  const showWorkspace = showLobby || showArchitecture || showStudio;

  // =======================================================
  // MAIN DASHBOARD
  // =======================================================

  return (
    <CompanySourceContext.Provider value={canAccess('company_performance') ? {
      sites:healthcareList,loading:healthcareLoading,error:healthcareError,refresh:fetchHealthcareMaster,read:readCompanyReport
    } : null}>
    <VoiceControlContext.Provider value={{ isListening, isEnabled, toggleListening: toggleVoice, status: voiceStatus, coraWake }}>
      {archiveVoiceFeedback}
      {showWorkspace && createPortal(
        <UniverseScene>
          {showLobby && <Lobby
            onOrganizationLogin={import.meta.env.VITE_LOCAL_ORGANIZATIONS==='YES_LOCAL_ONLY' ? async ()=>{
              const id = getAppLanguage() === 'id';
              if (!await coreConfirm(id
                ? 'Keluar dari akun ini untuk masuk dengan email organisasi?'
                : 'Sign out of this account to sign in with your organization email?', {
                  icon: 'organization',
                  title: id ? 'Masuk ke organisasi' : 'Organization sign-in',
                  confirmLabel: id ? 'Keluar dan lanjutkan' : 'Sign out and continue',
                })) return;
              if (await handleResetToLogin()) location.replace('/?core_view=login&mode=manual');
            }:undefined}
            architectureEntering={architectureEntering || Boolean(studioEntering)}
            architectureReturning={architectureReturning || studioReturning}
            onArchitecture={canArchitecture ? enterArchitecture : undefined}
            name={authenticatedUser?.display_name || authenticatedUser?.username || 'Anda'}
            canStudio={canAccess('data_studio')}
            onStudio={enterStudio}
            onDashboards={origin => {setDashboardFolderOrigin(origin); setLobbyPage('dashboards');}}
            user={authenticatedUser}
            authorizedRoutes={authorizedRouteList}
            activeRoute={effectiveRoute}
            onPasswordChanged={handleResetToLogin}
            onLogout={handleResetToLogin}
            onUsers={canAccess('user_management') ? openUserManagement : undefined}
            onGroups={canAccess('group_management') ? openGroupManagement : undefined}
            onTour={() => setPostLoginTourReplaySignal(value => value + 1)}
          />}
          {showArchitecture && <div data-core-route={ARCHITECTURE_ROUTE}>
            <EnterpriseArchitecture authorizedRoutes={authorizedRouteList} userId={authenticatedUser?.user_id} userName={authenticatedUser?.display_name || authenticatedUser?.username} preparing={architectureEntering && lobbyPage !== 'architecture'} intro={architectureIntro} returning={architectureReturning} onExit={returnFromArchitecture} />
          </div>}
          {showStudio && <DataStudioWorkspace
            inUniverse
            onManageGroups={canAccess('group_management') ? openGroupManagement : undefined}
            onManageUsers={canAccess('user_management') ? openUserManagement : undefined}
            openDesigner={openStudioDesigner}
            initialAlert={alertTarget}
            initialDashboardId={designerTarget}
            initialDashboardNative={designerTargetNative}
            profile={authenticatedUser ? {
              name:authenticatedUser.display_name || authenticatedUser.username,
              userId:authenticatedUser.user_id, detail:authenticatedUser.username
            } : undefined}
            tourUserId={authenticatedUser?.user_id}
            authorizedRoutes={authorizedRouteList}
            transition={studioReturning || studioEntering}
            onExit={returnFromStudio}
          />}
        </UniverseScene>, document.body
      )}
      {universeWarp && createPortal(<div className="universe-warp" style={lobbyPage === 'architecture' ? { zIndex: 12001 } : undefined} aria-hidden="true"><div className="universe-warp-rays"/><div className="universe-warp-core"/></div>, document.body)}
      <MyAccount
        open={showMyAccount && canAccess('my_account')}
        user={authenticatedUser}
        onClose={() => setShowMyAccount(false)}
        onPasswordChanged={handleResetToLogin}
      />

      <VoiceCommandGuide
        open={showVoiceCommandGuide}
        authorizedRoutes={authorizedRouteList}
        activeRoute={effectiveRoute}
        onClose={() => setShowVoiceCommandGuide(false)}
      />

      <PostLoginSpotlightTour
        enabled={!isWidgetMode && lobbyPage === 'home' && Boolean(authenticatedUser?.user_id)}
        autoStart={lobbyPage === 'home'}
        userId={authenticatedUser?.user_id ?? ''}
        authorizedRoutes={authorizedRouteList}
        canArchitecture={canArchitecture}
        replaySignal={postLoginTourReplaySignal}
        onPrepareStep={preparePostLoginTourStep}
      />

      {!showWorkspace && <div
        data-active-theme={themeId}
        data-surface-family={getSurfaceFamily(theme)}
        data-performance={theme.performance}
        data-shell-composition={getShellComposition(theme)}
        inert={!isWidgetMode && lobbyPage === 'dashboards' || undefined}
        data-theme-appearance={isLight ? 'light' : 'dark'}
        data-rendering-mode={isStaticTheme ? 'static-2.5d' : 'immersive-3d'}
        className="fixed inset-0 z-50 m-0 flex h-screen w-screen flex-col overflow-hidden p-1.5 font-mono select-none md:p-2"
        style={{
          background: 'var(--shell-bg)',
          color: 'var(--core-primary)',
        }}
      >
        <DashboardEnvironment />

        {/* MAIN FRAME */}
        <div
          className="core-dashboard-frame relative z-10 flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden rounded-xl border p-2 backdrop-blur-[3px] md:p-3"
          style={{
            borderColor: 'var(--core-border)',
            background: 'var(--shell-frame-bg)',
            boxShadow: 'var(--shell-frame-shadow)',
          }}
        >
          {/* =================================================
              GLOBAL CORE ANALYTICS HEADER
              Compact branding: no tall empty logo area.
          ================================================= */}
          {!dashboardFocus && <header
            className="core-global-header relative z-[60] mb-2 flex h-[58px] flex-shrink-0 items-center justify-between overflow-visible rounded-lg border px-2.5 backdrop-blur-md sm:h-[62px] sm:px-3 md:h-[66px] md:px-4"
          >
            <div className="flex min-w-0 items-center gap-2 sm:gap-3 md:gap-4">{!isWidgetMode && lobbyPage !== 'home' && <button type="button" className="lobby-home-button" onClick={() => {setLobbyPage('home'); setIsSidebarExpanded(false);}} aria-label="Kembali ke Lobby">← Lobby</button>}
              {/* Global navigation trigger: sits beside the logo and never consumes dashboard width. */}
              {firstAuthorizedRoute && (isWidgetMode || lobbyPage !== 'home') && <button
                type="button"
                data-tour="navigation-trigger"
                onClick={() => {
                  SciFiAudio.playBeep(700, 'sine', 0.05, 0.03);
                  setIsSidebarExpanded((prev) => !prev);
                }}
                title={isSidebarExpanded ? 'Close navigation' : 'Open navigation'}
                aria-label={isSidebarExpanded ? 'Close navigation' : 'Open navigation'}
                className={`core-icon-button core-icon-button--navigation group relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border backdrop-blur-md transition-all sm:h-11 sm:w-11 ${
                  isSidebarExpanded
                    ? 'core-icon-button--active'
                    : ''
                }`}
              >
                <span className="ds-header-icon-frame absolute inset-[4px] rounded-md border" />
                <svg
                  className="relative z-10 h-[21px] w-[21px] sm:h-[23px] sm:w-[23px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <path d="M4 7h16" strokeLinecap="round" />
                  <path d="M4 12h16" strokeLinecap="round" />
                  <path d="M4 17h16" strokeLinecap="round" />
                </svg>
                <span className="ds-navigation-trigger-accent absolute -bottom-px left-1/2 h-px w-5 -translate-x-1/2" />
              </button>}

              <img
                src={dashboardLogo}
                alt="Core Analytics"
                draggable={false}
                className="core-brand-logo relative z-10 h-[42px] w-[175px] max-w-[58vw] object-contain object-left sm:h-[48px] sm:w-[220px] md:h-[54px] md:w-[270px] lg:w-[300px]"
              />
            </div>

            <div ref={settingsMenuRef} className="core-settings-layer relative z-[70] flex items-center gap-2 overflow-visible">
              <div className="hidden items-center gap-2 md:flex">
                <span className="ds-header-online-dot h-1.5 w-1.5 rounded-full" />
                <span className="ds-header-online-label text-[7px] font-bold tracking-[0.20em] uppercase">
                  CORE ONLINE
                </span>
              </div>

              {(isWidgetMode || lobbyPage !== 'home') && <button
                type="button"
                data-tour="settings-button"
                onClick={() => {
                  SciFiAudio.playBeep(720, 'sine', 0.05, 0.025);
                  setShowSettingsMenu((prev) => !prev);
                }}
                title="Management Center"
                aria-label="Open Management Center"
                aria-expanded={showSettingsMenu}
                className={`core-icon-button group relative flex h-10 w-10 items-center justify-center rounded-lg border backdrop-blur-md transition-all sm:h-11 sm:w-11 ${
                  showSettingsMenu || effectiveRoute === 'user_management' || effectiveRoute === 'group_management'
                    ? 'core-icon-button--active'
                    : ''
                }`}
              >
                <span className="ds-header-icon-frame absolute inset-[4px] rounded-md border" />
                <svg
                  className={`relative z-10 h-[20px] w-[20px] transition-transform duration-300 ${
                    showSettingsMenu ? 'rotate-45' : 'group-hover:rotate-12'
                  }`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                >
                  <circle cx="12" cy="12" r="3.1" />
                  <path d="M19.4 15a1.7 1.7 0 00.34 1.87l.06.06-2.12 2.12-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1.03 1.55V20.3h-3v-.1a1.7 1.7 0 00-1.03-1.55 1.7 1.7 0 00-1.87.34l-.06.06-2.12-2.12.06-.06A1.7 1.7 0 007.04 15a1.7 1.7 0 00-1.55-1.03H5.4v-3h.09A1.7 1.7 0 007.04 10a1.7 1.7 0 00-.34-1.87l-.06-.06 2.12-2.12.06.06a1.7 1.7 0 001.87.34A1.7 1.7 0 0011.72 4.8v-.1h3v.1a1.7 1.7 0 001.03 1.55 1.7 1.7 0 001.87-.34l.06-.06 2.12 2.12-.06.06A1.7 1.7 0 0019.4 10a1.7 1.7 0 001.55 1.03h.09v3h-.09A1.7 1.7 0 0019.4 15z" />
                </svg>
              </button>}

              {(isWidgetMode || lobbyPage !== 'home') && showSettingsMenu && (
                <div
                  className="core-settings-popover absolute right-0 top-[calc(100%+10px)] z-[9999] max-h-[calc(100dvh-84px)] w-[330px] max-w-[calc(100vw-20px)] overflow-y-auto overflow-x-hidden rounded-xl border p-2.5"
                  style={{
                    borderColor: 'var(--core-border)',
                    background: 'color-mix(in srgb, var(--core-bg) 96%, var(--core-primary) 4%)',
                    boxShadow: 'var(--settings-shadow)',
                  }}
                >
                  <div className="core-settings-intro mb-2.5 rounded-lg border border-sky-500/20 bg-[#061426]/70 px-3.5 py-3">
                    <div className="text-[11px] font-black tracking-[0.16em] text-cyan-100 uppercase">
                      Management Center
                    </div>
                    <div className="mt-1 text-[8px] tracking-[0.11em] text-slate-400 uppercase">
                      Administration & system tools
                    </div>
                  </div>

                  <div
                    data-tour="theme-switcher"
                    className="mb-2.5 rounded-lg border p-3"
                    style={{
                      borderColor: 'var(--core-border)',
                      background: 'var(--core-panel)',
                    }}
                  >
                    <div
                      className="mb-2.5 text-[9px] font-black uppercase tracking-[0.15em]"
                      style={{ color: 'var(--core-text-secondary)' }}
                    >
                      Appearance
                    </div>
                    <ThemeSwitcher />
                  </div>

                  {canAccess('my_account') && <button
                    type="button"
                    onClick={openMyAccount}
                    data-tour="my-account"
                    className="core-my-account-button group mb-2 flex w-full items-center gap-3 rounded-lg border border-sky-500/15 bg-[#061426]/55 px-3.5 py-3 text-left text-sky-200/85 transition-all hover:border-cyan-300/30 hover:bg-cyan-500/8 hover:text-cyan-50"
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-950/20 text-cyan-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <circle cx="12" cy="8" r="3" />
                        <path d="M5.5 20c.6-4 2.9-6.2 6.5-6.2s5.9 2.2 6.5 6.2" />
                        <path d="M18.5 5.5v4M16.5 7.5h4" opacity=".7" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">My Account</span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">Password & voice identity</span>
                    </span>
                  </button>}

                  <button
                    type="button"
                    onClick={() => {
                      SciFiAudio.playBeep(815, 'triangle', 0.06, 0.032);
                      setLobbyPage('home');
                      setPostLoginTourReplaySignal((value) => value + 1);
                      setShowSettingsMenu(false);
                    }}
                    className="core-guided-tour-button group mb-2 flex w-full items-center gap-3 rounded-lg border border-sky-500/15 bg-[#061426]/55 px-3.5 py-3 text-left text-sky-200/85 transition-all hover:border-cyan-300/30 hover:bg-cyan-500/8 hover:text-cyan-50"
                    title="Replay CoreAnalytics Guided Tour"
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-violet-400/20 bg-violet-950/20 text-violet-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M4 12a8 8 0 1 0 2.35-5.65" />
                        <path d="M4 4v5h5" />
                        <path d="M10 9.5l5 2.5-5 2.5v-5Z" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">Guided Tour</span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">
                        Replay dashboard walkthrough
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    data-tour="voice-command-menu"
                    onClick={openVoiceCommandGuide}
                    className="core-voice-guide-button group mb-2 flex w-full items-center gap-3 rounded-lg border border-sky-500/15 bg-[#061426]/55 px-3.5 py-3 text-left text-sky-200/85 transition-all hover:border-cyan-300/30 hover:bg-cyan-500/8 hover:text-cyan-50"
                    title="Open Voice Command Guide"
                  >
                    <span className="ds-settings-voice-icon flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-950/20">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
                        <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0M12 17v4M8.5 21h7" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">Voice Commands</span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">Command list & examples</span>
                    </span>
                  </button>

                  {canAccess('user_management') && <button
                    type="button"
                    onClick={openUserManagement}
                    className={`group flex w-full items-center gap-3 rounded-lg border px-3.5 py-3 text-left transition-all ${
                      effectiveRoute === 'user_management'
                        ? 'border-cyan-300/35 bg-cyan-500/10 text-cyan-50'
                        : 'border-transparent text-sky-200/80 hover:border-sky-400/20 hover:bg-[#071b31]/70 hover:text-cyan-50'
                    }`}
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-950/25 text-cyan-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <circle cx="10" cy="8" r="3" />
                        <path d="M4 19c.55-3.55 2.6-5.5 6-5.5 2.3 0 4.05.9 5.05 2.6" />
                        <path d="M18 13v6M15 16h6" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">
                        User Management
                      </span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">
                        Account & voice identity enrollment
                      </span>
                    </span>
                  </button>}

                  {canAccess('group_management') && <button
                    type="button"
                    onClick={openGroupManagement}
                    className={`group mt-1 flex w-full items-center gap-3 rounded-lg border px-3.5 py-3 text-left transition-all ${
                      effectiveRoute === 'group_management'
                        ? 'border-cyan-300/35 bg-cyan-500/10 text-cyan-50'
                        : 'border-transparent text-sky-200/80 hover:border-sky-400/20 hover:bg-[#071b31]/70 hover:text-cyan-50'
                    }`}
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-950/25 text-cyan-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <circle cx="8" cy="9" r="2.7" />
                        <circle cx="16.5" cy="10" r="2.3" />
                        <path d="M3 19c.5-3.3 2.3-5 5-5s4.5 1.7 5 5" />
                        <path d="M13.2 15c3.6-.7 6.2 1 6.8 4" opacity=".85" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">
                        Group Management
                      </span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">
                        Access groups & permission foundation
                      </span>
                    </span>
                  </button>}

                  {canAccess('data_studio') && <button
                    type="button"
                    onClick={() => { navigateTo('data_studio'); setShowSettingsMenu(false); if (!isSidebarPinned) setIsSidebarExpanded(false); }}
                    className={`core-data-studio-action group mt-1 flex w-full items-center gap-3 rounded-lg border px-3.5 py-3 text-left transition-all ${effectiveRoute === 'data_studio' ? 'border-cyan-300/35 bg-cyan-500/10 text-cyan-50' : 'border-transparent text-sky-200/80 hover:border-sky-400/20 hover:bg-[#071b31]/70 hover:text-cyan-50'}`}
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-950/25 text-cyan-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>
                    </span>
                    <span className="min-w-0"><span className="core-data-studio-title block text-[12px] font-bold tracking-[0.045em]">Data Studio <span className="core-data-studio-badge">EXPLORE <span aria-hidden="true">↗</span></span></span><span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">Database connections & sources</span></span>
                  </button>}

                  {canAccess('studio_designer') && <button
                    type="button"
                    onClick={openDashboardDesigner}
                    className="group mt-1 flex w-full items-center gap-3 rounded-lg border border-transparent px-3.5 py-3 text-left text-indigo-200/80 transition-all hover:border-indigo-400/20 hover:bg-indigo-950/30 hover:text-indigo-100"
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-indigo-400/20 bg-indigo-950/30 text-indigo-300">
                      <svg className="h-[20px] w-[20px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M14.7 6.3a4 4 0 01-5 5L4 17v3h3l5.7-5.7a4 4 0 005-5l-2.2 2.2-3-3 2.2-2.2z" />
                        <path d="M16 16l4 4" opacity=".7" />
                      </svg>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-bold tracking-[0.045em]">
                        Dashboard Designer
                      </span>
                      <span className="mt-0.5 block text-[9px] leading-relaxed tracking-[0.035em] text-slate-400">
                        Layout & presentation tools
                      </span>
                    </span>
                  </button>}

                  <div className="mt-2 flex items-center justify-between border-t border-sky-500/10 px-2 pt-2">
                    <span className="text-[8px] tracking-[0.12em] text-slate-500 uppercase">
                      CoreAnalytics
                    </span>
                    <span className="flex items-center gap-1.5 text-[7px] font-bold tracking-[0.14em] text-emerald-300/70 uppercase">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_7px_#34d399]" />
                      Online
                    </span>
                  </div>
                </div>
              )}
            </div>
          </header>}

          {/* CONTENT AREA */}
          <div className="core-dashboard-content pointer-events-auto relative z-30 flex min-h-0 min-w-0 w-full flex-1 gap-2.5 overflow-hidden">
            {/* =================================================
                FLOATING / PINNABLE NAVIGATION
                - Unpinned: overlays dashboard; content width never changes.
                - Pinned: participates in the flex layout and can be collapsed.
            ================================================= */}
            {!dashboardFocus && firstAuthorizedRoute && (isWidgetMode || lobbyPage !== 'home') && isSidebarExpanded && !isSidebarPinned && (
              <button
                type="button"
                aria-label="Close navigation overlay"
                onClick={() => setIsSidebarExpanded(false)}
                className="ds-navigation-overlay absolute inset-0 z-30 cursor-default"
              />
            )}

            {!dashboardFocus && firstAuthorizedRoute && (isWidgetMode || lobbyPage !== 'home') && <aside
              data-tour="navigation-sidebar"
              className={`ds-navigation-rail z-40 flex flex-col justify-between overflow-hidden rounded-xl border p-2 backdrop-blur-xl transition-all duration-300 ease-out ${
                isSidebarPinned
                  ? `relative flex-shrink-0 ${isSidebarExpanded ? 'w-56' : 'w-[58px]'}`
                  : `absolute bottom-0 left-0 top-0 w-[min(82vw,280px)] ${
                      isSidebarExpanded
                        ? 'pointer-events-auto translate-x-0 opacity-100'
                        : 'pointer-events-none -translate-x-[calc(100%+14px)] opacity-0'
                    }`
              }`}
            >
              <div className="flex min-h-0 w-full flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto">
                {/* Drawer HUD header */}
                <div className={`core-nav-drawer-header flex items-center rounded-lg border p-1.5 ${
                  isSidebarExpanded ? 'justify-between' : 'justify-center'
                }`}>
                  {isSidebarExpanded && (
                    <div className="min-w-0 pl-1">
                      <div className="text-[10px] font-black tracking-[0.18em] uppercase">
                        Navigation
                      </div>
                      <div className="mt-0.5 text-[8px] tracking-[0.14em] uppercase">
                        Core command rail
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    {/* PIN / UNPIN */}
                    <button
                      type="button"
                      onClick={() => {
                        SciFiAudio.playBeep(760, 'sine', 0.05, 0.03);
                        setIsSidebarPinned((prev) => !prev);
                        setIsSidebarExpanded(true);
                      }}
                      title={isSidebarPinned ? 'Unpin navigation' : 'Pin navigation'}
                      className={`ds-nav-pin flex h-8 w-8 items-center justify-center rounded-md border transition-all ${
                        isSidebarPinned
                          ? 'ds-nav-pin--active'
                          : ''
                      }`}
                    >
                      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                        <path d="M9 3h6l-.8 5 3.3 3.2-1.2 1.2L13 11.2V21l-1 1-1-1v-9.8l-3.3 1.2-1.2-1.2L9.8 8 9 3z" strokeLinejoin="round" />
                      </svg>
                    </button>

                    {isSidebarExpanded && !isSidebarPinned && (
                      <button
                        type="button"
                        onClick={() => setIsSidebarExpanded(false)}
                        title="Close navigation"
                        className="ds-nav-close flex h-8 w-8 items-center justify-center rounded-md border transition-all"
                      >
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>

                {/* MENU LIST */}
                <div className="mt-1 flex w-full flex-col gap-1">
                  {authorizedMenus.map((group) => {
                    const isExpanded = expandedGroups[group.id];

                    return (
                      <div key={group.id} className="flex w-full flex-col">
                        <button
                          onClick={() => toggleGroup(group.id)}
                          title={group.label}
                          className="core-nav-group-button group flex w-full items-center justify-between rounded-lg border p-2 text-xs font-bold transition-all"
                        >
                          <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
                            <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border">
                              <FuturisticMenuIcon type={group.icon} />
                            </span>
                            {isSidebarExpanded && (
                              <span className="truncate tracking-[0.04em]">{group.label}</span>
                            )}
                          </div>

                          {isSidebarExpanded && (
                            <svg
                              className={`ds-nav-group-caret h-3.5 w-3.5 transition-transform ${
                                isExpanded ? 'rotate-90' : ''
                              }`}
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.7"
                            >
                              <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          )}
                        </button>

                        {isExpanded && group.children && (
                          <div className={`mt-1 flex flex-col gap-1 ${isSidebarExpanded ? 'pl-2' : 'pl-0'}`}>
                            {group.children.map((child) => {
                              const isActive = effectiveRoute === child.id;

                              return (
                                <button
                                  key={child.id}
                                  data-tour={`nav-dashboard-${child.id}`}
                                  title={child.label}
                                  onClick={() => {
                                    SciFiAudio.playBeep(800, 'sine', 0.05, 0.03);
                                    navigateTo(child.id);
                                    if (!isSidebarPinned) setIsSidebarExpanded(false);
                                  }}
                                  className={`core-nav-child-button group flex w-full items-center gap-2.5 rounded-lg border p-1.5 text-xs transition-all ${
                                    isActive
                                      ? 'core-nav-child-active font-bold'
                                      : ''
                                  }`}
                                >
                                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border">
                                    <FuturisticMenuIcon type={child.icon} active={isActive} />
                                  </span>
                                  {isSidebarExpanded && <span className="truncate">{child.label}</span>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* SIDEBAR FOOTER */}
              <div className="ds-navigation-footer mt-2 flex w-full flex-col gap-2 border-t pt-2">
                {canAccess('my_account') && <button
                  onClick={openMyAccount}
                  data-tour="my-account-sidebar"
                  title="My Account"
                  className="core-my-account-sidebar flex w-full cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-lg border p-2 text-xs font-bold whitespace-nowrap transition-all"
                >
                  <svg className="h-4 w-4 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <circle cx="12" cy="8" r="3" />
                    <path d="M5.5 20c.6-4 2.9-6.2 6.5-6.2s5.9 2.2 6.5 6.2" />
                  </svg>
                  {isSidebarExpanded && (
                    <span className="text-[11px] tracking-[0.08em] uppercase">MY ACCOUNT</span>
                  )}
                </button>}

                <button
                  onClick={handleResetToLogin}
                  title="Logout"
                  aria-label="Logout"
                  className="ds-nav-logout flex w-full cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-lg border p-2 font-bold whitespace-nowrap transition-all"
                >
                  <svg className="h-4 w-4 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
                  </svg>
                  {isSidebarExpanded && (
                    <span className="text-[11px] tracking-[0.08em] uppercase">LOGOUT</span>
                  )}
                </button>
              </div>
            </aside>}

            {/* DYNAMIC DASHBOARD */}
            <div
              data-core-route={effectiveRoute}
              className={`core-dashboard-route relative z-10 min-h-0 min-w-0 flex-1 overflow-hidden transition-all duration-300${legacyDashboardView ? ' lobby-legacy-view' : ''}`}
            >
              {legacyDashboardView && effectiveRoute !== 'executive_briefing' && <div className="lobby-legacy-toolbar"><button type="button" className="lobby-home-button" onClick={() => {setDashboardFolderOrigin(null); setLobbyPage('dashboards'); setIsSidebarExpanded(false);}}>← Daftar dashboard</button><VoiceCommandToggle /></div>}
              {!isWidgetMode && lobbyPage === 'dashboards' ? <DashboardFolder userId={authenticatedUser?.user_id} origin={dashboardFolderOrigin} onClose={() => {setLobbyPage('home');}} legacy={lobbyDashboards} onOpenLegacy={navigateTo} canStudio={canAccess('dashboards')} onEdit={canAccess('studio_designer') ? (id, native) => {setDesignerTarget(id); setDesignerTargetNative(native === true); transitionUniverse(() => navigateTo('data_studio'));} : undefined}/> : effectiveRoute === 'executive_briefing' && !isWidgetMode && canAccess('executive_briefing') ? createPortal(<div className="ebi5-cinematic-shell" data-active-theme={themeId} data-surface-family={getSurfaceFamily(theme)} data-performance={theme.performance} data-theme-appearance={isLight ? 'light' : 'dark'}><ExecutiveBriefing voice={{ register: setBriefingCommands, isListening, isEnabled, toggleListening, status: voiceStatus }} onExit={() => {setDashboardFolderOrigin(null); setLobbyPage('dashboards'); resumeListening();}} /></div>, document.body) : ActiveDashboardComponent ? (
                <ActiveDashboardComponent
                  selectedHealthcareId={selectedHealthcareId}
                  healthcareList={healthcareList}
                  revenueVoiceRequest={effectiveRoute === 'revenue_composition' ? revenueVoiceRequest : undefined}
                  onHealthcareChange={setSelectedHealthcareId}
                  onHealthcareRefresh={fetchHealthcareMaster}
                  healthcareLoading={healthcareLoading}
                  healthcareError={healthcareError}
                />
              ) : (
                <div
                  className="flex h-full flex-1 items-center justify-center text-sm"
                  style={{ color: 'var(--core-text-secondary)' }}
                >
                  <div className="max-w-md px-5 text-center" role="status" style={{ letterSpacing: 0 }}>
                    <h1 style={{ fontSize: 20, lineHeight: 1.4, fontWeight: 700, margin: 0, letterSpacing: 0, color: 'var(--core-primary)' }}>No Menu Access</h1>
                    <p style={{ marginTop: 12, fontSize: 14, lineHeight: 1.6 }}>Your account is authenticated, but no application access has been assigned.</p>
                    <p style={{ marginTop: 8, fontSize: 14, lineHeight: 1.6 }}>Contact your administrator if access is required.</p>
                    <button onClick={handleResetToLogin} className="mt-5 rounded-lg border border-rose-400/30 bg-rose-950/20 px-4 py-2 text-sm text-rose-200">Logout</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>}
    </VoiceControlContext.Provider>
    </CompanySourceContext.Provider>
  );
}


// =========================================================
// THEME ROOT
// =========================================================

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}
