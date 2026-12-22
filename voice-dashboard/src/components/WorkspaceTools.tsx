import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Ellipsis, Globe2} from 'lucide-react';
import {Avatar} from '../dataStudio/OwnershipPicker';
import VoiceCommandToggle from './VoiceCommandToggle';
import ThemeSwitcher from './ThemeSwitcher';
import LanguageSwitcher from './LanguageSwitcher';
import './workspace-tools.css';

export type WorkspaceProfile = { name: string; userId?: string; detail?: string };

type Props = {
  profile?: WorkspaceProfile;
  scope: 'lobby' | 'studio';
  en: boolean;
  tourTarget?: string;
  children: (close: () => DOMRect | null) => ReactNode;
};

export default function WorkspaceTools({scope,en,tourTarget,children,profile}:Props) {
  const panelId = scope+'-more-panel';
  const [moreOpen, setMoreOpen] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const outside = (event: Event) => {
      if (!more.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [moreOpen]);
  function closeMore() {
    setMoreOpen(false);
    moreTrigger.current?.focus();
    return moreTrigger.current?.getBoundingClientRect() ?? null;
  }
  return <>
    <div className="lobby-mic"><VoiceCommandToggle compact/></div>
    <div className="lobby-theme-switcher" data-tour={scope==='lobby'?'lobby-theme':undefined} title={en?'Appearance':'Tampilan'}>
      <ThemeSwitcher compact align="right" menuZIndex={12050}/>
    </div>
    <div className="lobby-more" ref={more} onKeyDown={event => {
      if (moreOpen && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMore();
      }
    }}>
      <button type="button" ref={moreTrigger} className="studio-header-button lobby-more-trigger"
        data-tour={tourTarget}
        aria-expanded={moreOpen} aria-controls={moreOpen ? panelId : undefined}
        aria-label={en?'More':'Lainnya'} title={en?'More':'Lainnya'} onClick={()=>setMoreOpen(value=>!value)}>
        <Ellipsis size={19}/>
      </button>
      {moreOpen && <div id={panelId} className="lobby-more-panel">
        {profile && <div className="workspace-profile">
          <Avatar key={profile.userId ?? profile.name} name={profile.name} id={profile.userId ?? ''}/>
          <div>
            <strong>{profile.name}</strong>
            {profile.detail && profile.detail !== profile.name && <span>{profile.detail}</span>}
          </div>
        </div>}
        <LanguageSwitcher icon={<Globe2 size={16} aria-hidden/>}/>
        {children(closeMore)}
      </div>}
    </div>
  </>;
}
