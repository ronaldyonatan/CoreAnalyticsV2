import { useId, useLayoutEffect, useRef } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, BookOpen, CheckCircle2, ChevronDown, Lightbulb } from 'lucide-react';
import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';
import { flowGuide, type FlowPoint } from './universeFlow';
import { ConnectorPicker } from './ConnectorGuide';
import { manuals } from './universeManual';

type ManualProps = {
  language: SpotlightLanguage;
  point: FlowPoint;
  label: string;
  topic: number;
  onConnector: (type: string) => void;
  onTopic: (index: number) => void;
  onOpen: () => void;
};

// Only emphasize control labels in the locally authored walkthroughs.
function instruction(text: string) {
  return text.split('**').map((part, index) => index % 2 ? <strong key={index}>{part}</strong> : part);
}

export default function ModuleManual({ language, point, label, topic, onTopic, onConnector, onOpen }: ManualProps) {
  const t = (id: string, en: string) => language === 'id' ? id : en;
  const guide = manuals[point];
  const intro = flowGuide[language][point];
  const topics = guide.components.filter(item => item.enabled !== false);
  const current = topics[topic - 1]?.[language];
  const next = topics[topic]?.[language];
  const overview = t('Ringkasan modul', 'Module overview');
  const features = t('Fitur & komponen', 'Features & components');
  const article = useRef<HTMLElement>(null);
  const indexPanel = useRef<HTMLElement>(null);
  const showPicker = point === 'connections' && (topic === 0 || topic === 2);
  const titleId = useId();

  function choose(index: number) {
    onTopic(index);
    article.current?.scrollTo({ top: 0 });
  }

  useLayoutEffect(() => {
    indexPanel.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [topic]);

  return <div className="du-manual">
    <nav ref={indexPanel} className="du-index" aria-label={t('Bagian panduan', 'Guide sections')}>
      <button type="button" aria-current={topic === 0 ? 'page' : undefined} onClick={() => choose(0)}>
        <BookOpen size={17} aria-hidden="true"/>{overview}
      </button>
      <div className="du-index-heading">{features} <span>{topics.length}</span></div>
      {topics.map(({ icon: Icon, [language]: entry }, i) =>
        <button type="button" key={entry.title} aria-current={topic === i + 1 ? 'page' : undefined} onClick={() => choose(i + 1)}>
          <Icon size={17} aria-hidden="true"/>{entry.title}
        </button>
      )}
    </nav>
    <label className="du-mobile-index">
      <span>{features} ({topics.length})</span>
      <select value={topic} onChange={event => choose(Number(event.target.value))}>
        <option value={0}>{overview}</option>
        <optgroup label={features}>
          {topics.map((item, i) => <option key={i} value={i + 1}>{item[language].title}</option>)}
        </optgroup>
      </select>
      <ChevronDown size={17} aria-hidden="true"/>
    </label>
    <div className="du-reader">
      <article ref={article} tabIndex={0} aria-labelledby={titleId}>
        <div className={showPicker ? 'du-lesson with-picker' : 'du-lesson'}>
          <div>
            <h3 id={titleId} aria-live="polite">{current?.title ?? t('Apa fungsi modul ini?', 'What does this module do?')}</h3>
            <p>{current?.purpose ?? guide.summary[language]}</p>
            {showPicker && <button className="du-jump" type="button" onClick={() => {
              article.current?.querySelector<HTMLButtonElement>('[data-connector]')?.focus({ preventScroll: true });
              article.current?.querySelector('.du-picker')?.scrollIntoView({ block: 'start' });
            }}>{t('Lihat panduan tiap koneksi', 'Browse connector guides')}<ArrowDown size={15} aria-hidden="true"/></button>}
            <h4>{t('Cara menggunakan', 'How to use it')}</h4>
            <ol>{(current?.steps ?? intro.steps).map((step, index) =>
              <li key={index}><span>{instruction(step)}</span></li>)}</ol>
            <div className="du-outcome">
              <h4>{current ? <CheckCircle2 size={16} aria-hidden="true"/> : <Lightbulb size={17} aria-hidden="true"/>}
                {current ? t('Yang perlu dicek', 'What to check') : t('Contoh · Daily Tracking', 'Example · Daily Tracking')}</h4>
              <p>{current?.result ?? intro.example}</p>
            </div>
          </div>
          {showPicker && <ConnectorPicker language={language} onChoose={onConnector}/>}
        </div>
      </article>
      <footer>
        <button type="button" className="du-open" onClick={onOpen}>
          {t('Buka ', 'Open ')}{label}<ArrowUpRight size={15} aria-hidden="true"/>
        </button>
        <button type="button" className="du-next" onClick={() => {
          choose(next ? topic + 1 : 0);
          article.current?.focus({ preventScroll: true });
        }}>
          <span><small>{next ? t('Berikutnya', 'Next') : t('Kembali ke', 'Back to')}</small>
          {next?.title ?? overview}</span><ArrowRight size={16} aria-hidden="true"/>
        </button>
      </footer>
    </div>
  </div>;
}
