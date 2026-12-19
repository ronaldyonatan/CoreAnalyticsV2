import { studioRoutes } from '../menuAccess';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import useSpotlightNarration from './useSpotlightNarration';
import useSpotlightLanguage, {
  SPOTLIGHT_LANGUAGE_OPTIONS,
  SPOTLIGHT_UI,
  type SpotlightLanguage,
} from './spotlightLanguage';

export type PostLoginTourStepId =
  | 'welcome' | 'dashboards' | 'studio' | 'architecture' | 'account' | 'users' | 'groups'
  | 'voice-command' | 'theme' | 'guide' | 'studio-connections' | 'studio-datasets'
  | 'studio-pipelines' | 'studio-charts' | 'studio-designer' | 'studio-scheduler' | 'studio-welcome' | 'studio-finish' | 'finish';

interface PostLoginTourStep {
  id: PostLoginTourStepId;
  eyebrow: string;
  title: string;
  description: string;
  target?: string;
  tip?: string;
  routeKey?: string;
}

const POST_COPY: Record<SpotlightLanguage, Record<PostLoginTourStepId, {title:string; description:string; tip?:string}>> = {
  id: {
    welcome: {title:'Selamat datang di Lobby',description:'Lobby adalah titik awal untuk membuka dashboard, mengelola akun, dan mengakses fasilitas yang tersedia untuk Anda.'},
    dashboards: {title:'Dashboards',description:'Buka daftar dashboard aplikasi dan dashboard yang tersedia untuk akun Anda. Pilih dashboard untuk melihatnya.',tip:'Dashboard hasil Designer dapat diedit melalui Data Studio sesuai izin akses Anda.'},
    studio: {title:'Data Studio',description:'Masuk ke Data Studio untuk menghubungkan sumber data, mengolah data, dan membuat visualisasi serta dashboard.'},
    architecture: {title:'Enterprise Architecture',description:'Jelajahi Strategy Atlas, sasaran Renstra, Corporate KPI, Annual RKAT, dan Project Management dalam satu ruang kerja.'},
    account: {title:'Akun Saya',description:'Kelola password dan identitas suara Anda di sini.'},
    users: {title:'Pengguna',description:'Kelola akun pengguna sesuai izin administrasi yang diberikan kepada Anda.'},
    groups: {title:'Grup & akses',description:'Kelola grup dan akses aplikasi sesuai izin administrasi Anda.'},
    'voice-command': {title:'Perintah suara',description:'Lihat daftar perintah suara dan contoh ucapan yang tersedia untuk akun Anda.',tip:'Kata panggil untuk login suara adalah “Hey Cora” atau “Hey Kora”.'},
    theme: {title:'Tampilan',description:'Gunakan menu Tampilan untuk memilih tema. Pilihan ini tidak mengubah data atau hak akses Anda.'},
    guide: {title:'Panduan',description:'Buka panduan Data Universe untuk membaca penjelasan lebih lanjut. Gunakan Tur aplikasi untuk mengulang Spotlight kapan saja.'},
    'studio-welcome': {title:'Selamat datang di Data Studio',description:'Kenali ruang kerja untuk menghubungkan, mengolah, dan memvisualisasikan data Anda.'},
    'studio-connections': {title:'Connections',description:'Daftarkan dan kelola koneksi ke sumber data.'},
    'studio-datasets': {title:'Datasets',description:'Buat dataset dari sumber yang tersedia, lihat data, dan kelola akses sesuai izin Anda.'},
    'studio-pipelines': {title:'ETL & Pipelines',description:'Susun alur pengolahan data dan pantau hasil pipeline.'},
    'studio-charts': {title:'Chart Library',description:'Buat dan kelola chart serta filter yang dapat digunakan pada dashboard.'},
    'studio-designer': {title:'Dashboard Designer',description:'Tata chart, filter, dan konten dalam dashboard, lalu simpan dan kelola aksesnya.'},
    'studio-scheduler': {title:'Scheduler',description:'Kelola jadwal serta pantau riwayat proses dataset dan pipeline.'},
    'studio-finish': {title:'Data Studio siap digunakan',description:'Pilih modul untuk mulai bekerja. Gunakan tombol Tur di Data Studio untuk mengulang panduan ini.'},
    finish: {title:'Siap menjelajah',description:'Anda sudah mengenal ruang utama CoreAnalytics. Gunakan Tur aplikasi di Lobby untuk membuka panduan ini kembali.',tip:'Menu yang ditampilkan mengikuti hak akses akun Anda.'},
  },
  en: {
    welcome: {title:'Welcome to the Lobby',description:'The Lobby is your starting point for dashboards, your account, and the features available to you.'},
    dashboards: {title:'Dashboards',description:'Open the list of application dashboards and dashboards available to your account. Select one to view it.',tip:'Designer dashboards can be edited in Data Studio according to your access.'},
    studio: {title:'Data Studio',description:'Enter Data Studio to connect sources, process data, and create visualizations and dashboards.'},
    architecture: {title:'Enterprise Architecture',description:'Explore Strategy Atlas, strategic plans, Corporate KPIs, Annual RKAT, and Project Management in one workspace.'},
    account: {title:'My Account',description:'Manage your password and voice identity here.'},
    users: {title:'Users',description:'Manage user accounts according to your administrative permissions.'},
    groups: {title:'Groups & access',description:'Manage groups and application access according to your administrative permissions.'},
    'voice-command': {title:'Voice commands',description:'See the voice commands and spoken examples available to your account.',tip:'For voice login, say “Hey Cora” or “Hey Kora”.'},
    theme: {title:'Appearance',description:'Use Appearance to choose a theme. This does not change data or permissions.'},
    guide: {title:'Guide',description:'Open the Data Universe guide to learn more. Use the application tour to replay Spotlight at any time.'},
    'studio-welcome': {title:'Welcome to Data Studio',description:'Explore the workspace for connecting, processing, and visualizing your data.'},
    'studio-connections': {title:'Connections',description:'Register and manage connections to data sources.'},
    'studio-datasets': {title:'Datasets',description:'Create datasets from available sources, view data, and manage access according to your permissions.'},
    'studio-pipelines': {title:'ETL & Pipelines',description:'Build data processing workflows and monitor pipeline outputs.'},
    'studio-charts': {title:'Chart Library',description:'Create and manage charts and filters for dashboards.'},
    'studio-designer': {title:'Dashboard Designer',description:'Arrange charts, filters, and content in a dashboard, then save it and manage its access.'},
    'studio-scheduler': {title:'Scheduler',description:'Manage schedules and review dataset and pipeline run history.'},
    'studio-finish': {title:'Data Studio is ready',description:'Choose a module to get started. Use the Tour button in Data Studio to replay this guide.'},
    finish: {title:'Ready to explore',description:'You have seen the main CoreAnalytics spaces. Use the application tour in the Lobby to replay this guide.',tip:'The menus shown follow your account permissions.'},
  },
};

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface PostLoginSpotlightTourProps {
  enabled?: boolean;
  autoStart?: boolean;
  mode?: 'lobby' | 'studio';
  userId: string;
  authorizedRoutes: string[];
  canArchitecture?: boolean;
  replaySignal?: number;
  onPrepareStep?: (stepId: PostLoginTourStepId, routeKey?: string) => void;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function isVisible(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const style = window.getComputedStyle(element);
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    Number(style.opacity || '1') > 0
  );
}

