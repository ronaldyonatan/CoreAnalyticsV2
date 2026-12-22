import { coreConfirm } from '../components/coreDialog';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { StudioManagementContext } from './StudioManagementContext';
import { grantValues, grantsFromPolicies, policiesFromGrants, rowDraftRequest, rowPolicyStateRequest, validateDraft } from './rowAccessDraft';
import type { RowAccessDraft, RowPolicy } from './rowAccessDraft';
import './dataset-row-access.css';
import RowAccessPrincipalPicker from './RowAccessPrincipalPicker';
import RowAccessValuePicker, { rowAccessPreview } from './RowAccessValuePicker';
import type { DatasetColumn } from './RowAccessValuePicker';

type Rule = RowPolicy & { key: number };
function message(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'ROW_ACCESS_DRAFTS_DISABLED') return 'Penyimpanan policy belum diaktifkan. Anda dapat mencoba susunan policy di halaman ini; perubahan belum dapat disimpan.';
  if (/OWNER_REQUIRED|FORBIDDEN|DENIED/.test(code)) return 'Anda belum memiliki izin mengelola policy dataset ini. Perubahan tidak dapat disimpan.';
  if (code === 'ROW_ACCESS_VERSION_CONFLICT') return 'Draft sudah berubah. Salin perubahan Anda lalu muat ulang versi terbaru.';
  if (code === 'ROW_ACCESS_NOT_ENABLED') return 'Backend belum dijalankan dalam mode filter trial.';
  return 'Policy tersimpan belum dapat dimuat. Anda dapat mencoba editor, tetapi perubahan belum dapat disimpan sampai layanan tersedia.';
}

