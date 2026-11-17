import { useEffect, useRef, useState } from 'react';
import type { CatalogDataset } from './datasetCatalog';
import './parquet-storage-delete.css';
import './dataset-catalog-archive.css';

export default function DatasetCatalogArchive({ dataset, onArchived }: {dataset: CatalogDataset; onArchived: () => Promise<void>}) {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(true);
  const [permissionError, setPermissionError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  const url = `/voice-api/api/studio/datasets/${encodeURIComponent(dataset.dataset_id)}/archive`;
  useEffect(() => {
    const controller = new AbortController();
    setAllowed(false);
    setChecking(true);
    setPermissionError('');
    fetch(url, {credentials: 'include', cache: 'no-store', signal: controller.signal})
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (response.status === 404) throw Error('Fitur hapus belum dimuat oleh backend. Restart backend, lalu klik Periksa lagi.');
        if (response.status === 401) throw Error('Sesi berakhir. Silakan login kembali.');
        if (response.status === 403 && result?.code === 'OBJECT_ACCESS_DENIED') throw Error('Hanya pemilik dataset yang dapat menghapus dari daftar.');
        if (!response.ok || result?.success !== true || result.data?.allowed !== true) throw Error(`Izin hapus belum dapat diperiksa (${result?.code || `HTTP_${response.status}`}).`);
        return result;
      })
      .then(() => { if (!controller.signal.aborted) setAllowed(true); })
      .catch(error => { if (!controller.signal.aborted) setPermissionError(error instanceof Error ? error.message : 'Backend belum dapat dihubungi.'); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [url, attempt]);
  async function archive() {
    if (busy || !allowed || !open || confirmation !== 'DELETE') return;
    setBusy(true); setError('');
    try {
      const cookie = document.cookie.split('; ').find(item => item.startsWith('core_csrf='));
      const response = await fetch(url, {method: 'POST', credentials: 'include', headers: {'Content-Type': 'application/json', 'X-CSRF-Token': cookie ? decodeURIComponent(cookie.slice(10)) : ''}, body: JSON.stringify({confirmation: 'ARCHIVE'})});
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) throw Error(result?.code || 'DATASET_ARCHIVE_UNAVAILABLE');
      setOpen(false); setConfirmation('');
      await onArchived();
    } catch (error) {
      setError(error instanceof Error && error.message === 'OBJECT_ACCESS_DENIED' ? 'Hanya pemilik dataset yang dapat menghapusnya dari daftar.' : 'Daftar belum dapat diperbarui. Muat ulang halaman dan coba lagi.');
    } finally { setBusy(false); }
  }
  return <><button type="button" className="datasets-action" disabled={!allowed || busy} title={allowed ? 'Hapus entri dari katalog; data sumber tetap ada' : permissionError || 'Memeriksa izin pemilik…'} onClick={() => { setConfirmation(''); setError(''); setOpen(true); }}>{busy ? 'Menghapus dari daftar…' : checking ? 'Memeriksa izin…' : 'Hapus dari daftar'}</button>{permissionError && <p role="status" className="datasets-source-error">{permissionError} <button type="button" className="datasets-action" disabled={checking} onClick={() => setAttempt(value => value + 1)}>Periksa lagi</button></p>}{error && !open && <p role="alert" className="datasets-source-error">{error}</p>}
    <dialog ref={dialog} className="ca-storage-delete-dialog dataset-catalog-archive-dialog" aria-labelledby="dataset-archive-title" aria-describedby="dataset-archive-description" onCancel={event => { if (busy) event.preventDefault(); else setOpen(false); }} onClose={() => { setOpen(false); setConfirmation(''); }}>
      <form onSubmit={event => { event.preventDefault(); void archive(); }}>
        <h3 id="dataset-archive-title">Hapus dari daftar dataset?</h3>
        <p><strong>{dataset.dataset_name}</strong></p>
        <p id="dataset-archive-description">Dataset akan dihapus dari daftar untuk semua pengguna. Data sumber, file tersimpan, chart, dan riwayat tetap ada.</p>
        <label htmlFor="dataset-archive-confirm">Ketik <strong>DELETE</strong> untuk konfirmasi.</label>
        <input id="dataset-archive-confirm" autoFocus autoComplete="off" spellCheck={false} value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} placeholder="DELETE" />
        {error && <p role="alert" className="ca-storage-delete-warning">{error}</p>}
        <div className="ca-storage-delete-actions"><button type="button" disabled={busy} onClick={() => setOpen(false)}>Batal</button><button type="submit" className="ca-storage-delete-danger" disabled={busy || !allowed || confirmation !== 'DELETE'}>{busy ? 'Menghapus…' : 'Hapus dari daftar'}</button></div>
      </form>
    </dialog>
  </>;
}
