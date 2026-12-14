import { useEaDialogMotion } from './useEaDialogMotion';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';
import VoiceCommandToggle from '../components/VoiceCommandToggle';
import { TemplateField } from './TemplateBuilder';
import { v9Template } from './model';
import type { Section } from './model';
import type { Activity, KPI } from './model';
import { ActivityPlan } from './ActivityPlan';
import { DivisionReview } from './DivisionReview';

type Group = Section['groups'][number];
export function AnnualWizard({ year, entity, scopeKey, onBack, divisions, onChangeDivision, rows, activities, kpis, onSave, onSaveActivity, onDeleteActivity, saveStatus, savePending, saveError, retrySave, userId }: {
  year: number; scopeKey: string; onBack: () => void; divisions: { id: string; name: string }[]; onChangeDivision: (division: string) => void; rows: Record<string, Record<string, string>[]>;
  userId?: string;
  entity: string; activities: Activity[]; kpis: KPI[];
  onSave: (key: string, rows: Record<string, string>[]) => void;
  onSaveActivity: (item: Activity) => void; onDeleteActivity: (id: string) => void;
  saveStatus: string; savePending: boolean; saveError: string; retrySave: () => void;
}) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const sections = v9Template(year).filter(section => section.id !== 'v9-budgeting');
  const [restored] = useState(() => readNavigation<{scopeKey?:string; step?:number; group?:number; open?:boolean; editing?:number | null}>(`ea-annual:${year}`,userId));
  const saved = restored?.scopeKey === scopeKey ? restored : null;
  const steps = sections.map(s => s.title);
  const [step, setStep] = useState(() => Number.isInteger(saved?.step) && saved!.step! >= 0 && saved!.step! < sections.length ? saved!.step! : 0);
  const [wizardOpen, setWizardOpen] = useState(!!saved?.open);
  const [wizardReady, setWizardReady] = useState(false);
  useEffect(() => { setWizardReady(wizardOpen); }, [wizardOpen]);
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<DOMRect | null>(null);
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const animateClose = useEaDialogMotion(dialog, wizardOpen, origin);
  const openWizard = (element: HTMLElement) => { origin.current = element.getBoundingClientRect(); setStep(0); setGroup(0); setEditing(null); setRemoveIndex(null); setNotice(''); setWizardOpen(true); };
  const closeWizard = () => { if (dirty) setPending(-2); else animateClose(() => setWizardOpen(false)); };
  const [group, setGroup] = useState(() => Number.isInteger(saved?.group) && saved!.group! >= 0 && saved!.group! < (sections[saved?.step ?? 0]?.groups.length ?? 0) ? saved!.group! : 0);
  const [editing, setEditing] = useState<number | null>(() => Number.isInteger(saved?.editing) && saved!.editing! >= 0 ? saved!.editing! : null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [pendingDivision, setPendingDivision] = useState<string | null>(null);
  useEffect(() => { writeNavigation(`ea-annual:${year}`,userId,{scopeKey,step,group,open:wizardOpen,editing}); },[userId,year,scopeKey,step,group,wizardOpen,editing]);
  useEffect(() => { if (!dirty) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; }; window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn); },[dirty]);
  const changeStep = (next: number) => {
    if (dirty) { setPending(next); return; }
    setDirection(next < step ? 'back' : 'forward'); setStep(next); setGroup(0); setEditing(null); setRemoveIndex(null); setNotice('');
  };
  const section = sections[step];
  const current = section?.groups[group] as Group | undefined;
  const key = current ? `${scopeKey}/${current.id}` : '';
  const entries = rows[key] ?? [];
  const record = editing !== null ? entries[editing] : current?.repeat === false ? entries[0] : undefined;
  return <div className="ea-rkat-wizard">
    <div className="ea-wizard-top"><div><button className="ea-atlas-link" type="button" onClick={() => dirty ? setPending(-1) : onBack()}>Strategy Atlas</button><span className="ea-kicker">Guided planning · Annual RKAT</span><h2>Annual RKAT {year}</h2><p>{entity ? (en ? 'Division plan summary · draft' : 'Ringkasan rencana divisi · draft') : (en ? 'Organization summary · draft' : 'Ringkasan keseluruhan organisasi · draft')}</p></div><div className="ea-wizard-header-controls"><label className="ea-wizard-division">{en ? 'Show' : 'Tampilkan'}<select aria-label={en ? 'Annual RKAT division' : 'Divisi Annual RKAT'} value={entity} onChange={event => { const next = event.target.value; if (dirty) setPendingDivision(next); else onChangeDivision(next); }}><option value="">{en ? 'All divisions' : 'Keseluruhan'}</option>{divisions.map(division => <option key={division.id} value={division.id}>{division.name}</option>)}</select></label></div></div>
    {pendingDivision !== null && <div className="ea-wizard-notice" role="alert"><p>Isian belum disimpan. Ganti divisi dan tinggalkan isian ini?</p><button type="button" onClick={() => setPendingDivision(null)}>Lanjut mengisi</button><button type="button" onClick={() => { setDirty(false); onChangeDivision(pendingDivision); setPendingDivision(null); }}>Ya, ganti divisi</button></div>}
    <section className="ea-panel ea-wizard-content"><DivisionReview year={year} entity={entity} division={divisions.find(item => item.id === entity)?.name ?? entity} activities={activities} kpis={kpis} rows={rows} scopeKey={scopeKey} onOpenActivities={openWizard} /></section>
    {wizardOpen && <dialog className="studio-window ea-qa-dialog ea-rkat-dialog" data-aurora-deck="v5" ref={dialog} aria-labelledby="ea-rkat-dialog-title" onCancel={event => { event.preventDefault(); event.stopPropagation(); }}>
      <header className="studio-window-header ea-qa-folder-header"><div className="studio-window-heading"><span className="studio-window-glyph lobby-folder-glyph" aria-hidden="true">◇</span><h2 id="ea-rkat-dialog-title">Annual RKAT · {divisions.find(item => item.id === entity)?.name || (en ? 'Select division' : 'Pilih divisi')} · {year}</h2></div><span className="ea-qa-voice"><VoiceCommandToggle /></span><button type="button" className="studio-window-close" aria-label={en ? 'Close RKAT editor' : 'Tutup pengisian RKAT'} onClick={closeWizard}>×</button></header>
      <div className="ea-rkat-dialog-scroll"><nav className="ea-wizard-steps" aria-label="Langkah pengisian RKAT">{steps.map((name, index) =>
      <button type="button" key={name} aria-current={step === index ? 'step' : undefined} className={index < step ? 'is-past' : ''} onClick={() => changeStep(index)}><b>{index + 1}</b><span>{name}</span></button>)}</nav>
    {pending !== null && <div className="ea-wizard-notice" role="alert"><p>Isian belum disimpan ke grid. Tinggalkan isian ini?</p>
      <button type="button" onClick={() => setPending(null)}>Lanjut mengisi</button>
      <button type="button" onClick={() => { setDirty(false); if (pending === -1) { onBack(); return; } if (pending === -2) { setPending(null); animateClose(() => setWizardOpen(false)); return; } setDirection(pending < step ? 'back' : 'forward'); setStep(pending); setPending(null); setGroup(0); setEditing(null); setRemoveIndex(null); setNotice(''); }}>Tinggalkan isian</button></div>}
    <section key={step} data-direction={direction} className="ea-panel ea-wizard-content ea-wizard-transition" aria-live="polite">
      <div className="ea-wizard-section-heading"><span className="ea-kicker">{en ? 'Step' : 'Langkah'} {String(step + 1).padStart(2, '0')}</span><h2>{steps[step]}</h2></div>
      {section && <><p>{section.guide}</p>
        {section.id === 'v9-activities' && wizardReady && <ActivityPlan userId={userId} year={year} entity={entity} activities={activities} kpis={kpis} legacyCount={(rows[`${scopeKey}/v9-activity-plan`] ?? []).length} onSave={onSaveActivity} onDelete={onDeleteActivity} onDirty={setDirty} />}
        {section.id !== 'v9-activities' && <div className="ea-wizard-groups">{section.groups.map((item, i) => <button type="button" key={item.id} aria-pressed={group === i} onClick={() => { if (dirty) { setNotice('Simpan isian sebelum mengganti kelompok.'); return; } setGroup(i); setEditing(null); setRemoveIndex(null); setNotice(''); }}>{item.title} <small>{(rows[`${scopeKey}/${item.id}`] ?? []).length}</small></button>)}</div>}
        {section.id !== 'v9-activities' && current && <div className="ea-wizard-group" key={current.id}><h3>{current.title}</h3>{current.desc && <p>{current.desc}</p>}
          <form className="ea-fields ea-wizard-form" key={`${current.id}-${editing ?? 'new'}-${current.repeat === false ? entries.length : ''}`} onChange={() => setDirty(true)} onSubmit={e => {
            e.preventDefault(); const form = new FormData(e.currentTarget);
            const row = Object.fromEntries(current.fields.map(field => [field.id, String(form.get(field.id) ?? '').trim()]));
            const next = [...entries];
            if (editing !== null) next[editing] = row;
            else if (current.repeat === false) next[0] = row;
            else next.push(row);
            onSave(key, next); setDirty(false); setEditing(null); setNotice('Isian tersimpan ke grid.'); e.currentTarget.reset();
          }}>{current.fields.map(field => <TemplateField key={field.id} field={field} initial={record?.[field.id]} />)}
            <div className="ea-actions"><button className="ea-primary" type="submit">{editing !== null || current.repeat === false && entries.length ? 'Simpan perubahan' : 'Simpan ke grid'}</button>
              {editing !== null && <button type="button" onClick={() => { setEditing(null); setDirty(false); }}>Batal edit</button>}</div>
          </form>
          <div className="ea-wizard-data-heading"><h3>Data tersimpan</h3><span>{entries.length} baris</span></div>
          {entries.length === 0 && <p className="ea-wizard-empty">Belum ada data. Isi formulir lalu simpan ke grid.</p>}
          {entries.length > 0 && <div className="ea-table"><table><thead><tr>{current.fields.map(f => <th key={f.id}>{f.label}</th>)}<th>Aksi</th></tr></thead>
            <tbody>{entries.map((entry, index) => <tr key={index}>{current.fields.map(f => <td key={f.id}>{entry[f.id] || '—'}</td>)}<td><div className="ea-actions">
              <button type="button" onClick={() => { if (dirty) { setNotice('Simpan isian sebelum mengedit baris.'); return; } setEditing(index); }}>Edit</button>
              {removeIndex === index ? <><button type="button" onClick={() => { onSave(key, entries.filter((_, i) => i !== index)); setRemoveIndex(null); if (editing === index) setEditing(null); setNotice('Baris dihapus.'); }}>Ya, hapus</button><button type="button" onClick={() => setRemoveIndex(null)}>Batal</button></> :
                <button type="button" onClick={() => setRemoveIndex(index)}>Hapus</button>}
            </div></td></tr>)}</tbody></table></div>}
        </div>}
      </>}
      {notice && <p role="status">{notice}</p>}
    </section>
    </div><div className="ea-wizard-footer"><span role="status">{saveStatus === 'failed' || saveStatus === 'conflict' ? <>Penyimpanan gagal{saveError ? ` (${saveError})` : ''}. Isian masih ada di layar. {saveStatus === 'failed' && <button type="button" onClick={retrySave}>Coba simpan lagi</button>}</> : savePending ? 'Menyimpan ke database…' : 'Tersimpan di workspace Annual RKAT.'}</span><div className="ea-actions">
      <button type="button" disabled={step === 0} onClick={() => changeStep(step - 1)}>← Back</button>
      {step < steps.length - 1 ? <button type="button" className="ea-primary" onClick={() => changeStep(step + 1)}>Next →</button> : <button type="button" className="ea-primary" disabled={savePending || saveStatus === 'failed' || saveStatus === 'conflict'} onClick={closeWizard}>Submit RKAT</button>}</div></div>
    </dialog>}
  </div>;
}
