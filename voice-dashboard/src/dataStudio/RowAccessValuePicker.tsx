import { useEffect, useState } from 'react';
import { grantValues } from './rowAccessDraft';
import RowAccessPickerDialog from './RowAccessPickerDialog';
import { managementCsrfHeaders } from '../management/managementCsrf';

export type DatasetColumn = { name: string; type: string };
export type DatasetPreview = { columns: DatasetColumn[]; preview_columns: DatasetColumn[]; rows: (string | null)[][]; has_more: boolean; truncated_cells?: boolean };
export async function rowAccessPreview(datasetId: string, page: number, signal: AbortSignal, nativeUrl?: string): Promise<DatasetPreview> {
  const response = await fetch(nativeUrl ? `${nativeUrl}/preview` : `/voice-api/api/studio/datasets/${encodeURIComponent(datasetId)}/preview?page=${page}`, {
    credentials: 'include', cache: 'no-store', signal,
    ...(nativeUrl ? {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() }, body: JSON.stringify({ page }),
    } : {}),
  });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error('Data dataset belum dapat dimuat.');
  return result.data;
}

export default function RowAccessValuePicker({ datasetId, column, stored, text, onChange, compact = false, disabled = false, nativeUrl }: {
  datasetId: string; column: string; stored: boolean; text: string; onChange: (text: string) => void; compact?: boolean; disabled?: boolean;
  nativeUrl?: string;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [values, setValues] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = grantValues(text);
  useEffect(() => {
    if (!column) return;
    const controller = new AbortController();
    setBusy(true); setError('');
    const timer = window.setTimeout(async () => {
      try {
        let candidates: (string | null)[], hasMore: boolean;
        if (stored) {
          const preview = await rowAccessPreview(datasetId, page, controller.signal);
          const index = preview.preview_columns.findIndex(item => item.name === column);
          if (index < 0) throw Error('Kolom ini tidak tersedia dalam preview dataset.');
          if (preview.truncated_cells) throw Error('Preview berisi nilai terpotong. Pilihan nilai lengkap belum tersedia untuk dataset ini.');
          candidates = preview.rows.map(row => row[index]); hasMore = preview.has_more;
        } else {
          const base = nativeUrl ?? `/voice-api/api/studio/datasets/${encodeURIComponent(datasetId)}`;
          const response = await fetch(`${base}/filter-values`, {
            method: 'POST', credentials: 'include', cache: 'no-store', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
            body: JSON.stringify({ column, search, offset: (page - 1) * 50, filters: {} }),
          });
          const result = await response.json();
          if (!response.ok || result.success !== true) throw Error('Nilai kolom belum dapat dimuat.');
          candidates = result.data.values; hasMore = result.data.has_more;
        }
        if (controller.signal.aborted) return;
        const valid = candidates.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\n\r\0]/.test(value));
        setValues(previous => [...new Set(page === 1 ? valid : [...previous, ...valid])]); setMore(hasMore);
      } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Nilai belum dapat dimuat.'); }
      finally { if (!controller.signal.aborted) setBusy(false); }
    }, 250);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [datasetId, column, stored, search, page, nativeUrl]);
  const shown = stored ? values.filter(value => value.toLowerCase().includes(search.toLowerCase())) : values;
  const picker = <div className="dataset-pdp-value-picker">
    <label>Cari nilai {column}<input type="search" value={search} disabled={!column} onChange={event => { setSearch(event.target.value); setPage(1); setValues([]); }}/></label>
    {!column && <small>Pilih kolom dataset terlebih dahulu.</small>}
    {selected.map(value => <button type="button" key={value} onClick={() => onChange(selected.filter(item => item !== value).join('\n'))} aria-label={`Hapus nilai ${value}`}>{JSON.stringify(value)} ×</button>)}
    <div className="dataset-pdp-value-options" aria-label="Nilai dari dataset">
      {shown.map(value => <label key={value}><input type="checkbox" checked={selected.includes(value)} disabled={busy} onChange={event => onChange((event.target.checked ? [...selected, value] : selected.filter(item => item !== value)).join('\n'))}/><span>{JSON.stringify(value)}</span></label>)}
    </div>
    {busy && <small role="status">Memuat nilai dataset…</small>}
    {error && <small role="alert">{error}</small>}
    {!busy && !error && column && !shown.length && <small>Tidak ada nilai yang dapat dipilih pada hasil ini.</small>}
    {more && <button type="button" disabled={busy || !!error} onClick={() => setPage(value => value + 1)}>Muat nilai berikutnya</button>}
    {stored && <small>Nilai dari halaman data yang dimuat. Pencarian berlaku pada halaman tersebut; muat berikutnya untuk menjelajah dataset.</small>}
  </div>;
  const summary = selected.length ? `${selected.slice(0, 2).map(value => JSON.stringify(value)).join(', ')}${selected.length > 2 ? ` +${selected.length - 2}` : ''}` : 'Pilih nilai…';
  return compact ? <RowAccessPickerDialog title={`Pilih nilai ${column || 'dataset'}`} summary={summary} disabled={disabled || !column}>{picker}</RowAccessPickerDialog> : picker;
}
