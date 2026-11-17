import { useCallback, useSyncExternalStore } from 'react';

export type SpotlightLanguage = 'id' | 'en';

const LANGUAGE_STORAGE_KEY = 'core_spotlight_language_v2';
const LANGUAGE_EVENT = 'coreanalytics:language-changed';
let sessionLanguage: SpotlightLanguage | null = null;

export const SPOTLIGHT_LANGUAGE_OPTIONS: Array<{
  value: SpotlightLanguage;
  label: string;
  shortLabel: string;
}> = [
  { value: 'en', label: 'English', shortLabel: 'EN' },
  { value: 'id', label: 'Indonesia', shortLabel: 'ID' },
];

export const SPOTLIGHT_LOCALES: Record<SpotlightLanguage, string> = {
  en: 'en-US',
  id: 'id-ID',
};

export const SPOTLIGHT_UI: Record<
  SpotlightLanguage,
  {
    languageLabel: string;
    audioOn: string;
    audioOff: string;
    audioUnavailable: string;
    audioOnTitle: string;
    audioOffTitle: string;
    audioUnavailableTitle: string;
    skip: string;
    back: string;
    next: string;
    finish: string;
  }
> = {
  id: {
    languageLabel: 'Bahasa spotlight',
    audioOn: 'AUDIO AKTIF',
    audioOff: 'AUDIO MATI',
    audioUnavailable: 'AUDIO N/A',
    audioOnTitle: 'Matikan narasi spotlight',
    audioOffTitle: 'Nyalakan narasi spotlight',
    audioUnavailableTitle: 'Text-to-speech tidak didukung oleh browser ini',
    skip: 'LEWATI PANDUAN',
    back: 'KEMBALI',
    next: 'LANJUT',
    finish: 'SELESAI ✓',
  },
  en: {
    languageLabel: 'Spotlight language',
    audioOn: 'AUDIO ON',
    audioOff: 'AUDIO OFF',
    audioUnavailable: 'AUDIO N/A',
    audioOnTitle: 'Turn spotlight narration off',
    audioOffTitle: 'Turn spotlight narration on',
    audioUnavailableTitle: 'Text-to-speech is not supported by this browser',
    skip: 'SKIP GUIDE',
    back: 'BACK',
    next: 'NEXT',
    finish: 'FINISH TOUR ✓',
  },
};

function readInitialLanguage(): SpotlightLanguage {
  if (typeof window === 'undefined') return 'en';
  if (sessionLanguage) return sessionLanguage;

  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);

    if (stored === 'en' || stored === 'id') {
      return stored;
    }

    // Migrate the removed Korean option (or any unknown legacy value)
    // to the new English default.
    if (stored) {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    }
  } catch {
    // Fall through to the default.
  }

  return 'en';
}

export function setAppLanguage(language: SpotlightLanguage) {
  sessionLanguage = language;
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Language switching still works for the current session.
  }
  document.documentElement.lang = language;
  window.dispatchEvent(new Event(LANGUAGE_EVENT));
}

export function getAppLanguage(): SpotlightLanguage { return readInitialLanguage(); }

function subscribeLanguage(callback: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === LANGUAGE_STORAGE_KEY) { sessionLanguage = null; callback(); }
  };
  window.addEventListener(LANGUAGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(LANGUAGE_EVENT, callback); window.removeEventListener('storage', onStorage); };
}

export default function useSpotlightLanguage() {
  const language = useSyncExternalStore(subscribeLanguage, readInitialLanguage, () => 'en' as SpotlightLanguage);

  const setLanguage = useCallback((next: SpotlightLanguage) => {
    setAppLanguage(next);
  }, []);

  return {
    language,
    setLanguage,
  };
}
