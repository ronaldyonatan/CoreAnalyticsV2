import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, ChevronRight, CodeXml, Info, Lightbulb, ScanSearch, X } from 'lucide-react';
import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';
import { INDONESIAN_MODULES, type StudioModule, type StudioModuleId } from './modules';
import StudioIcon from './StudioIcon';
import './data-universe-flow.css';
import ModuleManual from './ModuleManual';
import { ConnectorGuide } from './ConnectorGuide';
import { flowGuide, mainPath, supportPath, type FlowPoint } from './universeFlow';

type GuideProps = {
  language: SpotlightLanguage;
  modules: StudioModule[];
  onSelect: (id: StudioModuleId, origin: HTMLElement) => void;
};

export default function DataUniverseGuide({ language, modules, onSelect }: GuideProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const returnPoint = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const detailsId = useId();
  const [selection, setSelection] = useState<FlowPoint | 'overview'>('overview');
  const [topic, setTopic] = useState(0);
  const [connector, setConnector] = useState('');
  const readingSetup = !!connector;
  const [technical, setTechnical] = useState(false);
  const t = (id: string, en: string) => language === 'id' ? id : en;
  const guide = flowGuide[language];
  const content = guide[selection];
  const label = (item: StudioModule) => t(INDONESIAN_MODULES[item.id]?.label ?? item.label, item.label);
  const selected = modules.find(item => item.id === selection);
  const manual = !technical && selection !== 'overview' && selected;
  const findPoint = (id: FlowPoint) => modules.find(item => item.id === id);
  const openLabel = t('Lihat alur data di Data Studio', 'Explore the Data Studio workflow');

  useLayoutEffect(() => {
    if (!dialog.current?.open || !details.current) return;
    if (selection === 'overview') {
      if (returnPoint.current) {
        scrollArea.current?.scrollTo({ top: 0 });
        returnPoint.current.focus({ preventScroll: true });
        returnPoint.current.scrollIntoView({ block: 'nearest' });
        returnPoint.current = null;
      }
    } else if (!technical) {
      dialog.current.querySelector('h2')?.focus({ preventScroll: true });
    } else {
      const narrow = window.matchMedia('(max-width: 760px)').matches;
      if (narrow) details.current.focus({ preventScroll: true });
      details.current.scrollIntoView({ block: narrow ? 'start' : 'nearest' });
    }
  }, [selection, technical, readingSetup]);

  function inspect(point: FlowPoint) {
    setConnector('');
    setSelection(point);
    setTopic(0);
  }
  function overview() {
    setConnector('');
    returnPoint.current = dialog.current?.querySelector<HTMLButtonElement>('.du-map [aria-pressed=true]') ?? null;
    setSelection('overview');
  }
  function openModule(module: StudioModule) {
    const button = trigger.current;
    if (!button) return;
    dialog.current?.close();
    const origin = button.closest('.studio-command')?.querySelector<HTMLElement>(`[data-tour="studio-${module.id}"]`);
    onSelect(module.id, origin ?? button);
  }

  function pointButton(id: FlowPoint, main: boolean) {
    const item = findPoint(id);
    if (!item) return null;
    return <button key={id} type="button" className={main ? 'du-node' : 'du-side-node'}
      aria-pressed={selection === id} aria-controls={detailsId} onClick={() => inspect(id)}>
      <span className="du-symbol"><StudioIcon module={item}/></span>
      <span className="du-node-copy"><strong>{label(item)}</strong><small>{guide[id].caption}</small></span>
      {!main && <ChevronRight size={16} aria-hidden="true"/>}
    </button>;
  }

  return <>
    <button type="button" ref={trigger} className="du-info" aria-haspopup="dialog" aria-label={openLabel} title={openLabel}
      onClick={() => {
        dialog.current?.showModal();
        dialog.current?.querySelector('h2')?.focus({ preventScroll: true });
        scrollArea.current?.scrollTo({ top: 0 });
      }}>
      <Info size={23} strokeWidth={1.8} aria-hidden="true"/>
    </button>
    {createPortal(<dialog ref={dialog} className="du-guide" aria-labelledby={titleId} lang={language}
      onClose={() => { setTechnical(false); setSelection('overview'); setConnector(''); }}>
      <div className="du-sheet">
        <header className="du-heading">
          {manual ? <div className="du-module-heading">
            <button type="button" onClick={connector ? () => setConnector('') : overview}>
              <ArrowLeft size={15} aria-hidden="true"/>{connector ? label(manual) : t('Peta alur','Workflow map')}
            </button>
            <h2 id={titleId} tabIndex={-1}>{connector ? t('Panduan pengisian','Connection setup') : label(manual)}</h2>
          </div> : <div>
            <h2 id={titleId} tabIndex={-1}>{t('Dari sumber ke dashboard', 'From source to dashboard')}</h2>
            <p>{technical
              ? t('Pilih modul untuk melihat masukan, proses, dan keluarannya.', 'Select a module to inspect its inputs, process and outputs.')
              : t('Pilih modul untuk melihat fungsinya, fitur yang tersedia, dan cara menggunakannya.', 'Choose a module to explore its features and learn how to use them.')}</p>
          </div>}
          <div className="du-switch" role="group" aria-label={t('Tampilan panduan', 'Guide view')}>
            <button type="button" aria-pressed={!technical} onClick={() => setTechnical(false)}><BookOpen size={16} aria-hidden="true"/>{t('Panduan umum','Overview')}</button>
            <button type="button" aria-pressed={technical} onClick={() => setTechnical(true)}><CodeXml size={17} aria-hidden="true"/>{t('Teknis IT','Technical')}</button>
          </div>
          <button className="du-close" type="button" aria-label={t('Tutup panduan', 'Close guide')} onClick={() => dialog.current?.close()}><X size={21} aria-hidden="true"/></button>
        </header>
        {manual && (connector
          ? <ConnectorGuide language={language} type={connector} onChoose={setConnector} onOpen={() => openModule(manual)}/>
          : <ModuleManual language={language} point={selection} onConnector={setConnector}
            label={label(manual)} topic={topic} onTopic={setTopic} onOpen={() => openModule(manual)}/>)}
        <div ref={scrollArea} className="du-scroll" hidden={!!manual}>
          <div className="du-map">
            <div className="du-route" role="group" aria-label={t('Alur utama', 'Main workflow')}>
              {mainPath.map(id => pointButton(id, true))}
            </div>
            <div className="du-optional">{t('Sesuai kebutuhan','As needed')}</div>
            <div className="du-support" role="group" aria-label={t('Proses pendukung', 'Supporting processes')}>
              {supportPath.map(id => pointButton(id, false))}
            </div>
          </div>
          <section className="du-details" ref={details} id={detailsId} tabIndex={-1} aria-live="polite" aria-atomic="true">
            <div>
              <div className="du-detail-title">
                <h3>{selected ? label(selected) : t('Alur utama','Main workflow')}</h3>
                {selected && <button type="button" onClick={overview}><ArrowLeft size={14} aria-hidden="true"/>{t('Ringkasan','Summary')}</button>}
              </div>
              {technical ? <dl>
                <div><dt>{t('Masukan','Input')}</dt><dd>{content.input}</dd></div>
                <div><dt>{t('Proses','Process')}</dt><dd>{content.process}</dd></div>
                <div><dt>{t('Keluaran','Output')}</dt><dd>{content.output}</dd></div>
              </dl> : <ol>{content.steps.map(step => <li key={step}>{step}</li>)}</ol>}
            </div>
            <aside>
              <h4>{technical ? <ScanSearch size={17} aria-hidden="true"/> : <Lightbulb size={17} aria-hidden="true"/>}
                {technical ? t('Pemeriksaan IT','What to verify') : t('Contoh · Daily Tracking','Example · Daily Tracking')}</h4>
              <p>{technical ? content.verify : content.example}</p>
              {selected ? <button type="button" onClick={() => openModule(selected)}>
                {t('Buka ','Open ')}{label(selected)} <ArrowUpRight aria-hidden="true" size={15}/>
              </button> : <button type="button" onClick={() => modules[0] && inspect(modules[0].id as FlowPoint)}>
                {modules[0] && t('Mulai dari ', 'Start with ') + label(modules[0])} <ArrowRight aria-hidden="true" size={15}/>
              </button>}
            </aside>
          </section>
        </div>
      </div>
    </dialog>,document.body)}
  </>;
}
