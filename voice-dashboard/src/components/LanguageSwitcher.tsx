import { useEffect, type ReactNode } from 'react';
import useSpotlightLanguage, { type SpotlightLanguage } from '../onboarding/spotlightLanguage';
import './language-switcher.css';

export default function LanguageSwitcher({icon}: {icon?: ReactNode}) {
  const { language, setLanguage } = useSpotlightLanguage();
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  return <label className="core-language-switcher" title={language === 'id' ? 'Pilih bahasa' : 'Choose language'}>
    {icon ?? <span aria-hidden="true">◎</span>}
    <select value={language} onChange={event => setLanguage(event.target.value as SpotlightLanguage)} aria-label={language === 'id' ? 'Pilih bahasa' : 'Choose language'}>
      <option value="en">English</option><option value="id">Indonesia</option>
    </select>
  </label>;
}
