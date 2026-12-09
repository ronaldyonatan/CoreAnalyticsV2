import { useState } from 'react';
import type { ProjectCustomField } from './projectRecords';

type Values = Record<string, string | boolean>;
const types: { id: ProjectCustomField['type']; label: string }[] = [
  { id: 'text', label: 'Teks' }, { id: 'number', label: 'Angka' }, { id: 'date', label: 'Tanggal' },
  { id: 'select', label: 'Pilihan' }, { id: 'checkbox', label: 'Ya / tidak' }, { id: 'url', label: 'Tautan' },
];

export function ProjectCustomFields({ fields, values, onFieldsChange, onValuesChange }: {
  fields: ProjectCustomField[]; values: Values; onFieldsChange: (fields: ProjectCustomField[]) => void; onValuesChange: (values: Values) => void;
}) {
  const [manage, setManage] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<ProjectCustomField['type']>('text');
  const [options, setOptions] = useState('');
  const [error, setError] = useState('');
  const active = fields.filter(field => !field.archived);
  function add() {
    const clean = name.trim();
    const choices = options.split('\n').map(value => value.trim()).filter(Boolean);
    if (!clean) { setError('Isi nama field.'); return; }
    if (fields.some(field => field.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) { setError('Nama field sudah digunakan di proyek ini.'); return; }
    if (type === 'select' && (!choices.length || new Set(choices.map(choice => choice.toLocaleLowerCase())).size !== choices.length)) { setError('Isi pilihan yang unik, satu per baris.'); return; }
    onFieldsChange([...fields, { id: crypto.randomUUID(), name: clean, type, ...(type === 'select' ? { options: choices } : {}) }]);
    setName(''); setOptions(''); setType('text'); setError('');
  }
  return <section className="ea-task-custom-fields" data-task-auxiliary>
    <div className="ea-task-custom-head"><div><h3>Fields <span>{active.length}</span></h3><p>Field proyek tersedia untuk setiap task dan subtask.</p></div>
      <button type="button" className="ea-pm-inline" aria-expanded={manage} onClick={() => setManage(!manage)}>{manage ? 'Tutup pengaturan' : '＋ Atur field proyek'}</button></div>
    {manage && <div className="ea-task-custom-manager">
      <strong>Tambah field untuk proyek</strong>
      <div className="ea-task-custom-builder"><label>Nama<input value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
        <label>Tipe<select value={type} onChange={event => setType(event.target.value as ProjectCustomField['type'])}>{types.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <button type="button" className="ea-primary" onClick={add}>Tambah field</button></div>
      {type === 'select' && <label className="ea-task-custom-options">Pilihan, satu per baris<textarea value={options} rows={3} onChange={event => setOptions(event.target.value)} /></label>}
      {error && <p role="alert">{error}</p>}
      {fields.length > 0 && <div className="ea-task-custom-manage-list">{fields.map(field => <div key={field.id}><span>{field.name} <small>· {types.find(item => item.id === field.type)?.label}{field.archived ? ' · Diarsipkan' : ''}</small></span><button type="button" onClick={() => onFieldsChange(fields.map(item => item.id === field.id ? { ...item, archived: !item.archived } : item))}>{field.archived ? 'Aktifkan' : 'Arsipkan'}</button></div>)}</div>}
      <small>Field disimpan untuk proyek ini. Mengarsipkan field tidak menghapus nilai yang sudah diisi.</small>
    </div>}
    {active.length ? <div className="ea-task-custom-list">{active.map(field => {
      const current = values[field.id];
      const change = (value: string | boolean) => onValuesChange({ ...values, [field.id]: value });
      return <label key={field.id}><span>{field.name} <small>{types.find(item => item.id === field.type)?.label}</small></span>
        {field.type === 'checkbox' ? <input type="checkbox" checked={current === true} onChange={event => change(event.target.checked)} /> :
          field.type === 'select' ? <select value={typeof current === 'string' ? current : ''} onChange={event => change(event.target.value)}><option value="">Belum diisi</option>{(field.options ?? []).map(option => <option key={option}>{option}</option>)}</select> :
            <input type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : field.type === 'url' ? 'url' : 'text'} step={field.type === 'number' ? 'any' : undefined} maxLength={field.type === 'text' || field.type === 'url' ? 1000 : undefined} value={typeof current === 'string' ? current : ''} onChange={event => change(event.target.value)} placeholder={field.type === 'date' ? undefined : 'Belum diisi'} />}</label>;
    })}</div> : <p className="ea-project-empty">Belum ada field khusus untuk proyek ini.</p>}
  </section>;
}
