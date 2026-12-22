import { coreConfirm } from '../components/coreDialog';
import { useEffect, useState } from 'react';
import { managementCsrfHeaders } from '../management/managementCsrf';
import ArchiveConfirmation from './ArchiveConfirmation';
import { nativeConnectionsBase, nativePipelineOutputsBase } from './datasetCatalog';

type Action = 'UPDATE' | 'ARCHIVE' | 'RESTORE';
type Settings = {
  version: number;
  dataset_name: string;
  description: string;
  archived: boolean;
  history: { version: number; created_at: string; action: Action | 'CREATE' }[];
};
const revisionLabels: Record<Settings['history'][number]['action'], string> = {
  CREATE: 'Dibuat', UPDATE: 'Metadata diperbarui', ARCHIVE: 'Diarsipkan', RESTORE: 'Dipulihkan',
};

async function readSettings(url: string, signal?: AbortSignal): Promise<Settings> {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error(result.code);
  return result.data;
}

async function updateSettings(url: string, action: Action, version: number, fields: object = {}) {
  const response = await fetch(url, {
    method: 'PATCH', credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
    body: JSON.stringify({ action, expected_version: version, ...fields }),
  });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error(result.code);
  return result;
}

function settingsError(err: unknown) {
  const code = err instanceof Error ? err.message : '';
  return code === 'DATASET_VERSION_CONFLICT'
        ? 'Dataset sudah diubah di sesi lain. Muat ulang pengaturan sebelum menyimpan.'
        : code === 'NATIVE_DATASET_USED_BY_CHART'
          ? 'Dataset masih digunakan di Chart Library. Arsipkan chart yang memakainya atau ganti dataset pada chart terlebih dahulu.'
        : code === 'NATIVE_DATASET_ARCHIVE_ACTIVE_RUN'
          ? 'Jeda jadwal refresh dan tunggu run selesai sebelum mengarsipkan dataset.'
        : code === 'NATIVE_DATASET_CONNECTION_ARCHIVED'
          ? 'Pulihkan koneksi sumber sebelum memulihkan dataset ini.'
        : code === 'NATIVE_DATASET_DUPLICATE'
          ? 'Nama dataset sudah digunakan.'
          : 'Pengaturan dataset gagal disimpan.';
}