export default function DatasetRowAccess({ datasetId, stored = false, nativeUrl, onDirtyChange }: {
  datasetId: string; stored?: boolean; nativeUrl?: string; onDirtyChange?: (dirty: boolean) => void;
}) {
  const management = useContext(StudioManagementContext);
  const native = Boolean(nativeUrl);
  const [columns, setColumns] = useState<DatasetColumn[]>([]);
  const [schemaError, setSchemaError] = useState('');
  useEffect(() => {
    const current = new AbortController(); setColumns([]); setSchemaError('');
    rowAccessPreview(datasetId, 1, current.signal, nativeUrl).then(preview => {
      if (!current.signal.aborted) setColumns(preview.columns.filter(item => /^(?:n?varchar|n?text|character varying|string|large_string)(?:$|\b|\()/i.test(item.type)));
    }).catch(() => { if (!current.signal.aborted) setSchemaError('Schema dataset belum dapat dimuat. Pastikan dataset tersedia pada tab Data.'); });
    return () => current.abort();
  }, [datasetId, nativeUrl]);
  const [active, setActive] = useState(false);
  const [enforcementReady, setEnforcementReady] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [column, setColumn] = useState('');
  const [rules, setRules] = useState<Rule[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const [search, setSearch] = useState('');
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const dirtyCallback = useRef(onDirtyChange);
  useEffect(() => { dirtyCallback.current = onDirtyChange; }, [onDirtyChange]);
  useEffect(() => { dirtyCallback.current?.(dirty); }, [dirty]);
  useEffect(() => () => { controller.current?.abort(); dirtyCallback.current?.(false); }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const load = useCallback(async () => {
    controller.current?.abort();
    const current = new AbortController(); controller.current = current;
    setBusy(true); setError(''); setNotice('');
    // A failed reload must not retain permission to save a stale form.
    setVersion(null);
    try {
      const draft = await rowDraftRequest<RowAccessDraft>(datasetId, current.signal, undefined, native);
      if (current.signal.aborted) return;
      if (draft.dataset_id.toLowerCase() !== datasetId.toLowerCase() || typeof draft.active !== 'boolean' || !Number.isSafeInteger(draft.version) || draft.version < 0 || typeof draft.column !== 'string' || !Array.isArray(draft.grants)) throw Error();
      draft.grants.forEach(grant => {
        if (!['USER', 'GROUP'].includes(grant.principal_type) || typeof grant.principal_id !== 'string' || !Array.isArray(grant.values) || grant.values.some(value => typeof value !== 'string')) throw Error();
      });
      const next = policiesFromGrants(draft.grants).map(policy => ({ ...policy, key: sequence.current++ }));
      setActive(draft.active); setEnforcementReady(draft.enforcement_ready === true); setVersion(draft.version); setColumn(draft.column); setRules(next); setDirty(false);
    } catch (failure) { if (!current.signal.aborted) setError(message(failure)); }
    finally { if (!current.signal.aborted) setBusy(false); }
  }, [datasetId, native]);
  useEffect(() => { void load(); return () => controller.current?.abort(); }, [load]);
  function changed() { setDirty(true); setNotice(''); }
  function change(key: number, patch: Partial<Rule>) { setRules(items => items.map(item => item.key === key ? { ...item, ...patch } : item)); changed(); }
  async function save() {
    if (version === null || busy || active) return;
    if (!columns.some(item => item.name === column)) { setError('Pilih kolom teks yang tersedia pada dataset.'); return; }
    if (rules.some(rule => !rule.recipients.length || !grantValues(rule.text).length)) { setError('Setiap policy memerlukan minimal satu nilai dan satu user/group penerima.'); return; }
    const grants = grantsFromPolicies(rules);
    const invalid = validateDraft(column, grants);
    if (invalid) { setError(invalid); return; }
    const current = new AbortController(); controller.current = current;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await rowDraftRequest<{ version: number; active: false }>(datasetId, current.signal, { column, grants, expected_version: version }, native);
      if (current.signal.aborted) return;
      if (result.active !== false || !Number.isSafeInteger(result.version) || result.version <= version) throw Error();
      setVersion(result.version); setDirty(false); setNotice('Draft tersimpan. Pembatasan baris belum diaktifkan.');
    } catch (failure) { if (!current.signal.aborted) setError(message(failure)); }
    finally { if (!current.signal.aborted) setBusy(false); }
  }
  async function toggleActive() {
    if (busy || dirty || version === null || version < 1 || !enforcementReady) return;
    const current = new AbortController(); controller.current = current;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await rowPolicyStateRequest(datasetId, current.signal, !active, version, native);
      if (current.signal.aborted) return;
      if (result.dataset_id.toLowerCase() !== datasetId.toLowerCase() || result.active !== !active || result.version !== version + 1) throw Error();
      setVersion(result.version); setActive(result.active);
      setNotice(result.active ? 'Filter data aktif. Buka ulang tab Data atau chart menggunakan user penerima untuk menguji.' : 'Filter data dinonaktifkan. Policy dapat diedit kembali.');
    } catch (failure) { if (!current.signal.aborted) setError(message(failure)); }
    finally { if (!current.signal.aborted) setBusy(false); }
  }
  const shown = rules.filter(rule => `${rule.recipients.map(recipient => `${recipient.type} ${recipient.id}`).join(' ')} ${rule.text}`.toLowerCase().includes(search.toLowerCase()));
  return <section className="dataset-row-access dataset-pdp dataset-pdp-compact" aria-label="Pengaturan Data Access">
    <div className="dataset-pdp-compact-toolbar">
      <input aria-label="Cari policy" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari policy / nilai…"/>
      <label className="dataset-pdp-compact-column">Kolom<select aria-label="Kolom dataset" value={column} disabled={busy || active || !columns.length} onChange={async event => { const nextColumn = event.currentTarget.value; if (rules.some(rule => rule.text) && !await coreConfirm('Ganti kolom dan hapus pilihan nilai sebelumnya?')) return; setColumn(nextColumn); setRules(items => items.map(item => ({ ...item, text: '' }))); changed(); }}><option value="">Pilih kolom teks…</option>{column && !columns.some(item => item.name === column) && <option value={column} disabled>{column} (tidak tersedia)</option>}{columns.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
      <span className="dataset-pdp-inactive">{active ? '● Filter aktif' : '○ Filter belum aktif'} · {rules.length} policy</span>
      <button type="button" className="datasets-action" disabled={busy || active || rules.length >= 1000} onClick={() => { const key = sequence.current++; setRules(items => [...items, { key, recipients: [], text: '' }]); setSearch(''); changed(); }}>+ Policy</button>
      <button type="button" className="datasets-action dataset-pdp-save" disabled={busy || active || !dirty || version === null} onClick={() => void save()}>Simpan policy</button>
      <button type="button" className="datasets-action" disabled={busy || dirty || version === null || version < 1 || !enforcementReady || (!active && rules.length === 0)} title={dirty ? 'Simpan policy sebelum mengaktifkan filter' : !enforcementReady ? 'Mode filter belum dijalankan di backend' : undefined} onClick={() => void toggleActive()}>{active ? 'Nonaktifkan filter' : 'Aktifkan filter'}</button>
      <button type="button" className="datasets-action" disabled={busy} aria-label="Muat ulang policy" onClick={async () => { if (!dirty || await coreConfirm('Buang perubahan draft yang belum disimpan dan muat ulang?')) void load(); }}>↻</button>
    </div>
    {error && <p className="dataset-pdp-message" role="alert">{error}</p>}{notice && <p className="dataset-pdp-message" role="status">{notice}</p>}
    {schemaError && <p role="alert">{schemaError}</p>}
    {busy && <p role="status">Memproses policy…</p>}
    <div className="dataset-pdp-table-scroll"><table className="dataset-pdp-table"><caption className="dataset-pdp-sr-only">Row policies dataset: nilai yang diizinkan dan penerimanya</caption><thead><tr><th scope="col">Policy</th><th scope="col">Nilai {column}</th><th scope="col">User / Group</th><th scope="col">Tindakan</th></tr></thead><tbody>
      {shown.map(rule => <tr key={rule.key}>
        <td>{grantValues(rule.text).length} nilai · {rule.recipients.length} penerima</td>
        <td><RowAccessValuePicker compact disabled={busy || active} key={`${datasetId}:${column}:${rule.key}`} datasetId={datasetId} column={column} stored={stored} nativeUrl={nativeUrl} text={rule.text} onChange={text => change(rule.key, { text })}/></td>
        <td><RowAccessPrincipalPicker compact disabled={busy || active} key={`${datasetId}:${rule.key}`} datasetId={datasetId} native={native} recipients={rule.recipients} onChange={recipients => change(rule.key, { recipients })}/></td>
        <td><button type="button" className="datasets-action" disabled={busy || active} aria-label={`Hapus policy ${rule.key + 1}`} onClick={() => { setRules(items => items.filter(item => item.key !== rule.key)); changed(); }}>Hapus</button></td>
      </tr>)}
      {!shown.length && <tr><td colSpan={4} className="dataset-pdp-empty">{rules.length ? 'Policy tidak ditemukan.' : version === null ? 'Policy tersimpan belum dapat ditampilkan.' : 'Belum ada policy. Klik + Policy untuk menambahkan.'}</td></tr>}
    </tbody></table></div>
    <div className="dataset-pdp-compact-meta">
      <span role="status">{dirty ? 'Perubahan belum disimpan' : version === null ? 'Penyimpanan belum tersedia' : `Versi ${version}`}{active ? ' · Nonaktifkan filter untuk mengedit.' : ' · Simpan policy, lalu aktifkan filter.'}</span>
      <details><summary>Panduan &amp; kelola</summary><div className="dataset-pdp-help">
        <p>{native
          ? 'Penerima perlu akses ke dataset dan koneksi serta policy aktif. Pipeline memakai aturan akses pengguna yang menjalankannya. Hasil dari sumber dengan filter aktif bersifat pribadi dan aksesnya diperiksa ulang saat dibuka.'
          : 'Sharing dataset tetap diperlukan. Nilai policy user dan group digabung menjadi filter data. User tanpa policy yang cocok melihat seluruh data. Filter dari layar tetap berlaku.'}</p>
        <p>Pilih kolom teks, nilai dari dataset, lalu nama user atau group. Kapitalisasi dan spasi nilai dipertahankan.</p>
        {!enforcementReady && <p>Mode filter belum dijalankan di backend trial.</p>}
        <div className="dataset-pdp-actions">{management.onGroups && <button type="button" className="datasets-action" onClick={management.onGroups}>Kelola group</button>}{management.onUsers && <button type="button" className="datasets-action" onClick={management.onUsers}>Kelola anggota user/group</button>}</div>
      </div></details>
    </div>
  </section>;
}
