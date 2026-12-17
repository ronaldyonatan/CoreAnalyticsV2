import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight, Eye, Info, MousePointerClick } from 'lucide-react';
import { UniverseDatabaseSourceIcon } from '../design-system/components/universe';
import type { SpotlightLanguage } from '../onboarding/spotlightLanguage';
import { ConnectionForm, ConnectionPreview } from './ConnectionForm';
import { universalPreviews } from './connectionFormData';
import { connectorCount, connectorGroups, connectorInstructions, connectorName, statusLabel } from './connectorInstructions';
import './connector-guide.css';

type PickerProps = { language: SpotlightLanguage; onChoose: (type: string) => void };
type SetupProps = PickerProps & { type: string; onOpen: () => void };
const noop = () => undefined;

export function ConnectorPicker({ language, onChoose }: PickerProps) {
  const id = language === 'id';
  return <section className="du-picker">
    <h3>{id ? 'Panduan tiap koneksi' : 'Connector guides'} <span>{connectorCount}</span></h3>
    <p>{id ? 'Pilih sumber untuk melihat formulir dan contoh pengisian tiap kolom.' : 'Choose a source to see its form and how to fill in each field.'}</p>
    {connectorGroups.map(group => <div key={group.status} data-status={group.status}>
      <h4><i/>{statusLabel(group.status, language)} · {group.types.length}</h4>
      <div className="du-pick-grid">
        {group.types.map(type => <button type="button" key={type} data-connector={type} onClick={() => onChoose(type)}>
          <UniverseDatabaseSourceIcon type={type}/><span>{connectorName(type)}</span><ChevronRight size={14} aria-hidden="true"/>
        </button>)}
      </div>
    </div>)}
  </section>;
}

export function ConnectorGuide(props: SetupProps) {
  // Keep the source selector mounted when switching between connectors with the keyboard.
  const { language, type, onChoose, onOpen } = props;
  const id = language === 'id';
  return <div className="du-setup">
    <div className="du-setup-bar">
      <label className="du-source">
        <UniverseDatabaseSourceIcon type={type}/>
        <select aria-label={id ? 'Jenis koneksi' : 'Connection type'} value={type} onChange={e => onChoose(e.target.value)}>
          {connectorGroups.map(group => <optgroup key={group.status} label={statusLabel(group.status, language)}>
            {group.types.map(item => <option key={item} value={item}>{connectorName(item)}</option>)}
          </optgroup>)}
        </select>
        <ChevronDown size={17} aria-hidden="true"/>
      </label>
      <span className="du-path">{id ? 'Koneksi' : 'Connections'} <ChevronRight size={14} aria-hidden="true"/>
        {id ? '+ Koneksi baru' : '+ New connection'} <ChevronRight size={14} aria-hidden="true"/><strong>{connectorName(type)}</strong>
      </span>
      <button type="button" className="du-launch" onClick={onOpen}>{id ? 'Buka Koneksi' : 'Open Connections'} <ArrowUpRight size={16} aria-hidden="true"/></button>
    </div>
    <Walkthrough key={type} type={type} language={language}/>
  </div>;
}

function Walkthrough({ type, language }: Pick<SetupProps, 'type' | 'language'>) {
  const t = (id: string, en: string) => language === 'id' ? id : en;
  const { status, purpose, usage, stages, form, sample } = connectorInstructions(type, language);
  const [step, setStep] = useState(0);
  const [focus, setFocus] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const illustration = useRef<HTMLFieldSetElement>(null);
  const stepBar = useRef<HTMLDivElement>(null);
  const stage = stages[step];
  const next = stages[step + 1];
  const hasActivation = stage.key === 'finish' && stage.fields.length === 3;
  function changeStep(index: number) {
    illustration.current?.querySelector('[data-highlight]')?.removeAttribute('data-highlight');
    setStep(index);
    setFocus(null);
    body.current?.scrollTo({ top: 0 });
    if (!stepBar.current?.contains(document.activeElement)) {
      stepBar.current?.querySelectorAll('button')[index]?.focus({ preventScroll: true });
    }
  }
  function locate(index: number) {
    const sample = illustration.current;
    if (!sample) return;
    const selector = stage.key === 'finish' ? '.connection-form-footer button, .du-activate button'
      : stage.key === 'account' ? '.connection-form-section:nth-of-type(2) .connection-field, .connection-security'
      : '.connection-form-section:first-of-type .connection-field, .cu-preview-fields label';
    const target = sample.querySelectorAll(selector)[index];
    if (!target) return;
    sample.querySelector('[data-highlight]')?.removeAttribute('data-highlight');
    const selected = focus !== index;
    setFocus(selected ? index : null);
    if (selected) {
      target.setAttribute('data-highlight', '');
      target.scrollIntoView({ block: window.matchMedia('(max-width:875px)').matches ? 'center' : 'nearest' });
    }
  }

  return <div ref={body} className="du-setup-body">
    <div className="du-steps" ref={stepBar} role="group" aria-label={t('Langkah pengisian','Setup steps')}>
      {stages.map((item, index) => <button key={item.key} type="button" aria-pressed={step === index} onClick={() => changeStep(index)}>
        <span>0{index + 1}</span>{item.title}
      </button>)}
    </div>
    <div className="du-illustrated">
      <section className="du-instructions" aria-live="polite">
        <div className="du-status" data-status={status}><i/>{statusLabel(status, language)}</div>
        <p>{purpose}</p>
        <small><MousePointerClick size={15} aria-hidden="true"/>{t('Pilih petunjuk untuk menyorot bagian formulir.', 'Select an instruction to highlight it on the form.')}</small>
        <div className="du-fields">
          {stage.fields.map(({name, help, example}, index) =>
            <button key={name} type="button" aria-pressed={focus === index} onClick={() => locate(index)}>
              <span>{index + 1}</span>
              <span><strong>{name}</strong>{example && <code>{example}</code>}<span>{help}</span></span>
            </button>
          )}
        </div>
        {(status !== 'configure' || !next) && <p className="du-limit"><Info size={16} aria-hidden="true"/>{usage}</p>}
        {stages.length > 1 && <div className="du-actions">
          {step > 0 && <button type="button" onClick={() => changeStep(step - 1)}><ArrowLeft size={16} aria-hidden="true"/>{t('Sebelumnya','Previous')}</button>}
          {next && <button type="button" onClick={() => changeStep(step + 1)}>{next.title}<ArrowRight size={16} aria-hidden="true"/></button>}
        </div>}
      </section>
      <figure className="du-form-view">
        <figcaption><Eye size={16} aria-hidden="true"/>{t('Contoh formulir', 'Form example')}<span>{t('Data contoh · hanya baca','Sample data · read only')}</span></figcaption>
        <fieldset key={stage.key} className="du-sample" data-stage={stage.key} disabled inert ref={illustration}>
          {universalPreviews[type]
            ? <ConnectionPreview preview={type} sample={sample}/>
            : <ConnectionForm example selectedConnector={type} form={form} update={noop} save={event => event.preventDefault()} test={noop} setError={noop}/>}
          {hasActivation && <div className="du-activate"><span>Connection List <ChevronRight size={14}/> {form.connection_name}</span><button type="button">Test &amp; Activate</button></div>}
        </fieldset>
        <button type="button" className="du-return" onClick={() => changeStep(step)}><ArrowUp size={15} aria-hidden="true"/>{t('Kembali ke petunjuk','Back to instructions')}</button>
      </figure>
    </div>
  </div>;
}