function firstVisible(selectors: string): HTMLElement | null {
  const elements = Array.from(document.querySelectorAll<HTMLElement>(selectors));
  return elements.find(isVisible) ?? null;
}

function resolveTarget(step: PostLoginTourStep): HTMLElement | null {
  return step.target ? firstVisible(step.target) : null;
}

export default function PostLoginSpotlightTour({
  enabled = true,
  autoStart = true,
  mode = 'lobby',
  userId,
  authorizedRoutes,
  canArchitecture = false,
  replaySignal = 0,
  onPrepareStep,
}: PostLoginSpotlightTourProps) {
  const [active, setActive] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const lastReplaySignalRef = useRef(replaySignal);
  const [cardSize, setCardSize] = useState({ width: 380, height: 270 });
  const { language, setLanguage } = useSpotlightLanguage();
  const ui = SPOTLIGHT_UI[language];

  const routeSet = useMemo(() => new Set(authorizedRoutes), [authorizedRoutes]);

  const steps = useMemo<PostLoginTourStep[]>(() => {
    const copy = POST_COPY[language];
    const make = (id: PostLoginTourStepId, target?: string): PostLoginTourStep => ({
      id, eyebrow: 'COREANALYTICS · SPOTLIGHT', ...copy[id], target,
    });
    if (mode === 'studio') {
      const studioSteps = [make('studio-welcome')];
      for (const id of ['connections','datasets','pipelines','charts','designer','scheduler'] as const) {
        if (routeSet.has(studioRoutes[id])) studioSteps.push(make(`studio-${id}`, `[data-tour="studio-${id}"]`));
      }
      return [...studioSteps, make('studio-finish')];
    }
    const result = [make('welcome')];
    if (routeSet.has('dashboard_folder')) result.push(make('dashboards', '[data-tour="lobby-dashboards"]'));
    if (routeSet.has('data_studio')) result.push(make('studio', '[data-tour="lobby-studio"]'));
    if (canArchitecture) result.push(make('architecture', '[data-tour="lobby-enterprise-architecture"]'));
    if (routeSet.has('my_account')) result.push(make('account', '[data-tour="lobby-account"]'));
    if (routeSet.has('user_management')) result.push(make('users', '[data-tour="lobby-users"]'));
    if (routeSet.has('group_management')) result.push(make('groups', '[data-tour="lobby-groups"]'));
    result.push(make('voice-command', '[data-tour="lobby-voice"]'), make('theme', '[data-tour="lobby-theme"]'), make('guide', '[data-tour="lobby-guide"]'));
    result.push(make('finish'));
    return result;
  }, [language, mode, routeSet, canArchitecture]);

  const safeStepIndex = Math.min(stepIndex, Math.max(steps.length - 1, 0));
  const step = steps[safeStepIndex];

  const {
    audioEnabled,
    audioSupported,
    toggleAudio,
  } = useSpotlightNarration({
    active: Boolean(enabled && active && step),
    stepKey: step?.id || '',
    title: step?.title || '',
    description: step?.description || '',
    tip: step?.tip,
    language,
  });

  const storageKey = useMemo(
    () => `core_${mode === 'studio' ? 'studio' : 'postlogin'}_onboarding_v1_${String(userId || '').trim() || 'anonymous'}`,
    [mode, userId]
  );

  const measureTarget = useCallback(() => {
    if (!active || !step?.target) {
      setTargetRect(null);
      return;
    }

    const target = resolveTarget(step);
    if (!target) {
      setTargetRect(null);
      return;
    }

    const raw = target.getBoundingClientRect();

    if (
      raw.bottom < 0 ||
      raw.top > window.innerHeight ||
      raw.right < 0 ||
      raw.left > window.innerWidth
    ) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }

    const rect = target.getBoundingClientRect();
    const padding = 8;
    const top = Math.max(8, rect.top - padding);
    const left = Math.max(8, rect.left - padding);
    const right = Math.min(window.innerWidth - 8, rect.right + padding);
    const bottom = Math.min(window.innerHeight - 8, rect.bottom + padding);

    setTargetRect({
      top,
      left,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      right,
      bottom,
    });
  }, [active, step?.target]);

  useEffect(() => {
    if (!enabled) {
      setActive(false);
      setStepIndex(0);
      setTargetRect(null);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !autoStart || !userId || steps.length === 0 || active) return;

    let completed = false;
    try {
      completed = localStorage.getItem(storageKey) === 'done';
    } catch {
      completed = false;
    }

    if (completed) return;

    const timer = window.setTimeout(() => {
      setStepIndex(0);
      setActive(true);
    }, 850);

    return () => window.clearTimeout(timer);
  }, [enabled, autoStart, active, steps.length, storageKey, userId]);

  useEffect(() => {
    if (!enabled) return;
    if (lastReplaySignalRef.current === replaySignal) return;

    lastReplaySignalRef.current = replaySignal;
    setStepIndex(0);
    setTargetRect(null);
    setActive(true);
  }, [enabled, replaySignal]);

  useEffect(() => {
    if (!active || !step) return;

    onPrepareStep?.(step.id, step.routeKey);

    const timers = [80, 190, 360, 620].map((delay) =>
      window.setTimeout(measureTarget, delay)
    );
    const trackingTimer = window.setInterval(measureTarget, 420);

    const handleViewport = () => measureTarget();
    window.addEventListener('resize', handleViewport);
    window.addEventListener('scroll', handleViewport, true);

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      window.clearInterval(trackingTimer);
      window.removeEventListener('resize', handleViewport);
      window.removeEventListener('scroll', handleViewport, true);
    };
  }, [active, measureTarget, onPrepareStep, step]);

  useEffect(() => {
    if (!active || !cardRef.current) return;

    const card = cardRef.current;
    const measureCard = () => {
      const rect = card.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCardSize({ width: rect.width, height: rect.height });
      }
    };

    measureCard();
    const observer = new ResizeObserver(measureCard);
    observer.observe(card);
    return () => observer.disconnect();
  }, [active, safeStepIndex]);

  const persistDone = useCallback(() => {
    try {
      localStorage.setItem(storageKey, 'done');
    } catch {
      // Tour still works if browser storage is unavailable.
    }
  }, [storageKey]);

  const closeTour = useCallback(() => {
    persistDone();
    setActive(false);
    setStepIndex(0);
    setTargetRect(null);
    onPrepareStep?.('finish');
  }, [onPrepareStep, persistDone]);

  useEffect(() => {
    if (!active) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeTour();
        return;
      }

      if (event.key === 'ArrowRight' && safeStepIndex < steps.length - 1) {
        event.preventDefault();
        setStepIndex((current) => Math.min(current + 1, steps.length - 1));
      }

      if (event.key === 'ArrowLeft' && safeStepIndex > 0) {
        event.preventDefault();
        setStepIndex((current) => Math.max(current - 1, 0));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active, closeTour, safeStepIndex, steps.length]);

  const tooltipStyle = useMemo<React.CSSProperties>(() => {
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
    const margin = 14;
    const gap = 18;
    const width = Math.min(390, viewportWidth - margin * 2);
    const height = Math.max(230, cardSize.height || 270);

    if (!targetRect) {
      return {
        width,
        left: '50%',
        top: '50%',
        transform: 'translate(-50%, -50%)',
      };
    }

    const centeredTop = clamp(
      targetRect.top + targetRect.height / 2 - height / 2,
      margin,
      Math.max(margin, viewportHeight - height - margin)
    );
    const centeredLeft = clamp(
      targetRect.left + targetRect.width / 2 - width / 2,
      margin,
      Math.max(margin, viewportWidth - width - margin)
    );

    const roomRight = viewportWidth - targetRect.right - margin;
    const roomLeft = targetRect.left - margin;
    const roomBottom = viewportHeight - targetRect.bottom - margin;
    const roomTop = targetRect.top - margin;

    if (roomRight >= width + gap) {
      return { width, left: targetRect.right + gap, top: centeredTop };
    }

    if (roomLeft >= width + gap) {
      return { width, left: targetRect.left - width - gap, top: centeredTop };
    }

    if (roomBottom >= height + gap) {
      return { width, left: centeredLeft, top: targetRect.bottom + gap };
    }

    if (roomTop >= height + gap) {
      return { width, left: centeredLeft, top: targetRect.top - height - gap };
    }

    const targetCenterY = targetRect.top + targetRect.height / 2;
    return {
      width,
      left: centeredLeft,
      top:
        targetCenterY > viewportHeight / 2
          ? margin
          : Math.max(margin, viewportHeight - height - margin),
    };
  }, [cardSize.height, targetRect]);

  if (!enabled || !active || !step) return null;

  return createPortal(
    <div
      className="core-tour-root"
      role="dialog"
      aria-modal="true"
      aria-label="CoreAnalytics Spotlight Tour"
    >
      {targetRect ? (
        <>
          <div className="core-tour-shade" style={{ left: 0, top: 0, right: 0, height: targetRect.top }} />
          <div
            className="core-tour-shade"
            style={{ left: 0, top: targetRect.top, width: targetRect.left, height: targetRect.height }}
          />
          <div
            className="core-tour-shade"
            style={{ left: targetRect.right, right: 0, top: targetRect.top, height: targetRect.height }}
          />
          <div className="core-tour-shade" style={{ left: 0, right: 0, top: targetRect.bottom, bottom: 0 }} />
          <div
            className="core-tour-focus"
            style={{
              left: targetRect.left,
              top: targetRect.top,
              width: targetRect.width,
              height: targetRect.height,
            }}
          >
            <span className="core-tour-focus__scan" />
            <span className="core-tour-corner core-tour-corner--tl" />
            <span className="core-tour-corner core-tour-corner--tr" />
            <span className="core-tour-corner core-tour-corner--bl" />
            <span className="core-tour-corner core-tour-corner--br" />
          </div>
        </>
      ) : (
        <div className="core-tour-shade core-tour-shade--full" />
      )}

      <section ref={cardRef} className="core-tour-card" style={tooltipStyle}>
        <div className="core-tour-card__rail" />

        <div className="core-tour-card__topline">
          <span>{step.eyebrow}</span>
          <div className="core-tour-card__tools">
            <label className="core-tour-language-wrap" title={ui.languageLabel}>
              <span aria-hidden="true">🌐</span>
              <select
                className="core-tour-language"
                value={language}
                onChange={(event) => setLanguage(event.target.value as SpotlightLanguage)}
                aria-label={ui.languageLabel}
              >
                {SPOTLIGHT_LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={`core-tour-audio ${audioEnabled ? 'is-on' : 'is-off'}`}
              onClick={toggleAudio}
              disabled={!audioSupported}
              aria-pressed={audioEnabled}
              title={
                audioSupported
                  ? audioEnabled
                    ? ui.audioOnTitle
                    : ui.audioOffTitle
                  : ui.audioUnavailableTitle
              }
            >
              <span aria-hidden="true">{audioEnabled && audioSupported ? '🔊' : '🔇'}</span>
              <span>{audioSupported ? (audioEnabled ? ui.audioOn : ui.audioOff) : ui.audioUnavailable}</span>
            </button>
            <span>
              {String(safeStepIndex + 1).padStart(2, '0')} / {String(steps.length).padStart(2, '0')}
            </span>
          </div>
        </div>

        <h2>{step.title}</h2>
        <p>{step.description}</p>

        {step.tip && (
          <div className="core-tour-tip">
            <span>◈</span>
            <span>{step.tip}</span>
          </div>
        )}

        <div className="core-tour-progress" aria-hidden="true">
          {steps.map((item, index) => (
            <span
              key={item.id}
              className={
                index === safeStepIndex
                  ? 'is-active'
                  : index < safeStepIndex
                    ? 'is-done'
                    : ''
              }
            />
          ))}
        </div>

        <div className="core-tour-actions">
          <button type="button" className="core-tour-skip" onClick={closeTour}>
            {ui.skip}
          </button>

          <div className="core-tour-nav">
            <button
              type="button"
              className="core-tour-secondary"
              onClick={() => setStepIndex((current) => Math.max(0, current - 1))}
              disabled={safeStepIndex === 0}
            >
              ← {ui.back}
            </button>

            {safeStepIndex < steps.length - 1 ? (
              <button
                type="button"
                className="core-tour-primary"
                onClick={() =>
                  setStepIndex((current) => Math.min(steps.length - 1, current + 1))
                }
              >
                {ui.next} →
              </button>
            ) : (
              <button type="button" className="core-tour-primary" onClick={closeTour}>
                {ui.finish}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>,
    document.body
  );
}
