import type { ComponentType } from 'react';
import type { CoreThemeId } from './themes';
import VenusAtmosphere from './VenusAtmosphere';
import SaturnAtmosphere from './SaturnAtmosphere';
import SaturnCore from './SaturnCore';
import SolarEmberAtmosphere from './SolarEmberAtmosphere';
import SolarEmberCore from './SolarEmberCore';
import SupernovaAtmosphere from './SupernovaAtmosphere';
import SupernovaCore from './SupernovaCore';
import { CrimsonAtmosphere, CrimsonCore } from './CrimsonNebula';
import { AureumAtmosphere, AureumCore } from './AureumEclipse';
import { LyraAtmosphere, LyraCore } from './LyraDawn';
import './daylight-atlas.css';

type Layer = ComponentType<{ paused?: boolean }>;

// Login, Lobby, Studio and EA share one sky and core selection. Venus still
// uses the original reactive stellar core in LoginPortal.
export const planetScenes: Partial<Record<CoreThemeId, { Sky: Layer; Planet?: Layer; includesStars?: boolean }>> = {
  solaris: { Sky: VenusAtmosphere },
  'lunar-dawn': { Sky: SolarEmberAtmosphere, Planet: SolarEmberCore },
  'jec-skywave': { Sky: SupernovaAtmosphere, Planet: SupernovaCore },
  'saturn-veil': { Sky: SaturnAtmosphere, Planet: SaturnCore },
  'crimson-nebula': { Sky: CrimsonAtmosphere, Planet: CrimsonCore },
  'aureum-eclipse': { Sky: AureumAtmosphere, Planet: AureumCore, includesStars: true },
  'lyra-dawn': { Sky: LyraAtmosphere, Planet: LyraCore, includesStars: true },
};
