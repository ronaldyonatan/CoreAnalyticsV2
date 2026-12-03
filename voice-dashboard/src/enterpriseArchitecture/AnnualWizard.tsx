import { useState } from 'react';
import { TemplateField } from './TemplateBuilder';
import { v9Template } from './model';
import type { Section } from './model';

type Group = Section['groups'][number];
export function AnnualWizard({ year, scopeKey, scopeName, rows, onSave, onOpenActivity, onOpenBudget, onOpenFinance }: {
  year: number; scopeKey: string; scopeName: string; rows: Record<string, Record<string, string>[]>;
  onSave: (key: string, rows: Record<string, string>[]) => void;
  onOpenActivity: () => void; onOpenBudget: () => void; onOpenFinance: () => void;
}) {
  const sections = v9Template(year);
  const steps = [...sections.map(s => s.title), 'Review & selesai'];
  const [step, setStep] = useState(0);
  const [group, setGroup] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const changeStep = (next: number) => {
    if (dirty) { setPending(next); return; }
    setStep(next); setGroup(0); setEditing(null); setRemoveIndex(null); setNotice('');
  };
  const section = sections[step];
  const current = section?.groups[group] as Group | undefined;
  const key = current ? `${scopeKey}/${current.id}` : '';
  const entries = rows[key] ?? [];
  const record = editing !== null ? entries[editing] : current?.repeat === false ? entries[0] : undefined;
  return <div className="ea-rkat-wizard">
    <div className="ea-wizard-top"><div><span className="ea-kicker">Guided planning · Annual RKAT</span><h2>RKAT {year} <span>· {scopeName}</span></h2><p>Langkah {step + 1} dari {steps.length} · draft unit</p></div><div className="ea-wizard-progress"><span>Kemajuan</span><strong>{Math.round((step / (steps.length - 1)) * 100)}%</strong><i><b style={{ width: `${(step / (steps.length - 1)) * 100}%` }} /></i></div></div>
    <nav className="ea-wizard-steps" aria-label="Langkah pengisian RKAT">{steps.map((name, index) =>
      <button type="button" key={name} aria-current={step === index ? 'step' : undefined} className={index < step ? 'is-past' : ''} onClick={() => changeStep(index)}><b>{index + 1}</b><span>{name}</span></button>)}</nav>
    {pending !== null && <div className="ea-wizard-notice" role="alert"><p>Isian belum disimpan ke grid. Tinggalkan isian ini?</p>
      <button type="button" onClick={() => setPending(null)}>Lanjut mengisi</button>
      <button type="button" onClick={() => { setDirty(false); setStep(pending); setPending(null); setGroup(0); setEditing(null); setRemoveIndex(null); setNotice(''); }}>Tinggalkan isian</button></div>}
    <section className="ea-panel ea-wizard-content" aria-live="polite">
      <div className="ea-wizard-section-heading"><span className="ea-kicker">Langkah {String(step + 1).padStart(2, '0')}</span><h2>{steps[step]}</h2></div>
      {section && <><p>{section.guide}</p>
        {section.id === 'v9-activities' && <button type="button" onClick={onOpenActivity}>Buka Activity Business Case →</button>}
        {section.id === 'v9-budgeting' && <button type="button" onClick={onOpenBudget}>Buka Budgeting →</button>}
        <div className="ea-wizard-groups">{section.groups.map((item, i) => <button type="button" key={item.id} aria-pressed={group === i} onClick={() => { if (dirty) { setNotice('Simpan isian sebelum mengganti kelompok.'); return; } setGroup(i); setEditing(null); setRemoveIndex(null); setNotice(''); }}>{item.title} <small>{(rows[`${scopeKey}/${item.id}`] ?? []).length}</small></button>)}</div>
        {current && <div className="ea-wizard-group" key={current.id}><h3>{current.title}</h3>{current.desc && <p>{current.desc}</p>}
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
      {step === steps.length - 1 && <><p>Ringkasan isian yang telah disimpan pada unit atau divisi ini.</p><div className="ea-table"><table><thead><tr><th>Komponen</th><th>Data tersimpan</th></tr></thead><tbody>
        {sections.map(s => <tr key={s.id}><td>{s.title}</td><td>{s.groups.map(g => `${g.title}: ${(rows[`${scopeKey}/${g.id}`] ?? []).length} baris`).join(' · ')}</td></tr>)}</tbody></table></div>
        <button type="button" onClick={onOpenFinance}>Buka P&amp;L Projection →</button><p>Data disimpan sebagai draft demo di browser.</p></>}
      {notice && <p role="status">{notice}</p>}
    </section>
    <div className="ea-wizard-footer"><span>Simpan setiap isian ke grid sebelum lanjut.</span><div className="ea-actions">
      <button type="button" disabled={step === 0} onClick={() => changeStep(step - 1)}>← Back</button>
      {step < steps.length - 1 && <button type="button" className="ea-primary" onClick={() => changeStep(step + 1)}>Next →</button>}</div></div>
  </div>;
}
