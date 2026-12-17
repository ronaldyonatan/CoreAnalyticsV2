import { useEffect, useId, useRef, useState } from 'react';
import './archive-confirmation.css';
import { SqlEditor } from './SqlQueryWorkbench';

const noSources: { schema: string; name: string; type: string }[] = [];
const noSourceColumns: Record<string, string[]> = {};
const noSearch = async () => [];
const noAction = () => {};
import type { CalculatedColumn } from './visualization/chartTypes';

const empty: CalculatedColumn = { name: '', sql: '', type: 'text' };

export default function ChartCalculatedColumns({ columns, sourceColumns, onChange }: {
  columns: CalculatedColumn[];
  sourceColumns: { name: string }[];
  onChange: (columns: CalculatedColumn[], changes?: { previous: string; next: string }) => void;
}) {
  const [editor, setEditor] = useState<{ index: number; value: CalculatedColumn } | null>(null);
  const [error, setError] = useState('');

  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const editing = editor !== null;

  useEffect(() => {
    const element = dialog.current;
    if (!editing || !element) return;
    element.showModal();
    return () => element.close();
  }, [editing]);

  function edit(index: number) {
    setError('');
    setEditor({ index, value: columns[index] ?? { ...empty } });
  }

  function apply() {
    if (!editor) return;
    const value = { ...editor.value, name: editor.value.name.trim(), sql: editor.value.sql.trim() };
    if (!value.name || !value.sql) { setError('Isi nama dan ekspresi SQL.'); return; }
    const occupied = [...sourceColumns, ...columns.filter((_, i) => i !== editor.index)];
    if (occupied.some(column => column.name.toLowerCase() === value.name.toLowerCase())) {
      setError('Nama kolom sudah dipakai.');
      return;
    }
    const next = [...columns];
    next[editor.index] = value;
    const previous = columns[editor.index]?.name;
    onChange(next, previous ? { previous, next: value.name } : undefined);
    setEditor(null);
  }

  return <section className="ca-chart-calculated" aria-label="Kolom SQL kustom">
    {columns.map((column, i) => <div className="ca-chart-calculated-row" key={column.name}>
      <button type="button" onClick={() => edit(i)} title="Edit ekspresi SQL">{column.name}</button>
      <button type="button" aria-label={`Hapus kolom SQL ${column.name}`} onClick={() => {
        onChange(columns.filter((_, index) => index !== i), { previous: column.name, next: '' });
        setEditor(null);
      }}>×</button>
    </div>)}
    <button type="button" className="datasets-action" aria-haspopup="dialog"
      disabled={columns.length >= 8} onClick={() => edit(columns.length)}>+ Kolom SQL</button>
    {editor && <dialog ref={dialog} className="studio-archive-confirmation ca-chart-sql-dialog" aria-labelledby={title}
      onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); }}>
      <h2 id={title}>{editor.index < columns.length ? 'Edit kolom SQL' : 'Kolom SQL baru'}</h2>
      <form onSubmit={event => { event.preventDefault(); event.stopPropagation(); apply(); }}>
      <div className="ca-chart-sql-fields">
      <label>Nama kolom<input maxLength={64} value={editor.value.name}
        onChange={event => setEditor({ ...editor, value: { ...editor.value, name: event.target.value } })}/></label>
      <label>Tipe hasil<select value={editor.value.type}
        onChange={event => setEditor({ ...editor, value: { ...editor.value, type: event.target.value as CalculatedColumn['type'] } })}>
        <option value="text">Teks</option><option value="number">Angka</option>
      </select></label>
      </div>
      <div className="ca-chart-sql-expression"><span>Ekspresi SQL</span>
        <small>Ctrl + Space untuk saran kolom dan SQL · Tab untuk melengkapi</small>
        <SqlEditor value={editor.value.sql} onChange={sql => setEditor(current => current ? { ...current, value: { ...current.value, sql } } : current)}
          onRun={noAction} sources={noSources} sourceColumns={noSourceColumns} columns={sourceColumns.map(column => column.name)}
          searchColumns={noSearch} connectionType="postgres" autofocus={false} onReady={noAction} maxLength={1500} ariaLabel="Ekspresi SQL" />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="studio-archive-confirmation-actions">
        <button type="button" className="u-dataset-action" onClick={() => setEditor(null)}>Batal</button>
        <button type="submit" className="u-dataset-action is-primary">Gunakan kolom</button>
      </div>
      </form>
    </dialog>}
  </section>;
}
