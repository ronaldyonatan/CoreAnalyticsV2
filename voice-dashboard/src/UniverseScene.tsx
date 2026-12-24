import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useTheme} from './theme/ThemeContext';
import { LoginAtmosphere } from './LoginPortal';
import { planetScenes } from './theme/planetScenes';
import type { CoreThemeId } from './theme/themes';
import WorkspaceStarField from './theme/WorkspaceStarField';
import './theme/shared-universe-atmosphere.css';
import { ComponentStyles } from './design-system/ComponentStyles';
import AppReleaseNotes from './components/AppReleaseNotes';

function SharedThemeSky({ themeId }: { themeId: CoreThemeId }) {
  const Sky = planetScenes[themeId]?.Sky;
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
      {Sky ? <Sky paused={paused} /> : <LoginAtmosphere paused={paused} motionRate={.75} auroraLightweight sharedStars />}
    </div>
    {!planetScenes[themeId]?.includesStars && <WorkspaceStarField paused={paused} />}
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
