import { useState } from 'react';
import type { Field, Section } from './model';
import { uid } from './model';

const types: [Field['type'], string][] = [
  ['text', 'Teks singkat'], ['textarea', 'Teks panjang'], ['integer', 'Bilangan bulat'],
  ['number', 'Angka desimal'], ['currency', 'Nominal rupiah'], ['percent', 'Persentase'],
  ['date', 'Tanggal'], ['select', 'Pilihan dropdown'], ['boolean', 'Ya / Tidak'],
];
type Group = Section['groups'][number];

export function TemplateField({ field, initial }: { field: Field; initial?: string }) {
  const label = field.label + (field.unit ? ` (${field.unit})` : '');
  const required = field.required ?? true;
  const numeric = ['integer', 'number', 'currency', 'percent'].includes(field.type);
  return <label>{label}{field.type === 'textarea' ? <textarea name={field.id} required={required} defaultValue={initial} /> :
    field.type === 'select' || field.type === 'boolean' ? <select name={field.id} required={required} defaultValue={initial ?? ""}>
      <option value="">Pilih…</option>{(field.type === 'boolean' ? ['Ya', 'Tidak'] : field.options ?? []).map(option => <option key={option}>{option}</option>)}
    </select> : <input name={field.id} type={numeric ? 'number' : field.type} required={required} defaultValue={initial}
      min={field.min || (field.type === 'percent' ? '0' : undefined)} max={field.max || (field.type === 'percent' ? '100' : undefined)}
      step={field.type === 'integer' ? '1' : numeric ? 'any' : undefined} />}
    {field.hint && <small>{field.hint}</small>}</label>;
}

