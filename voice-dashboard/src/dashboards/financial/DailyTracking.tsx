import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import DailyTrackingKpiPreview from './DailyTrackingKpiPreview';
import DailyRevenueChart from '../../components/DailyRevenueChart';
import DemographyChart from '../../components/DemographyChart';
import DailyLowerWidgets from '../../components/DailyLowerWidgets';
import DailyTrackingHeader from './DailyTrackingHeader';
import {
  DAILY_TRACKING_VOICE_COMMANDS,
  containsVoicePhrase,
  normalizeVoiceTranscript,
  resolveVoiceCommand,
} from '../../voiceCommand/voiceCommandRegistry';

// Import komponen individual untuk mode Full Screen
import SurgeryBdChart from '../../components/SurgeryBdChart';
import WeeklyRevenueChart from '../../components/WeeklyRevenueChart';
import MonthlyRevenueChart from '../../components/MonthlyRevenueChart';
import PerChannel3DChart from '../../components/PerChannel3DChart';

interface HealthcareItem {
  healthcareID: string;
  healthcareName: string;
}

function dailyHealthcareAliases(name: string) {
  const normalized = normalizeVoiceTranscript(name.replace(/@/g, ' '));
  const pieces = normalized.split(' ').filter(Boolean);
  const generic = new Set(['rs', 'mata', 'jec', 'eye', 'center', 'rumah', 'sakit']);
  const meaningful = pieces.filter((piece) => !generic.has(piece));

  const aliases = new Set<string>([normalized]);
  if (meaningful.length) aliases.add(meaningful.join(' '));
  if (meaningful.length) aliases.add(meaningful[meaningful.length - 1]);

  return Array.from(aliases).filter((alias) => alias.length >= 3);
}

