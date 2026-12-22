import {studioMember} from '../marketing/organizationTransport';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Avatar, ShareIcon } from './OwnershipPicker';
import './ownership-picker.css';
import { dashboardApi, dashboardDesignerPath } from './dashboardPersistence';

type Recipient = {id: string; kind: 'USER' | 'GROUP'; name: string};

export default function DashboardPublication({ id, version, dirty, disabled }: {
  id: string;
  version: number;
  dirty: boolean;
  disabled: boolean;
}) {
  const [published, setPublished] = useState<number | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `${dashboardDesignerPath(true, id)}/publication`;
  useEffect(() => {
    let cancelled = false;
    dashboardApi<{published_version: number | null}>(path)
      .then(result => { if (!cancelled) setPublished(result.published_version); })
      .catch(() => { if (!cancelled) setError('Status publikasi belum dapat dimuat.'); });
    return () => { cancelled = true; };
  }, [path]);

  async function change(publish: boolean) {
    if (published === undefined || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await dashboardApi<{published_version: number | null}>(path, publish ? 'PUT' : 'DELETE', {
        expected_version: version,
        expected_published_version: published,
      });
      setPublished(result.published_version);
    } catch (err) {
      setError(err instanceof Error && err.message === 'DASHBOARD_VERSION_CONFLICT'
        ? 'Versi dashboard atau publikasi telah berubah. Muat ulang katalog.'
        : 'Status publikasi tidak dapat diubah.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="u-dataset-inspector dashboard-publication" aria-label="Publikasi dashboard">
    <h3>Publikasi</h3>
    <p role="status">{published === undefined ? 'Memuat status publikasi…'
      : published === null ? 'Belum diterbitkan' : published !== version ? `Versi ${published} tampil di menu Dashboard. Versi ${version} sudah tersimpan; terbitkan versi terbaru agar perubahan muncul di menu Dashboard.` : `Versi ${published} terbit di folder Dashboards`}</p>
    {error && <p role="alert">{error}</p>}
    <div className="u-dataset-inspector-actions dashboard-publication-actions">
    <button type="button" className="u-dataset-action is-primary" disabled={disabled || busy || dirty || published === undefined || published === version} onClick={() => void change(true)}>
      {published == null ? 'Terbitkan dashboard' : 'Terbitkan versi terbaru'}
    </button>
    {published != null && <button type="button" className="u-dataset-action" disabled={disabled || busy} onClick={() => void change(false)}>Tarik publikasi</button>}
    </div>
  </section>;
}

export function DashboardAccess({ id, disabled }: {id: string; disabled: boolean}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({top:12, left:12});
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const instance = useRef(Symbol('dashboard-access'));
  const [owner] = useState(() => {
    try {
      const member=studioMember();
      if(member)return member;
      const session = JSON.parse(localStorage.getItem('core_authenticated_user') || 'null');
      const name = session?.display_name || session?.username;
      return typeof name === 'string' && name.trim() ? name : '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    function closeOther(event: Event) {
      if ((event as CustomEvent<symbol>).detail !== instance.current) setOpen(false);
    }
    window.addEventListener('coreanalytics:ownership-picker-open', closeOther);
    return () => window.removeEventListener('coreanalytics:ownership-picker-open', closeOther);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    function move() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(310, window.innerWidth - 24);
      const height = Math.min(440, window.innerHeight * .7);
      const below = rect.bottom + 8;
      setPosition({
        top: below + height <= window.innerHeight - 12 ? below : Math.max(12, rect.top - height - 8),
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
      });
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    move();
    popup.current?.focus();
    window.addEventListener('resize', move);
    window.addEventListener('scroll', move, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', move);
      window.removeEventListener('scroll', move, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return <span className="ownership-control native-access-grid">
    <button ref={trigger} type="button" className="ownership-trigger" aria-haspopup="dialog" aria-expanded={open}
      aria-label="Kelola akses dashboard" title={owner ? `${owner} · Kelola akses dashboard` : 'Kelola akses dashboard'}
      disabled={disabled} onClick={() => {
        if (!open) window.dispatchEvent(new CustomEvent('coreanalytics:ownership-picker-open', {detail:instance.current}));
        setOpen(!open);
      }}>
      <span className="ownership-stack">{owner ? <Avatar id={owner} name={owner}/> : <ShareIcon/>}</span>
    </button>
    {open && createPortal(
      <div ref={popup} tabIndex={-1} className="ownership-popover ownership-popover-portal dashboard-access-popup"
        style={position} role="dialog" aria-label="Akses dashboard">
        <div className="ownership-popover-header">
          <strong>Akses dashboard</strong>
          <button type="button" aria-label="Tutup akses dashboard" onClick={() => {setOpen(false); trigger.current?.focus();}}>×</button>
        </div>
        <DashboardAccessContent path={`${dashboardDesignerPath(true, id)}/publication`} disabled={disabled}/>
      </div>, document.body)}
  </span>;
}

function DashboardAccessContent({path, disabled}: {path: string; disabled: boolean}) {
  const [published, setPublished] = useState<boolean>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    dashboardApi<{published_version: number | null}>(path)
      .then(result => { if (!cancelled) setPublished(result.published_version !== null); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [path]);

  if (error) return <p className="ownership-error" role="alert">Status publikasi belum dapat dimuat.</p>;
  if (published === undefined) return <p className="ownership-note" role="status">Memuat akses dashboard…</p>;
  return <DashboardRecipients path={path} published={published} disabled={disabled}/>;
}

function DashboardRecipients({ path, published, disabled }: {path: string; published: boolean; disabled: boolean}) {
  const [shares, setShares] = useState<Recipient[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [kind, setKind] = useState<Recipient['kind']>('USER');
  const [search, setSearch] = useState('');
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const sharesPath = `${path}/shares`;
  useEffect(() => {
    let cancelled = false;
    dashboardApi<Recipient[]>(sharesPath)
      .then(rows => { if (!cancelled) setShares(rows); })
      .catch(() => { if (!cancelled) setMessage('Daftar penerima belum dapat dimuat.'); });
    return () => { cancelled = true; };
  }, [sharesPath]);

  async function findRecipients() {
    setWorking(true);
    setMessage('');
    setRecipients([]);
    try {
      const params = new URLSearchParams({principal_type:kind,search:search.trim()});
      const rows = await dashboardApi<Recipient[]>(`${path}/directory?${params}`);
      setRecipients(rows);
      if (!rows.length) setMessage('Pengguna atau grup tidak ditemukan.');
    } catch {
      setMessage('Pencarian penerima gagal.');
    } finally {
      setWorking(false);
    }
  }

  async function changeRecipient(recipient: Recipient, grant: boolean) {
    setWorking(true);
    setMessage('');
    try {
      await dashboardApi(sharesPath, grant ? 'POST' : 'DELETE', {principal_type:recipient.kind,principal_id:recipient.id});
      setShares(await dashboardApi<Recipient[]>(sharesPath));
    } catch {
      setMessage('Akses penerima belum dapat diperbarui.');
    } finally {
      setWorking(false);
    }
  }

  return <div className="dashboard-publication-sharing-body">
    {!published && <p className="ownership-note">Terbitkan dashboard untuk menambahkan penerima.</p>}
    {shares.length > 0 && <ul>{shares.map(recipient => <li className="u-dataset-inspector-actions dashboard-publication-actions" key={`${recipient.kind}:${recipient.id}`}>
      <span>{recipient.name}</span> <button type="button" className="u-dataset-action is-danger" disabled={disabled || working}
        onClick={() => void changeRecipient(recipient,false)}>Cabut akses</button>
    </li>)}</ul>}
    {published && <>
      <label>Jenis penerima <select value={kind} disabled={working} onChange={event => {
        setKind(event.target.value === 'GROUP' ? 'GROUP' : 'USER'); setRecipients([]);
      }}><option value="USER">Pengguna</option><option value="GROUP">Grup</option></select></label>
      <label>Nama <input value={search} maxLength={100} disabled={working} onChange={event => {
        setSearch(event.target.value); setRecipients([]);
      }} /></label>
      <div className="u-dataset-inspector-actions dashboard-publication-actions">
        <button type="button" className="u-dataset-action" disabled={disabled || working || search.trim().length < 2}
          onClick={() => void findRecipients()}>Cari penerima</button>
      </div>
      {recipients.length > 0 && <ul>{recipients.map(recipient => <li className="u-dataset-inspector-actions dashboard-publication-actions" key={recipient.id}>
        <span>{recipient.name}</span> <button type="button" className="u-dataset-action"
          disabled={disabled || working || shares.some(share => share.id === recipient.id && share.kind === recipient.kind)}
          onClick={() => void changeRecipient(recipient,true)}>Berikan akses lihat</button>
      </li>)}</ul>}
    </>}
    {message && <p role="status">{message}</p>}
  </div>;
}