export function TemplateBuilder({ sections, published, onChange }: { sections: Section[]; published: boolean; onChange: (sections: Section[]) => void }) {
  const [pendingDelete, setPendingDelete] = useState('');
  const [preview, setPreview] = useState(false);
  const [message, setMessage] = useState('');
  const move = <T,>(items: T[], index: number, delta: number) => {
    const copy = [...items], target = index + delta;
    if (target < 0 || target >= copy.length) return copy;
    [copy[index], copy[target]] = [copy[target], copy[index]];
    return copy;
  };
  const updateSection = (id: string, patch: Partial<Section>) => onChange(sections.map(s => s.id === id ? { ...s, ...patch } : s));
  const updateGroup = (s: Section, id: string, patch: Partial<Group>) => updateSection(s.id, { groups: s.groups.map(g => g.id === id ? { ...g, ...patch } : g) });
  const remove = (key: string, action: () => void) => pendingDelete === key ? <span className="ea-builder-actions"><button type="button" onClick={() => { action(); setPendingDelete(''); }}>Ya, hapus</button><button type="button" onClick={() => setPendingDelete('')}>Batal</button></span> :
    <button type="button" onClick={() => setPendingDelete(key)}>Hapus</button>;
  return <div className="ea-builder">
    <div className="ea-builder-heading"><div><h2>Komponen RKAT</h2><p>Susun komponen, subtemplate, dan kolom yang diisi unit.</p></div>
      <div className="ea-actions"><button type="button" onClick={() => setPreview(!preview)}>{preview ? 'Tutup preview' : 'Preview formulir'}</button>
        {!published && <button type="button" className="ea-primary" onClick={() => onChange([...sections, { id: uid(), title: 'Komponen baru', groups: [] }])}>+ Komponen</button>}</div></div>
    {preview && <form className="ea-panel" onSubmit={e => { e.preventDefault(); setMessage('Isian preview valid.'); }}>
      <h3>Preview untuk unit</h3><p>Isian preview tidak disimpan.</p>
      {sections.map(s => <div key={s.id}><h3>{s.title}</h3>{s.groups.map(g => <div key={g.id}><p>{g.title}</p><div className="ea-fields">{g.fields.map(f => <TemplateField key={f.id} field={f} />)}</div></div>)}</div>)}
      <button type="submit">Uji kelengkapan</button><span role="status">{message}</span>
    </form>}
    {sections.map((s, si) => <details className="ea-panel ea-disclosure ea-builder-section" key={s.id}>
      <summary>{s.title || 'Komponen tanpa nama'} <small>{s.groups.length} subtemplate · {s.groups.reduce((n, g) => n + g.fields.length, 0)} kolom</small></summary>
      {!published && <div className="ea-fields">
        <label>Nama komponen<input value={s.title} onChange={e => updateSection(s.id, { title: e.target.value })} /></label>
        <label>Tujuan<textarea rows={2} value={s.desc ?? ''} onChange={e => updateSection(s.id, { desc: e.target.value })} /></label>
        <label>Petunjuk unit<textarea rows={2} value={s.guide ?? ''} onChange={e => updateSection(s.id, { guide: e.target.value })} /></label>
        <div className="ea-builder-actions"><button type="button" disabled={!si} onClick={() => onChange(move(sections, si, -1))}>↑</button>
          <button type="button" disabled={si === sections.length - 1} onClick={() => onChange(move(sections, si, 1))}>↓</button>
          {remove(s.id, () => onChange(sections.filter(item => item.id !== s.id)))}</div>
      </div>}
      {s.guide && published && <p>{s.guide}</p>}
      {s.groups.map((g, gi) => <section className="ea-builder-group" key={g.id}>
        {published ? <h3>{g.title}</h3> : <div className="ea-fields">
          <label>Nama subtemplate<input value={g.title} onChange={e => updateGroup(s, g.id, { title: e.target.value })} /></label>
          <label>Petunjuk<input value={g.desc ?? ''} onChange={e => updateGroup(s, g.id, { desc: e.target.value })} /></label>
          <label>Cara pengisian<select value={g.repeat === false ? 'single' : 'repeat'} onChange={e => updateGroup(s, g.id, { repeat: e.target.value === 'repeat' })}><option value="single">Satu isian</option><option value="repeat">Beberapa baris</option></select></label>
          <div className="ea-builder-actions"><button type="button" disabled={!gi} onClick={() => updateSection(s.id, { groups: move(s.groups, gi, -1) })}>↑</button><button type="button" disabled={gi === s.groups.length - 1} onClick={() => updateSection(s.id, { groups: move(s.groups, gi, 1) })}>↓</button>
            {remove(g.id, () => updateSection(s.id, { groups: s.groups.filter(item => item.id !== g.id) }))}</div>
        </div>}
        {g.fields.map((f, fi) => <details className="ea-builder-field" key={f.id}><summary>{f.label || 'Kolom baru'} <small>{types.find(t => t[0] === f.type)?.[1]} {f.required !== false ? '· Wajib' : '· Opsional'}</small></summary>
          {published ? <p>{f.hint}</p> : <div className="ea-fields">
            <label>Nama kolom<input value={f.label} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, label: e.target.value } : item) })} /></label>
            <label>Tipe<select value={f.type} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, type: e.target.value as Field['type'] } : item) })}>{types.map(([type, name]) => <option key={type} value={type}>{name}</option>)}</select></label>
            {(['integer', 'number', 'currency', 'percent'] as string[]).includes(f.type) && <>{(['unit', 'min', 'max'] as const).map(key => <label key={key}>{key === 'unit' ? 'Satuan' : key === 'min' ? 'Minimum' : 'Maksimum'}<input type={key === 'unit' ? 'text' : 'number'} value={f[key] ?? ''} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, [key]: e.target.value } : item) })} /></label>)}</>}
            {f.type === 'select' && <label>Pilihan (satu per baris)<textarea value={(f.options ?? []).join('\n')} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, options: e.target.value.split('\n') } : item) })} /></label>}
            <label>Petunjuk<input value={f.hint ?? ''} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, hint: e.target.value } : item) })} /></label>
            <label>Wajib diisi<select value={f.required === false ? 'no' : 'yes'} onChange={e => updateGroup(s, g.id, { fields: g.fields.map(item => item.id === f.id ? { ...item, required: e.target.value === 'yes' } : item) })}><option value="yes">Ya</option><option value="no">Tidak</option></select></label>
            <div className="ea-builder-actions"><button type="button" disabled={!fi} onClick={() => updateGroup(s, g.id, { fields: move(g.fields, fi, -1) })}>↑</button><button type="button" disabled={fi === g.fields.length - 1} onClick={() => updateGroup(s, g.id, { fields: move(g.fields, fi, 1) })}>↓</button>
              {remove(f.id, () => updateGroup(s, g.id, { fields: g.fields.filter(item => item.id !== f.id) }))}</div>
          </div>}
        </details>)}
        {!published && <button type="button" onClick={() => updateGroup(s, g.id, { fields: [...g.fields, { id: uid(), label: 'Kolom baru', type: 'text', required: true }] })}>+ Kolom input</button>}
      </section>)}
      {!published && <button type="button" onClick={() => updateSection(s.id, { groups: [...s.groups, { id: uid(), title: 'Subtemplate baru', repeat: true, fields: [] }] })}>+ Subtemplate</button>}
    </details>)}
  </div>;
}
