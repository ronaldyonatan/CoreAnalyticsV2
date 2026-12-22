import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useTheme} from './theme/ThemeContext';
import { LoginAtmosphere } from './LoginPortal';
import VenusAtmosphere from './theme/VenusAtmosphere';
import SolarEmberAtmosphere from './theme/SolarEmberAtmosphere';
import SupernovaAtmosphere from './theme/SupernovaAtmosphere';
import SaturnAtmosphere from './theme/SaturnAtmosphere';
import WorkspaceStarField from './theme/WorkspaceStarField';
import './theme/shared-universe-atmosphere.css';
import { ComponentStyles } from './design-system/ComponentStyles';
import AppReleaseNotes from './components/AppReleaseNotes';

function SharedThemeSky({ themeId }: { themeId: string }) {
  const sky = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const scene = sky.current?.parentElement;
    if (!scene) return;
    const sync = () => setPaused(Boolean(scene.querySelector(
      '.ea-rkat-dialog[open], .ea-qa-dialog[open], .ea-shell:not([data-preparing])[data-motion="off"], .studio-content[data-paused], .lobby-command-content[data-lobby-folder-open]',
    )));
    const observer = new MutationObserver(sync);
    observer.observe(scene, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-motion', 'data-paused', 'data-lobby-folder-open', 'data-preparing'] });
    sync();
    return () => observer.disconnect();
  }, []);
  return <div ref={sky} className="core-shared-universe-atmosphere" data-paused={paused || undefined} aria-hidden="true">
    <div className="core-shared-sky-layer">
      {themeId === 'solaris' ? <VenusAtmosphere paused={paused} /> : themeId === 'lunar-dawn' ? <SolarEmberAtmosphere paused={paused} /> : themeId === 'jec-skywave' ? <SupernovaAtmosphere paused={paused} /> : themeId === 'saturn-veil' ? <SaturnAtmosphere paused={paused} /> : <LoginAtmosphere paused={paused} motionRate={.75} auroraLightweight sharedStars />}
    </div>
    <WorkspaceStarField paused={paused} />
  </div>;
}

export default function UniverseScene({children}:{children:ReactNode}) {
  const {themeId}=useTheme();
  return <div className="core-universe-scene">
    <ComponentStyles name="login-gateway" />
    <SharedThemeSky themeId={themeId} />
    {children}
    <AppReleaseNotes workspace />
  </div>;
}