function findMentionedDailyHealthcare(transcript: string, healthcareList: HealthcareItem[], allowAmbiguous = false) {
  const normalizedTranscript = normalizeVoiceTranscript(transcript);
  const matches: Array<{ id: string; index: number; aliasLength: number }> = [];

  // Short site aliases are accepted only when they are unique in the healthcare master.
  const aliasOwners = new Map<string, Set<string>>();
  healthcareList.forEach((healthcare) => {
    dailyHealthcareAliases(healthcare.healthcareName).forEach((alias) => {
      const owners = aliasOwners.get(alias) ?? new Set<string>();
      owners.add(healthcare.healthcareID);
      aliasOwners.set(alias, owners);
    });
  });

  healthcareList.forEach((healthcare) => {
    let bestIndex = -1;
    let bestLength = -1;

    dailyHealthcareAliases(healthcare.healthcareName).forEach((alias) => {
      if (!allowAmbiguous && (aliasOwners.get(alias)?.size ?? 0) > 1) return;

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
    if (!current || match.aliasLength > current.aliasLength) {
      byId.set(match.id, match);
    }
  });

  return Array.from(byId.values()).sort((a, b) => a.index - b.index);
}

interface DailyTrackingProps {
  selectedHealthcareId?: string;
  healthcareList: HealthcareItem[];
  onHealthcareChange?: (id: string) => void;
}

export default function DailyTracking({
  selectedHealthcareId = '',
  healthcareList = [],
  onHealthcareChange,
}: DailyTrackingProps) {

  const [selectedId, setSelectedId] = useState<string>(selectedHealthcareId);
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [expandedCard, setExpandedCard] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const lastVoiceHandledRef = useRef<{ transcript: string; at: number }>({ transcript: '', at: 0 });
  const currentDailyVoiceViewRef = useRef<{
    expandedCard: string | null;
    demographyDonutMode: 'gender' | 'patient_type';
  }>({
    expandedCard: null,
    demographyDonutMode: 'gender',
  });
  const previousDailyVoiceViewRef = useRef<{
    expandedCard: string | null;
    demographyDonutMode: 'gender' | 'patient_type';
  } | null>(null);

  // Guided Tour: reveal the collapsed mobile filter before Spotlight measures
  // the Healthcare Selector.
  useEffect(() => {
    const handleTourShowHealthcareFilter = () => {
      setShowFilters(true);
    };

    window.addEventListener(
      'core-tour-show-healthcare-filter',
      handleTourShowHealthcareFilter
    );

    return () => {
      window.removeEventListener(
        'core-tour-show-healthcare-filter',
        handleTourShowHealthcareFilter
      );
    };
  }, []);

  const [dailyRevenueData, setDailyRevenueData] = useState<any[]>([]);
  const [monthlyRevenueData, setMonthlyRevenueData] = useState<any[]>([]);
  const [demographicData, setDemographicData] = useState<any[]>([]);
  const [demographyDonutMode, setDemographyDonutMode] = useState<'gender' | 'patient_type'>('gender');
  const [surgeryBdData, setSurgeryBdData] = useState<any[]>([]);
  const [channelVisitsData, setChannelVisitsData] = useState<any[]>([]);
  const [channelSurgeryData, setChannelSurgeryData] = useState<any[]>([]);
  const [channelRevenueData, setChannelRevenueData] = useState<any[]>([]);

  // Fullscreen Daily Revenue period state.
  // Daily Revenue hanya menggunakan pilihan bulan; YTD tidak relevan untuk chart harian.
  const [dailyRevenueSelectedMonth, setDailyRevenueSelectedMonth] = useState<number>(
    Number(selectedDate.split('-')[1]) || 12
  );
  const [dailyRevenueFullscreenData, setDailyRevenueFullscreenData] = useState<any[]>([]);
  const [dailyRevenuePeriodLoading, setDailyRevenuePeriodLoading] = useState(false);
  const dailyRevenueRequestIdRef = useRef(0);

  // Fullscreen Weekly Revenue period state.
  // Weekly menggunakan sumber DailyTrackingRevenue untuk bulan yang dipilih,
  // kemudian komponen Weekly mengagregasi tanggal menjadi W1-W5.
  const [weeklyRevenueSelectedMonth, setWeeklyRevenueSelectedMonth] = useState<number>(
    Number(selectedDate.split('-')[1]) || 12
  );
  const [weeklyRevenueFullscreenData, setWeeklyRevenueFullscreenData] = useState<any[]>([]);
  const [weeklyRevenuePeriodLoading, setWeeklyRevenuePeriodLoading] = useState(false);
  const weeklyRevenueRequestIdRef = useRef(0);

  // Fullscreen Surgery BD period state.
  // Sama seperti Demography: bulan menentukan akhir periode, sedangkan YTD hanya toggle.
  const [surgeryBdSelectedMonth, setSurgeryBdSelectedMonth] = useState<number>(
    Number(selectedDate.split('-')[1]) || 12
  );
  const [surgeryBdYtdActive, setSurgeryBdYtdActive] = useState(false);
  const [surgeryBdFullscreenData, setSurgeryBdFullscreenData] = useState<any[]>([]);
  const [surgeryBdPeriodLoading, setSurgeryBdPeriodLoading] = useState(false);
  const surgeryBdRequestIdRef = useRef(0);

  // Fullscreen Per Channel period state.
  // Sama seperti Surgery BD: bulan menentukan akhir periode, YTD hanya toggle.
  const [perChannelSelectedMonth, setPerChannelSelectedMonth] = useState<number>(
    Number(selectedDate.split('-')[1]) || 12
  );
  const [perChannelYtdActive, setPerChannelYtdActive] = useState(false);
  const [perChannelVisitsFullscreenData, setPerChannelVisitsFullscreenData] = useState<any[]>([]);
  const [perChannelSurgeryFullscreenData, setPerChannelSurgeryFullscreenData] = useState<any[]>([]);
  const [perChannelRevenueFullscreenData, setPerChannelRevenueFullscreenData] = useState<any[]>([]);
  const [perChannelPeriodLoading, setPerChannelPeriodLoading] = useState(false);
  const perChannelRequestIdRef = useRef(0);

  // Fullscreen Demography period state.
  // Bulan dan YTD dipisah: YTD hanya toggle/aktivasi, sedangkan tombol bulan
  // selalu menentukan bulan akhir data yang sedang dipreview.
  const [demographySelectedMonth, setDemographySelectedMonth] = useState<number>(
    Number(selectedDate.split('-')[1]) || 12
  );
  const [demographyYtdActive, setDemographyYtdActive] = useState(false);
  const [demographyFullscreenData, setDemographyFullscreenData] = useState<any[]>([]);
  const [demographyPeriodLoading, setDemographyPeriodLoading] = useState(false);
  const demographyRequestIdRef = useRef(0);

  const selectedYear = selectedDate.split('-')[0] || '2026';

  useEffect(() => {
    currentDailyVoiceViewRef.current = {
      expandedCard,
      demographyDonutMode,
    };
  }, [expandedCard, demographyDonutMode]);

  useEffect(() => {
    if (selectedHealthcareId !== undefined) {
      setSelectedId(selectedHealthcareId);
    }
  }, [selectedHealthcareId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpandedCard(null);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleHealthcareSelect = useCallback((newId: string) => {
    setSelectedId(newId);
    onHealthcareChange?.(newId);
  }, [onHealthcareChange]);


  // Daily Tracking owns its own scoped commands. Because this component is only
  // mounted while Daily Tracking is the active route, these commands cannot
  // trigger Company Performance panels or another dashboard.
  useEffect(() => {
    const switchVoiceView = (
      nextCard: string | null,
      nextMode: 'gender' | 'patient_type' = currentDailyVoiceViewRef.current.demographyDonutMode
    ) => {
      const current = currentDailyVoiceViewRef.current;

      if (
        current.expandedCard !== nextCard ||
        current.demographyDonutMode !== nextMode
      ) {
        previousDailyVoiceViewRef.current = { ...current };
      }

      if (current.demographyDonutMode !== nextMode) {
        setDemographyDonutMode(nextMode);
      }

      setExpandedCard(nextCard);
    };

    const restorePreviousVoiceView = () => {
      const previous = previousDailyVoiceViewRef.current;
      if (!previous) {
        setExpandedCard(null);
        return;
      }

      const current = { ...currentDailyVoiceViewRef.current };
      previousDailyVoiceViewRef.current = current;
      setDemographyDonutMode(previous.demographyDonutMode);
      setExpandedCard(previous.expandedCard);
    };
    const handleVoiceCommand = (event: Event) => {
      const rawTranscript = String((event as CustomEvent<string>).detail ?? '');
      const transcript = normalizeVoiceTranscript(rawTranscript);
      if (!transcript) return;

      const now = Date.now();
      if (
        lastVoiceHandledRef.current.transcript === transcript &&
        now - lastVoiceHandledRef.current.at < 1100
      ) return;
      lastVoiceHandledRef.current = { transcript, at: now };

      const monthMatch = transcript.match(/\b(?:pilih|ganti|ubah|tampilkan|set|select)\s+(?:bulan|month)\s+(januari|january|februari|february|maret|march|april|mei|may|juni|june|juli|july|agustus|august|september|oktober|october|november|desember|december)(?:\s+(20\d{2}))?\b/);
      if (monthMatch) {
        const months: Record<string, number> = { januari: 1, january: 1, februari: 2, february: 2, maret: 3, march: 3, april: 4, mei: 5, may: 5, juni: 6, june: 6, juli: 7, july: 7, agustus: 8, august: 8, september: 9, oktober: 10, october: 10, november: 11, desember: 12, december: 12 };
        setSelectedDate(current => `${monthMatch[2] || current.slice(0, 4)}-${String(months[monthMatch[1]]).padStart(2, '0')}`);
        return;
      }

      // Healthcare selector voice commands use the same state path as the manual selector.
      // Supported selector terms: healthcare, cabang, unit bisnis, business unit, site, node.
      const healthcareContext =
        containsVoicePhrase(transcript, 'healthcare') ||
        containsVoicePhrase(transcript, 'cabang') ||
        containsVoicePhrase(transcript, 'unit bisnis') ||
        containsVoicePhrase(transcript, 'business unit') ||
        containsVoicePhrase(transcript, 'site') ||
        containsVoicePhrase(transcript, 'node');

      const resetHealthcareIntent = [
        'semua healthcare',
        'tampilkan semua healthcare',
        'munculkan semua healthcare',
        'seluruh healthcare',
        'all healthcare',
        'hapus filter healthcare',
        'semua cabang',
        'tampilkan semua cabang',
        'munculkan semua cabang',
        'seluruh cabang',
        'hapus filter cabang',
        'semua unit bisnis',
        'tampilkan semua unit bisnis',
        'munculkan semua unit bisnis',
        'seluruh unit bisnis',
        'hapus filter unit bisnis',
        'semua business unit',
        'tampilkan semua business unit',
        'munculkan semua business unit',
        'semua site',
        'tampilkan semua site',
        'munculkan semua site',
        'seluruh site',
        'hapus filter site',
        'semua node',
        'tampilkan semua node',
        'munculkan semua node',
        'reset healthcare',
        'reset cabang',
        'reset unit bisnis',
        'reset site',
        'reset node',
      ].some((phrase) => containsVoicePhrase(transcript, phrase));

      if (resetHealthcareIntent) {
        handleHealthcareSelect('');
        return;
      }

      const mentionedHealthcare = findMentionedDailyHealthcare(transcript, healthcareList, true);
      const chooseHealthcareIntent = healthcareContext && (
        containsVoicePhrase(transcript, 'pilih') ||
        containsVoicePhrase(transcript, 'tampilkan') ||
        containsVoicePhrase(transcript, 'munculkan') ||
        containsVoicePhrase(transcript, 'buka') ||
        containsVoicePhrase(transcript, 'ganti') ||
        containsVoicePhrase(transcript, 'ubah') ||
        containsVoicePhrase(transcript, 'filter') ||
        containsVoicePhrase(transcript, 'gunakan') ||
        containsVoicePhrase(transcript, 'set')
      );

      if (chooseHealthcareIntent && mentionedHealthcare.length >= 1) {
        // For normal single-site selection, prefer the first site mentioned.
        // This also keeps short commands such as "pilih cabang Kedoya" usable
        // when the healthcare master contains duplicate/alternate records for
        // the same branch alias.
        handleHealthcareSelect(mentionedHealthcare[0].id);
        return;
      }

      const command = resolveVoiceCommand(transcript, DAILY_TRACKING_VOICE_COMMANDS);
      if (!command) return;

      switch (command.id) {
        case 'daily_back_previous':
          restorePreviousVoiceView();
          return;
        case 'daily_restore':
          switchVoiceView(null);
          return;
        case 'daily_revenue':
          switchVoiceView('daily-revenue');
          return;
        case 'daily_demography':
          switchVoiceView('demography');
          return;
        case 'daily_surgery_bd':
          switchVoiceView('surgery-bd');
          return;
        case 'daily_weekly_revenue':
          switchVoiceView('weekly-revenue');
          return;
        case 'daily_monthly_revenue':
          switchVoiceView('monthly-revenue');
          return;
        case 'daily_per_channel':
          switchVoiceView('per-channel');
          return;
        case 'daily_demography_gender':
          switchVoiceView('demography', 'gender');
          return;
        case 'daily_demography_patient_type':
          switchVoiceView('demography', 'patient_type');
          return;
        default:
          return;
      }
    };

    const listener = handleVoiceCommand as EventListener;

    // Capture-phase listener also receives commands dispatched from document-level
    // sources. Document listener is retained as a compatibility fallback.
    window.addEventListener('coa-voice-command', listener, true);
    document.addEventListener('coa-voice-command', listener, true);

    return () => {
      window.removeEventListener('coa-voice-command', listener, true);
      document.removeEventListener('coa-voice-command', listener, true);
    };
  }, [healthcareList, handleHealthcareSelect]);

  useEffect(() => {
    if (!expandedCard) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [expandedCard]);



  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });

    return () => {
      window.cancelAnimationFrame(frame);
      window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    };
  }, [expandedCard]);

  const headers = {
    'x-connection': 'domo',
    'x-token': 'e2e6457d15727d578130f0fc7db54708',
    'Cache-Control': 'no-cache',
    'Content-Type': 'application/json',
  };

  const fetchData = useCallback(async (healthcareIdFilter: string, dateFilter: string) => {
    if (!healthcareIdFilter) {
      setDailyRevenueData([]);
      setMonthlyRevenueData([]);
      setDemographicData([]);
      setSurgeryBdData([]);
      setChannelVisitsData([]);
      setChannelSurgeryData([]);
      setChannelRevenueData([]);
      return;
    }

    const payloadDaily = { Mode: 'DailyTrackingRevenue', HealthcareID: healthcareIdFilter, Periode: dateFilter };
    const payloadMonthly = { Mode: 'MonthlyTrackingRevenue', HealthcareID: healthcareIdFilter, Periode: '2026-10' };
    const payloadDemographic = { Mode: 'demographic', HealthcareID: healthcareIdFilter, Periode: dateFilter };
    const payloadSurgeryBd = { Mode: 'revenueSentra', HealthcareID: healthcareIdFilter, Periode: dateFilter };
    const payloadVisits = { Mode: 'PerChannelVisits', HealthcareID: healthcareIdFilter, Periode: dateFilter };
    const payloadChannelSurgery = { Mode: 'PerChannelSurgery', HealthcareID: healthcareIdFilter, Periode: dateFilter };
    const payloadChannelRevenue = { Mode: 'PerChannelRevenue', HealthcareID: healthcareIdFilter, Periode: dateFilter };

    try {
      const [resDaily, resMonthly, resDemo, resSurgeryBd, resVisits, resCSurgery, resCRevenue] = await Promise.all([
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadDaily) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadMonthly) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadDemographic) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadSurgeryBd) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadVisits) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadChannelSurgery) }),
        fetch('https://beam.jec.co.id/v1/alb/Dashboard', { method: 'POST', headers, body: JSON.stringify(payloadChannelRevenue) }),
      ]);

      if (resDaily.ok) setDailyRevenueData((await resDaily.json()).data || []);
      if (resMonthly.ok) setMonthlyRevenueData((await resMonthly.json()).data || []);
      if (resDemo.ok) setDemographicData((await resDemo.json()).data || []);
      if (resSurgeryBd.ok) setSurgeryBdData((await resSurgeryBd.json()).data || []);
      if (resVisits.ok) setChannelVisitsData((await resVisits.json()).data || []);
      if (resCSurgery.ok) setChannelSurgeryData((await resCSurgery.json()).data || []);
      if (resCRevenue.ok) setChannelRevenueData((await resCRevenue.json()).data || []);
    } catch (error) {
      console.error('Gagal mengambil data dari endpoint:', error);
    }
  }, []);

  useEffect(() => {
    fetchData(selectedId, selectedDate);
  }, [selectedId, selectedDate, fetchData]);

  // Saat fullscreen Daily Revenue dibuka, mulai dari bulan filter utama.
  useEffect(() => {
    if (expandedCard === 'daily-revenue') {
      setDailyRevenueSelectedMonth(Number(selectedDate.split('-')[1]) || 12);
    }
  }, [expandedCard, selectedDate]);

  // Ambil Daily Revenue khusus fullscreen berdasarkan bulan yang dipilih.
  // Request-id mencegah response bulan lama menimpa bulan terbaru saat user klik cepat.
  const fetchDailyRevenueFullscreen = useCallback(async (
    healthcareIdFilter: string,
    year: string,
    selectedMonth: number
  ) => {
    const requestId = ++dailyRevenueRequestIdRef.current;

    if (!healthcareIdFilter) {
      setDailyRevenueFullscreenData([]);
      setDailyRevenuePeriodLoading(false);
      return;
    }

    setDailyRevenuePeriodLoading(true);

    try {
      const safeMonth = Math.min(12, Math.max(1, selectedMonth));
      const period = `${year}-${String(safeMonth).padStart(2, '0')}`;

      const response = await fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          Mode: 'DailyTrackingRevenue',
          HealthcareID: healthcareIdFilter,
          Periode: period,
        }),
      });

      if (!response.ok) {
        throw new Error(`Daily Revenue request failed: ${response.status}`);
      }

      const json = await response.json();
      if (requestId !== dailyRevenueRequestIdRef.current) return;
      setDailyRevenueFullscreenData(json.data || []);
    } catch (error) {
      if (requestId !== dailyRevenueRequestIdRef.current) return;
      console.error('Gagal mengambil fullscreen Daily Revenue period:', error);
      setDailyRevenueFullscreenData([]);
    } finally {
      if (requestId === dailyRevenueRequestIdRef.current) {
        setDailyRevenuePeriodLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (expandedCard !== 'daily-revenue') return;

    fetchDailyRevenueFullscreen(
      selectedId,
      selectedYear,
      dailyRevenueSelectedMonth
    );
  }, [
    expandedCard,
    selectedId,
    selectedYear,
    dailyRevenueSelectedMonth,
    fetchDailyRevenueFullscreen,
  ]);

  // Saat fullscreen Weekly Revenue dibuka, mulai dari bulan filter utama.
  useEffect(() => {
    if (expandedCard === 'weekly-revenue') {
      setWeeklyRevenueSelectedMonth(Number(selectedDate.split('-')[1]) || 12);
    }
  }, [expandedCard, selectedDate]);

  const fetchWeeklyRevenueFullscreen = useCallback(async (
    healthcareIdFilter: string,
    year: string,
    selectedMonth: number
  ) => {
    const requestId = ++weeklyRevenueRequestIdRef.current;

    if (!healthcareIdFilter) {
      setWeeklyRevenueFullscreenData([]);
      setWeeklyRevenuePeriodLoading(false);
      return;
    }

    setWeeklyRevenuePeriodLoading(true);

    try {
      const safeMonth = Math.min(12, Math.max(1, selectedMonth));
      const period = `${year}-${String(safeMonth).padStart(2, '0')}`;

      const response = await fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          Mode: 'DailyTrackingRevenue',
          HealthcareID: healthcareIdFilter,
          Periode: period,
        }),
      });

      if (!response.ok) {
        throw new Error(`Weekly Revenue request failed: ${response.status}`);
      }

      const json = await response.json();
      if (requestId !== weeklyRevenueRequestIdRef.current) return;
      setWeeklyRevenueFullscreenData(json.data || []);
    } catch (error) {
      if (requestId !== weeklyRevenueRequestIdRef.current) return;
      console.error('Gagal mengambil fullscreen Weekly Revenue period:', error);
      setWeeklyRevenueFullscreenData([]);
    } finally {
      if (requestId === weeklyRevenueRequestIdRef.current) {
        setWeeklyRevenuePeriodLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (expandedCard !== 'weekly-revenue') return;

    fetchWeeklyRevenueFullscreen(
      selectedId,
      selectedYear,
      weeklyRevenueSelectedMonth
    );
  }, [
    expandedCard,
    selectedId,
    selectedYear,
    weeklyRevenueSelectedMonth,
    fetchWeeklyRevenueFullscreen,
  ]);

  // Saat fullscreen Surgery BD dibuka, mulai dari bulan filter utama.
  useEffect(() => {
    if (expandedCard === 'surgery-bd') {
      setSurgeryBdSelectedMonth(Number(selectedDate.split('-')[1]) || 12);
      setSurgeryBdYtdActive(false);
    }
  }, [expandedCard, selectedDate]);

  // Fetch Surgery BD fullscreen:
  // - YTD OFF => hanya bulan terpilih
  // - YTD ON  => Januari s/d bulan terpilih
  // Backend tetap menerima Periode YYYY-MM; data YTD digabung di frontend.
  const fetchSurgeryBdFullscreen = useCallback(async (
    healthcareIdFilter: string,
    year: string,
    selectedMonth: number,
    ytdActive: boolean
  ) => {
    const requestId = ++surgeryBdRequestIdRef.current;

    if (!healthcareIdFilter) {
      setSurgeryBdFullscreenData([]);
      setSurgeryBdPeriodLoading(false);
      return;
    }

    setSurgeryBdPeriodLoading(true);

    try {
      const safeMonth = Math.min(12, Math.max(1, selectedMonth));

      if (!ytdActive) {
        const period = `${year}-${String(safeMonth).padStart(2, '0')}`;
        const response = await fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            Mode: 'revenueSentra',
            HealthcareID: healthcareIdFilter,
            Periode: period,
          }),
        });

        if (!response.ok) {
          throw new Error(`Surgery BD request failed: ${response.status}`);
        }

        const json = await response.json();
        if (requestId !== surgeryBdRequestIdRef.current) return;
        setSurgeryBdFullscreenData(json.data || []);
        return;
      }

      const monthPeriods = Array.from(
        { length: safeMonth },
        (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`
      );

      const responses = await Promise.all(
        monthPeriods.map((period) =>
          fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              Mode: 'revenueSentra',
              HealthcareID: healthcareIdFilter,
              Periode: period,
            }),
          })
        )
      );

      const monthlyJson = await Promise.all(
        responses.map(async (response) => {
          if (!response.ok) return { data: [] };
          return response.json();
        })
      );

      if (requestId !== surgeryBdRequestIdRef.current) return;

      // SurgeryBdChart akan mengelompokkan ulang Sentra dan menjumlahkan Amount,
      // sehingga cukup menggabungkan semua row Januari s/d bulan terpilih.
      const merged = monthlyJson.flatMap((item: any) => item?.data || []);
      setSurgeryBdFullscreenData(merged);
    } catch (error) {
      if (requestId !== surgeryBdRequestIdRef.current) return;
      console.error('Gagal mengambil fullscreen Surgery BD period:', error);
      setSurgeryBdFullscreenData([]);
    } finally {
      if (requestId === surgeryBdRequestIdRef.current) {
        setSurgeryBdPeriodLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (expandedCard !== 'surgery-bd') return;

    fetchSurgeryBdFullscreen(
      selectedId,
      selectedYear,
      surgeryBdSelectedMonth,
      surgeryBdYtdActive
    );
  }, [
    expandedCard,
    selectedId,
    selectedYear,
    surgeryBdSelectedMonth,
    surgeryBdYtdActive,
    fetchSurgeryBdFullscreen,
  ]);

  // Saat fullscreen Per Channel dibuka, mulai dari bulan filter utama.
  useEffect(() => {
    if (expandedCard === 'per-channel') {
      setPerChannelSelectedMonth(Number(selectedDate.split('-')[1]) || 12);
      setPerChannelYtdActive(false);
    }
  }, [expandedCard, selectedDate]);

  // Fetch Per Channel fullscreen:
  // - YTD OFF => hanya bulan terpilih
  // - YTD ON  => Januari s/d bulan terpilih
  // Ketiga mode channel tetap dipanggil terpisah, lalu row masing-masing metric digabung.
  const fetchPerChannelFullscreen = useCallback(async (
    healthcareIdFilter: string,
    year: string,
    selectedMonth: number,
    ytdActive: boolean
  ) => {
    const requestId = ++perChannelRequestIdRef.current;

    if (!healthcareIdFilter) {
      setPerChannelVisitsFullscreenData([]);
      setPerChannelSurgeryFullscreenData([]);
      setPerChannelRevenueFullscreenData([]);
      setPerChannelPeriodLoading(false);
      return;
    }

    setPerChannelPeriodLoading(true);

    const fetchMetric = async (mode: string, period: string) => {
      const response = await fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          Mode: mode,
          HealthcareID: healthcareIdFilter,
          Periode: period,
        }),
      });

      if (!response.ok) return [];
      const json = await response.json();
      return json?.data || [];
    };

    try {
      const safeMonth = Math.min(12, Math.max(1, selectedMonth));
      const periods = ytdActive
        ? Array.from(
            { length: safeMonth },
            (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`
          )
        : [`${year}-${String(safeMonth).padStart(2, '0')}`];

      const [visitsMonthly, surgeryMonthly, revenueMonthly] = await Promise.all([
        Promise.all(periods.map((period) => fetchMetric('PerChannelVisits', period))),
        Promise.all(periods.map((period) => fetchMetric('PerChannelSurgery', period))),
        Promise.all(periods.map((period) => fetchMetric('PerChannelRevenue', period))),
      ]);

      if (requestId !== perChannelRequestIdRef.current) return;

      setPerChannelVisitsFullscreenData(visitsMonthly.flat());
      setPerChannelSurgeryFullscreenData(surgeryMonthly.flat());
      setPerChannelRevenueFullscreenData(revenueMonthly.flat());
    } catch (error) {
      if (requestId !== perChannelRequestIdRef.current) return;
      console.error('Gagal mengambil fullscreen Per Channel period:', error);
      setPerChannelVisitsFullscreenData([]);
      setPerChannelSurgeryFullscreenData([]);
      setPerChannelRevenueFullscreenData([]);
    } finally {
      if (requestId === perChannelRequestIdRef.current) {
        setPerChannelPeriodLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (expandedCard !== 'per-channel') return;

    fetchPerChannelFullscreen(
      selectedId,
      selectedYear,
      perChannelSelectedMonth,
      perChannelYtdActive
    );
  }, [
    expandedCard,
    selectedId,
    selectedYear,
    perChannelSelectedMonth,
    perChannelYtdActive,
    fetchPerChannelFullscreen,
  ]);

  // Saat fullscreen Demography dibuka, mulai dari bulan yang sedang dipilih
  // pada filter utama. YTD default OFF sehingga awalnya hanya bulan tersebut.
  useEffect(() => {
    if (expandedCard === 'demography') {
      setDemographySelectedMonth(Number(selectedDate.split('-')[1]) || 12);
      setDemographyYtdActive(false);
    }
  }, [expandedCard, selectedDate]);

  // Fetch Demography fullscreen:
  // - YTD OFF => hanya bulan terpilih
  // - YTD ON  => Januari s/d bulan terpilih
  // Backend tetap menerima Periode YYYY-MM; tidak mengasumsikan ada parameter YTD khusus.
  const fetchDemographyFullscreen = useCallback(async (
    healthcareIdFilter: string,
    year: string,
    selectedMonth: number,
    ytdActive: boolean
  ) => {
    const requestId = ++demographyRequestIdRef.current;

    if (!healthcareIdFilter) {
      setDemographyFullscreenData([]);
      setDemographyPeriodLoading(false);
      return;
    }

    setDemographyPeriodLoading(true);

    try {
      const safeMonth = Math.min(12, Math.max(1, selectedMonth));

      if (!ytdActive) {
        const period = `${year}-${String(safeMonth).padStart(2, '0')}`;
        const response = await fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            Mode: 'demographic',
            HealthcareID: healthcareIdFilter,
            Periode: period,
          }),
        });

        if (!response.ok) {
          throw new Error(`Demography request failed: ${response.status}`);
        }

        const json = await response.json();

        // Abaikan response lama jika user menekan bulan lain dengan cepat.
        if (requestId !== demographyRequestIdRef.current) return;
        setDemographyFullscreenData(json.data || []);
        return;
      }

      const monthPeriods = Array.from(
        { length: safeMonth },
        (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`
      );

      const responses = await Promise.all(
        monthPeriods.map((period) =>
          fetch('https://beam.jec.co.id/v1/alb/Dashboard', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              Mode: 'demographic',
              HealthcareID: healthcareIdFilter,
              Periode: period,
            }),
          })
        )
      );

      const monthlyJson = await Promise.all(
        responses.map(async (response) => {
          if (!response.ok) return { data: [] };
          return response.json();
        })
      );

      if (requestId !== demographyRequestIdRef.current) return;

      const merged = monthlyJson.flatMap((item: any) => item?.data || []);
      setDemographyFullscreenData(merged);
    } catch (error) {
      if (requestId !== demographyRequestIdRef.current) return;
      console.error('Gagal mengambil fullscreen demography period:', error);
      setDemographyFullscreenData([]);
    } finally {
      if (requestId === demographyRequestIdRef.current) {
        setDemographyPeriodLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (expandedCard !== 'demography') return;

    fetchDemographyFullscreen(
      selectedId,
      selectedYear,
      demographySelectedMonth,
      demographyYtdActive
    );
  }, [
    expandedCard,
    selectedId,
    selectedYear,
    demographySelectedMonth,
    demographyYtdActive,
    fetchDemographyFullscreen,
  ]);

  const isLoaded = Boolean(selectedId);

  // Daily fullscreen locks document scrolling and renders through a portal.
  // This avoids transformed/overflow ancestors making `position: fixed` behave like an in-panel overlay.
  useEffect(() => {
    if (!expandedCard || typeof document === 'undefined') return;

    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, [expandedCard]);

  const renderExpandedContent = () => {
    switch (expandedCard) {
      case 'daily-revenue':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <DailyRevenueChart
              isLoaded={isLoaded}
              dailyData={dailyRevenueFullscreenData}
              onExpand={() => setExpandedCard(null)}
              isFullscreen
              selectedMonth={dailyRevenueSelectedMonth}
              selectedYear={selectedYear}
              isPeriodLoading={dailyRevenuePeriodLoading}
              onMonthChange={setDailyRevenueSelectedMonth}
            />
          </div>
        );

      case 'demography':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <DemographyChart
              isLoaded={isLoaded}
              demographicData={demographyFullscreenData}
              onExpand={() => setExpandedCard(null)}
              isFullscreen
              selectedMonth={demographySelectedMonth}
              ytdActive={demographyYtdActive}
              selectedYear={selectedYear}
              isPeriodLoading={demographyPeriodLoading}
              onMonthChange={setDemographySelectedMonth}
              onYtdToggle={() => setDemographyYtdActive((prev) => !prev)}
              donutMode={demographyDonutMode}
              onDonutModeChange={setDemographyDonutMode}
            />
          </div>
        );

      case 'surgery-bd':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <SurgeryBdChart
              isLoaded={isLoaded}
              surgeryBdData={surgeryBdFullscreenData}
              onExpand={() => setExpandedCard(null)}
              isFullscreen
              selectedMonth={surgeryBdSelectedMonth}
              ytdActive={surgeryBdYtdActive}
              selectedYear={selectedYear}
              isPeriodLoading={surgeryBdPeriodLoading}
              onMonthChange={setSurgeryBdSelectedMonth}
              onYtdToggle={() => setSurgeryBdYtdActive((prev) => !prev)}
            />
          </div>
        );

      case 'weekly-revenue':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <WeeklyRevenueChart
              isLoaded={isLoaded}
              dailyData={weeklyRevenueFullscreenData}
              onExpand={() => setExpandedCard(null)}
              isFullscreen
              selectedMonth={weeklyRevenueSelectedMonth}
              selectedYear={selectedYear}
              isPeriodLoading={weeklyRevenuePeriodLoading}
              onMonthChange={setWeeklyRevenueSelectedMonth}
            />
          </div>
        );

      case 'monthly-revenue':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <MonthlyRevenueChart
              isLoaded={isLoaded}
              monthlyData={monthlyRevenueData}
              onExpand={() => setExpandedCard(null)}
              isFullscreen
            />
          </div>
        );

      case 'per-channel':
        return (
          <div className="daily-tracking-expanded-chart flex h-full min-h-0 w-full min-w-0 flex-1 flex-col p-2">
            <PerChannel3DChart
              isLoaded={isLoaded}
              visitsData={perChannelVisitsFullscreenData}
              surgeryData={perChannelSurgeryFullscreenData}
              revenueData={perChannelRevenueFullscreenData}
              periodLabel={`${selectedYear}-${String(perChannelSelectedMonth).padStart(2, '0')}`}
              selectedMonth={perChannelSelectedMonth}
              ytdActive={perChannelYtdActive}
              selectedYear={selectedYear}
              isPeriodLoading={perChannelPeriodLoading}
              onMonthChange={setPerChannelSelectedMonth}
              onYtdToggle={() => setPerChannelYtdActive((prev) => !prev)}
              onClose={() => setExpandedCard(null)}
            />
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div
      className="daily-tracking-root custom-scrollbar relative flex h-full w-full flex-1 flex-col gap-3 overflow-y-auto p-3 font-mono text-xs"
      style={{
        color: 'var(--core-primary)',
        background: 'transparent',
      }}
    >
      <DailyTrackingHeader
        healthcareList={healthcareList}
        selectedId={selectedId}
        selectedDate={selectedDate}
        showFilters={showFilters}
        onToggleFilters={() => setShowFilters(prev => !prev)}
        onMonthChange={setSelectedDate}
        onHealthcareChange={handleHealthcareSelect}
      />

      <DailyTrackingKpiPreview isLoaded={isLoaded} onExpand={setExpandedCard} />

      <div className="grid flex-shrink-0 grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <DailyRevenueChart isLoaded={isLoaded} dailyData={dailyRevenueData} onExpand={setExpandedCard} />
        </div>

        <div className="lg:col-span-1">
          <DemographyChart
            isLoaded={isLoaded}
            demographicData={demographicData}
            onExpand={setExpandedCard}
            donutMode={demographyDonutMode}
            onDonutModeChange={setDemographyDonutMode}
          />
        </div>
      </div>

      <DailyLowerWidgets
        isLoaded={isLoaded}
        dailyData={dailyRevenueData}
        monthlyData={monthlyRevenueData}
        surgeryBdData={surgeryBdData}
        channelVisitsData={channelVisitsData}
        channelSurgeryData={channelSurgeryData}
        channelRevenueData={channelRevenueData}
        onExpand={setExpandedCard}
      />

      {expandedCard && typeof document !== 'undefined' && createPortal(
        (
        <div
          className="daily-tracking-fullscreen fixed inset-0 z-[9999] isolate flex flex-col overflow-hidden p-2 animate-fadeIn md:p-3"
          style={{
            background: 'var(--daily-fullscreen-bg)',
            color: 'var(--daily-fullscreen-text)',
          }}
        >
          {expandedCard !== 'daily-revenue' &&
            expandedCard !== 'weekly-revenue' &&
            expandedCard !== 'monthly-revenue' &&
            expandedCard !== 'demography' &&
            expandedCard !== 'per-channel' && (
              <div className="daily-tracking-fullscreen-header mb-2 flex flex-shrink-0 items-center justify-between border-b pb-2">
                <div className="flex items-center gap-3">
                  <span className="h-3 w-3 animate-ping rounded-full bg-[#00f2fe]" />
                  <h3
                    className="text-base font-extrabold uppercase tracking-wider"
                    style={{
                      color: 'var(--core-primary)',
                      filter: 'var(--daily-fullscreen-title-filter)',
                    }}
                  >
                    FULL-SCREEN VIEW:{' '}
                    <span style={{ color: 'var(--core-text)' }}>
                      {expandedCard.replace('-', ' ').toUpperCase()}
                    </span>
                  </h3>
                </div>
              </div>
            )}

          <div
            className="daily-tracking-fullscreen-body relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border"
            style={{
              borderColor: 'var(--daily-fullscreen-body-border)',
              background: 'var(--daily-fullscreen-body-bg)',
              boxShadow: 'var(--daily-fullscreen-body-shadow)',
            }}
          >
            {renderExpandedContent()}
          </div>
        </div>
        ),
        document.body,
      )}


    </div>
  );
}
