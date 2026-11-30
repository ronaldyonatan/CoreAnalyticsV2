import { useEffect, useState } from 'react';
import RowAccessPickerDialog from './RowAccessPickerDialog';
import type { RowRecipient } from './rowAccessDraft';
import { rowPolicyPath } from './rowAccessDraft';

type Kind = 'USER' | 'GROUP';
type Principal = { id: string; kind: Kind; name: string; detail: string };
const principalKey = (kind: Kind, id: string) => `${kind}:${id.toLowerCase()}`;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('') || '?';
function color(id: string) { let hash = 0; for (const char of id) hash = (hash * 33 + char.charCodeAt(0)) >>> 0; return `hsl(${hash % 360} 48% 37%)`; }
export default function RowAccessPrincipalPicker({ datasetId, recipients, onChange, compact = false, disabled = false, native = false }: {
  datasetId: string; recipients: RowRecipient[]; onChange: (recipients: RowRecipient[]) => void; compact?: boolean; disabled?: boolean;
  native?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Principal[]>([]);
  const [known, setKnown] = useState<Record<string, Principal>>({});
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const current = new AbortController(); setBusy(true); setError('');
    const timer = window.setTimeout(async () => {
      try {
        const results = await Promise.allSettled((['USER', 'GROUP'] as const).map(async type => {
          const params = new URLSearchParams({ search, principal_type: type, page: String(page) });
          if (!native && type === 'USER') params.set('scope', 'dataset_shared');
          const base = native ? rowPolicyPath(datasetId, true) : `/voice-api/api/studio/object-access/DATASET/${encodeURIComponent(datasetId)}`;
          const response = await fetch(`${base}/directory?${params}`, { credentials: 'include', cache: 'no-store', signal: current.signal });
          const result = await response.json();
          if (!response.ok || result.success !== true || !Array.isArray(result.data)) throw Error(type);
          return result.data.map((item: { user_id?: string; group_id?: string; display_name?: string; username?: string; group_code?: string }) => ({
            id: String(item.user_id || item.group_id), kind: type,
            name: item.display_name || item.username || item.group_code || 'Tanpa nama',
            detail: type === 'GROUP' ? 'Group' : item.username || 'User',
          })) as Principal[];
        }));
        if (current.signal.aborted) return;
        const next: Principal[] = []; let hasMore = false; const failed: string[] = [];
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') { next.push(...result.value); hasMore ||= result.value.length === 30; }
          else failed.push(index === 0 ? 'user' : 'group');
        });
        if (failed.length) setError(`Daftar ${failed.join(' dan ')} belum dapat dimuat. Coba cari ulang; hanya owner dataset dapat melihat direktori.`);
        setItems(previous => [...new Map((page === 1 ? next : [...previous, ...next]).map(item => [principalKey(item.kind, item.id), item])).values()]);
        setMore(hasMore);
        setKnown(previous => ({ ...previous, ...Object.fromEntries(next.map(item => [principalKey(item.kind, item.id), item])) }));
      } catch { if (!current.signal.aborted) setError('Daftar penerima belum dapat dimuat.'); }
      finally { if (!current.signal.aborted) setBusy(false); }
    }, 250);
    return () => { current.abort(); window.clearTimeout(timer); };
  }, [datasetId, search, page, native]);
  const selectedKeys = new Set(recipients.map(item => principalKey(item.type, item.id)));
  const selected = recipients.map(item => known[principalKey(item.type, item.id)] || { id: item.id, kind: item.type, name: 'Penerima tersimpan', detail: item.type === 'GROUP' ? 'Group' : 'User' });
  function toggle(item: Principal, chosen: boolean) {
    onChange(chosen ? recipients.filter(recipient => principalKey(recipient.type, recipient.id) !== principalKey(item.kind, item.id)) : [...recipients, { type: item.kind, id: item.id }]);
  }
  function entry(item: Principal, chosen: boolean) {
    return <div className="dataset-pdp-person" key={principalKey(item.kind, item.id)}>
      <span className="dataset-pdp-avatar" style={{ backgroundColor: color(item.id) }} aria-hidden="true">{initials(item.name)}</span>
      <span className="dataset-pdp-person-name"><strong>{item.name}</strong><small>{item.detail}</small></span>
      <button type="button" className="datasets-action dataset-pdp-person-action" disabled={busy} aria-label={chosen ? `Hapus penerima ${item.name}` : `Pilih ${item.name}`} aria-pressed={chosen} onClick={() => toggle(item, chosen)}>
        {chosen ? '✓' : <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 14 0v2m4-12v6m-3-3h6"/></svg>}
      </button>
    </div>;
  }
  const picker = <div className="dataset-pdp-people">
    <strong className="dataset-pdp-people-heading">Groups &amp; People</strong>
    <small>{native ? 'Cari user atau group dengan minimal dua karakter. Policy ini memerlukan akses dataset dan koneksi.' : 'Pilih beberapa user dan group sekaligus. User harus sudah mendapat akses dataset.'}</small>
    {!!selected.length && <div className="dataset-pdp-selected" aria-label="Penerima terpilih">{selected.map(item => entry(item, true))}</div>}
    <label><span className="dataset-pdp-sr-only">Cari nama user atau group</span><input type="search" placeholder="Cari nama user atau group…" value={search} onChange={event => { setSearch(event.target.value); setPage(1); setItems([]); }}/></label>
    <div className="dataset-pdp-people-list" aria-label="Daftar user dan group">
      {items.filter(item => !selectedKeys.has(principalKey(item.kind, item.id))).map(item => entry(item, false))}
    </div>
    {busy && <small role="status">Memuat penerima…</small>}{error && <small role="alert">{error}</small>}
    {!busy && !error && !items.length && <small>Tidak ada user/group aktif yang cocok.</small>}
    {more && <button type="button" className="datasets-action" disabled={busy} onClick={() => setPage(previous => previous + 1)}>Muat berikutnya</button>}
  </div>;
  const avatar = selected.length ? <span className="dataset-pdp-avatar-stack">{selected.slice(0, 4).map(item => <span key={principalKey(item.kind, item.id)} className="dataset-pdp-avatar" style={{ backgroundColor: color(item.id) }} title={`${item.name} · ${item.kind === 'GROUP' ? 'Group' : 'User'}`} aria-hidden="true">{item.name === 'Penerima tersimpan' ? (item.kind === 'GROUP' ? 'G' : 'U') : initials(item.name)}</span>)}{selected.length > 4 && <span className="dataset-pdp-avatar-count">+{selected.length - 4}</span>}</span> : <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a7 7 0 0 1 14 0v2m4-12v6m-3-3h6"/></svg>;
  return compact ? <RowAccessPickerDialog iconOnly trigger={avatar} title="Pilih user dan group" summary={selected.length ? selected.map(item => `${item.name} · ${item.kind === 'GROUP' ? 'Group' : 'User'}`).join(', ') : 'Tambah user / group…'} disabled={disabled}>{picker}</RowAccessPickerDialog> : picker;
}
