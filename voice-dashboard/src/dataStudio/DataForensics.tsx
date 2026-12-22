import type { KeyDraft } from './DatasetQuality';
import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, Layers, RefreshCw, ShieldAlert } from 'lucide-react';
import DatasetHistoricalValidation from './DatasetHistoricalValidation';
import './data-forensics.css';

export type ForensicDataset = {
  id: string;
  name: string;
  state: string;
  can_configure: boolean;
  can_decide: boolean;
  checked_today: boolean;
  failed_today: boolean;
  latest_check: string | null;
  changes: { added?: number; removed?: number; changed?: number };
};
type Output = { id: string; name: string; pipeline: string; created_at: string };
type Overview = { day: string; dataset_count: number; datasets: ForensicDataset[]; etl_outputs: Output[] | null };
type Filter = 'all' | 'alerts' | 'failures' | 'checked' | 'etl';

export default function DataForensics({ en, onExplore, initialDataset, keyDraft }: { keyDraft?:KeyDraft; en: boolean; initialDataset?:string; onExplore?: (id: string) => void }) {
  const t = (id: string, english: string) => en ? english : id;
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState(initialDataset ?? '');
  const [draft,setDraft]=useState(keyDraft);
  const [query, setQuery] = useState('');
  const reload = () => setRefresh(value => value + 1);
  const hasActiveChecks = overview?.datasets.some(dataset => ['setup_queued','setup_checking','checking'].includes(dataset.state)) ?? false;

  useEffect(() => {
    const abort = new AbortController();
    async function load(silent = false) {
      if (!silent) setLoading(true);
      try {
        const response = await fetch('/voice-api/api/studio/historical-validation/overview', {
          credentials: 'include', cache: 'no-store', signal: abort.signal,
        });
        const result = await response.json();
        if (!response.ok || result.success !== true) throw new Error(result.code);
        if (!abort.signal.aborted) {
          setOverview(result.data);
          setError('');
        }
      } catch (cause) {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'VALIDATION_SERVICE_UNAVAILABLE');
      } finally {
        if (!abort.signal.aborted && !silent) setLoading(false);
      }
    }
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, hasActiveChecks ? 5000 : 60000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [refresh, hasActiveChecks]);

  const datasets = overview?.datasets ?? [];
  const outputs = overview?.etl_outputs ?? [];
  const failed = (dataset: ForensicDataset) => dataset.failed_today || ['error', 'setup_error'].includes(dataset.state);
  const counts = [
    { filter: 'all', label: t('Dataset STORED', 'Stored datasets'), count: overview?.dataset_count, icon: Database },
    { filter: 'etl', label: 'Parquet ETL', count: overview?.etl_outputs?.length, icon: Layers },
    { filter: 'checked', label: t('Diperiksa hari ini', 'Checked today'), count: overview && datasets.filter(dataset => dataset.checked_today).length, icon: CheckCircle2 },
    { filter: 'failures', label: t('Kegagalan', 'Failures'), count: overview && datasets.filter(failed).length, icon: AlertTriangle },
    { filter: 'alerts', label: t('Menunggu keputusan', 'Awaiting review'), count: overview && datasets.filter(dataset => dataset.state === 'pending').length, icon: ShieldAlert },
  ] as const;
  const statuses: Record<string, string> = {
    ready: t('Aktif', 'Active'), pending: t('Perlu ditinjau', 'Review required'),
    checking: t('Sedang diperiksa', 'Checking'), error: t('Pemeriksaan gagal', 'Check failed'),
    setup_error: t('Aktivasi gagal', 'Setup failed'), setup_checking: t('Memeriksa baseline', 'Checking baseline'),
    setup_queued: t('Aktivasi terantre', 'Setup queued'), unconfigured: t('Belum diaktifkan', 'Not configured'),
  };
  const date = (value: string) => new Intl.DateTimeFormat(en ? 'en-GB' : 'id-ID', {
    timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));
  const matches = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase());
  const rows = datasets.filter(dataset => matches(dataset.name) &&
    (filter === 'all' || (filter === 'alerts' && dataset.state === 'pending') ||
      (filter === 'checked' && dataset.checked_today) || (filter === 'failures' && failed(dataset))));
  const selectedDataset = datasets.find(dataset => dataset.id === selected);
  const pending = datasets.filter(dataset => dataset.state === 'pending');
  const failures = datasets.filter(failed);
  const filteredOutputs = outputs.filter(output => matches(output.name + ' ' + output.pipeline));

  return <section className="forensics-page">
    <header className="forensics-heading">
      <div><h1>Data Forensics</h1><p>{t('Validasi data historis sebelum dipublikasikan ke ETL dan chart.', 'Review historical changes before they reach ETL and charts.')}</p></div>
      <div><span>{overview?.day && <time dateTime={overview.day}>{overview.day} · WIB</time>}</span>
        <button className="datasets-action" type="button" onClick={reload}><RefreshCw size={15} /> {t('Muat ulang', 'Refresh')}</button></div>
    </header>
    {error && <p role="alert" className="forensics-alert">{t('Ringkasan belum dapat dimuat.', 'The overview could not be loaded.')} <code>{error}</code></p>}
    {overview && selected && !selectedDataset && !error && <p className="forensics-alert" role="alert">
      {t('Dataset ini tidak lagi tersedia di Data Forensics. Periksa akses atau muat ulang.', 'This dataset is no longer available in Data Forensics. Check access or refresh.')}
    </p>}
    <div className="forensics-metrics">
      {counts.map(({ filter: target, label, count, icon: Icon }) =>
        <button key={target} type="button" aria-pressed={filter === target} onClick={() => { setFilter(target); setSelected(''); setQuery(''); }}
          data-tone={target === 'alerts' && count ? 'review' : target === 'failures' && count ? 'failed' : undefined}>
          <Icon size={18} /><span>{label}</span><strong>{count?.toLocaleString(en ? 'en' : 'id') ?? '—'}</strong>
        </button>)}
    </div>
    {overview && !selectedDataset && <>
      {!!pending.length && <div className="forensics-alert" data-tone="review">
        <ShieldAlert size={20} /> <div><strong>{pending.length} {t('dataset dengan perubahan historis', 'datasets with historical changes')}</strong>
          <p>{t('Perubahan historis tertahan sampai PIC mengambil keputusan.', 'Historical changes remain on hold until the assigned reviewer decides.')}</p></div>
        <button className="datasets-action" type="button" onClick={() => { setFilter('alerts'); setQuery(''); }}>{t('Lihat antrean', 'Review queue')}</button>
      </div>}
      {!!failures.length && <div className="forensics-alert" data-tone="failed">
        <AlertTriangle size={18} /> <span>{t('Ada pemeriksaan gagal hari ini atau kegagalan yang masih aktif.', 'Some checks failed today or remain in error.')}</span>
        <button className="datasets-action" type="button" onClick={() => { setFilter('failures'); setQuery(''); }}>{t('Lihat kegagalan', 'View failures')}</button>
      </div>}
      <section className="forensics-list">
        <div className="forensics-list-heading">
          <h2>{counts.find(item => item.filter === filter)?.label}</h2>
          <input type="search" value={query} onChange={event => setQuery(event.target.value)}
            aria-label={t('Cari aset', 'Search assets')} placeholder={t('Cari aset…', 'Search assets…')} />
        </div>
        {filter === 'etl' ? <>
          <p>{t('Inventaris versi output Parquet yang tersedia melalui katalog ETL. Gate forensik berlaku pada dataset STORED.', 'This inventory lists Parquet output versions available through the ETL catalog. The forensic gate applies to stored datasets.')}</p>
          {overview.etl_outputs === null ? <p role="alert">{t('Inventaris ETL belum dapat dimuat.', 'The ETL inventory could not be loaded.')}</p> :
            filteredOutputs.length ? <div className="forensics-table"><table><thead><tr><th>Parquet</th><th>Pipeline</th><th>{t('Dibuat', 'Created')}</th><th>{t('Aksi', 'Action')}</th></tr></thead>
              <tbody>{filteredOutputs.map(output => <tr key={output.id}><td>{output.name}</td><td>{output.pipeline}</td>
                <td>{output.created_at ? date(output.created_at) : '—'}</td><td>{onExplore && <button className="datasets-action" type="button" onClick={() => onExplore(output.id)}>{t('Jelajahi', 'Explore')}</button>}</td></tr>)}</tbody></table></div>
              : <p>{t('Tidak ada output yang cocok.', 'No matching outputs.')}</p>}
        </> : <>
          <p>{t('Pemeriksaan hari ini menghitung dataset unik yang selesai dibandingkan sejak pukul 00.00 WIB.', 'Checked today counts distinct datasets with a completed comparison since midnight Jakarta time.')}</p>
          {rows.length ? <div className="forensics-table"><table><thead><tr><th>Dataset</th><th>Status</th><th>{t('Pemeriksaan hari ini (WIB)', 'Today’s check (WIB)')}</th><th>{t('Perubahan historis', 'Historical changes')}</th><th>{t('Aksi', 'Action')}</th></tr></thead>
            <tbody>{rows.map(dataset => <tr key={dataset.id}>
              <td><strong>{dataset.name}</strong></td><td><span className="forensics-status" data-state={dataset.state}>{statuses[dataset.state] ?? dataset.state}</span></td>
              <td>{dataset.latest_check ? date(dataset.latest_check) : '—'}{dataset.failed_today && <small>{t('Pernah gagal hari ini', 'Failed today')}</small>}</td>
              <td>{dataset.state === 'pending' ? <>{dataset.changes.added ?? 0} {t('baru', 'added')} · {dataset.changes.changed ?? 0} {t('berubah', 'changed')} · {dataset.changes.removed ?? 0} {t('hilang', 'removed')}</> : '—'}</td>
              <td>{(dataset.state !== 'unconfigured' || dataset.can_configure) && <button className="datasets-action" type="button" onClick={() => setSelected(dataset.id)}>
                {dataset.state === 'pending' && dataset.can_decide ? t('Tinjau', 'Review') : dataset.state === 'unconfigured' ? t('Atur', 'Configure') : t('Lihat detail', 'View details')}
              </button>}</td>
            </tr>)}</tbody></table></div> : <p>{t('Tidak ada dataset pada tampilan ini.', 'No datasets in this view.')}</p>}
        </>}
      </section>
    </>}
    {loading && <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true"/><strong>{t('Memuat ringkasan forensik…', 'Loading forensics overview…')}</strong></div>}
    {selectedDataset && <div className="forensics-detail">
      <header className="forensics-list-heading"><h2>{selectedDataset.name}</h2>
        <button type="button" className="datasets-action" onClick={() => { setDraft(undefined); setSelected(''); reload(); }}>{t('← Ringkasan', '← Overview')}</button></header>
      <DatasetHistoricalValidation key={selectedDataset.id} datasetId={selectedDataset.id} keyDraft={draft?.id===selectedDataset.id?draft:undefined} canConfigure={selectedDataset.can_configure} onChanged={reload} />
    </div>}
  </section>;
}