export function NativeDatasetArchiveButton({ datasetId, name, archived, pipelineOutput = false, onChanged }: {
  datasetId: string;
  name: string;
  archived: boolean;
  pipelineOutput?: boolean;
  onChanged: (action: 'ARCHIVE' | 'RESTORE') => Promise<void>;
}) {
  const url = pipelineOutput
    ? `${nativePipelineOutputsBase}/${encodeURIComponent(datasetId)}/archive`
    : `${nativeConnectionsBase}/datasets/${encodeURIComponent(datasetId)}/settings`;
  const [confirmation, setConfirmation] = useState<{ version?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function apply(action: 'ARCHIVE' | 'RESTORE', expectedVersion?: number) {
    if (pipelineOutput) {
      const response = await fetch(url, {
        method: 'PATCH', credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
        body: JSON.stringify({ action }),
      });
      const result = await response.json();
      if (!response.ok || result.success !== true) throw Error(result.code);
    } else {
      if (expectedVersion === undefined) throw Error('DATASET_VERSION_CONFLICT');
      await updateSettings(url, action, expectedVersion);
    }
    await onChanged(action);
  }

  async function open() {
    setBusy(true);
    setError('');
    try {
      if (pipelineOutput) {
        if (archived) await apply('RESTORE');
        else setConfirmation({});
        return;
      }
      const settings = await readSettings(url);
      if (settings.archived !== archived) throw Error('DATASET_VERSION_CONFLICT');
      if (archived) await apply('RESTORE', settings.version);
      else setConfirmation({ version: settings.version });
    } catch (error) {
      setError(settingsError(error));
    } finally {
      setBusy(false);
    }
  }

  async function archive(expectedVersion?: number) {
    setConfirmation(null);
    setBusy(true);
    try {
      await apply('ARCHIVE', expectedVersion);
    } catch (error) {
      setError(settingsError(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="datasets-action datasets-catalog-archive-action"
      disabled={busy} aria-haspopup={archived ? undefined : 'dialog'} onClick={() => void open()}>
      {archived ? 'Pulihkan dataset' : 'Arsipkan dataset'}
    </button>
    {error && <p className="datasets-catalog-archive-feedback" role="alert">{error}</p>}
    {confirmation && <ArchiveConfirmation objectId={datasetId} kind="dataset" name={name}
      onCancel={() => setConfirmation(null)} onConfirm={() => void archive(confirmation.version)}/>}
  </>;
}

export default function NativeDatasetSettings({ datasetId, onChanged, onDirtyChange, stored = false }: {
  datasetId: string;
  stored?: boolean;
  onChanged: (action: Action) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const url = `${nativeConnectionsBase}/datasets/${encodeURIComponent(datasetId)}/settings`;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dirty = settings !== null && (name !== settings.dataset_name || description !== settings.description);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await readSettings(url, controller.signal);
        if (controller.signal.aborted) return;
        setSettings(data);
        setName(data.dataset_name);
        setDescription(data.description);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error && err.message === 'NATIVE_DATASET_ACCESS_DENIED'
          ? 'Pengaturan dataset tersedia untuk pemilik.'
          : 'Pengaturan dataset gagal dimuat.');
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, url]);

  async function save(action: Action) {
    if (!settings || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await updateSettings(url, action, settings.version,
        action === 'UPDATE' ? { dataset_name: name.trim(), description } : {});
      if (action === 'UPDATE') {
        setName(name.trim());
        setSettings({
          ...settings, version: result.data.version, dataset_name: name.trim(), description,
          history: [{ version: result.data.version, created_at: result.data.updated_at, action }, ...settings.history].slice(0, 20),
        });
        setNotice('Pengaturan dataset disimpan.');
      }
      onDirtyChange(false);
      await onChanged(action);
    } catch (err) {
      setError(settingsError(err));
    } finally {
      setBusy(false);
    }
  }

  return <details className="ca-overview-panel native-dataset-settings">
    <summary>Pengaturan dataset{settings?.archived ? ' · Diarsipkan' : ''}</summary>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {settings ? <>
      {!stored && <form className="datasets-fields-grid" onSubmit={event => { event.preventDefault(); void save('UPDATE'); }}>
        <label>Nama dataset<input value={name} maxLength={150} required disabled={busy || settings.archived} onChange={event => {
          setName(event.target.value);
          onDirtyChange(event.target.value !== settings.dataset_name || description !== settings.description);
        }} /></label>
        <label>Deskripsi<textarea value={description} maxLength={1000} disabled={busy || settings.archived} onChange={event => {
          setDescription(event.target.value);
          onDirtyChange(name !== settings.dataset_name || event.target.value !== settings.description);
        }} /></label>
        {!settings.archived && <button type="submit" className="datasets-action" disabled={busy || !dirty || !name.trim()}>Simpan pengaturan</button>}
      </form>}
      <button type="button" className="datasets-action" disabled={busy || dirty} aria-haspopup={settings.archived ? undefined : 'dialog'} onClick={() => {
        if (settings.archived) void save('RESTORE');
        else setConfirmArchive(true);
      }}>{settings.archived ? 'Pulihkan ke katalog' : 'Arsipkan dataset'}</button>
      {confirmArchive && <ArchiveConfirmation objectId={datasetId} kind="dataset" name={settings.dataset_name}
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() => { setConfirmArchive(false); void save('ARCHIVE'); }}/>}
      <h3>Riwayat versi</h3>
      <ul>{settings.history.map(revision => <li key={revision.version}>
        Versi {revision.version} · {revisionLabels[revision.action]} · <time dateTime={revision.created_at}>{new Date(revision.created_at).toLocaleString('id-ID')}</time>
      </li>)}</ul>
    </> : !error && <p role="status">Memuat pengaturan…</p>}
    {error && <button type="button" className="datasets-action" disabled={busy} onClick={async () => {
      if (dirty && !await coreConfirm('Buang perubahan pada pengaturan dataset?')) return;
      setError('');
      setNotice('');
      setSettings(null);
      onDirtyChange(false);
      setAttempt(value => value + 1);
    }}>Muat ulang pengaturan</button>}
  </details>;
}
