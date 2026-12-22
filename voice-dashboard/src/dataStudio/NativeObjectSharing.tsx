import { coreConfirm } from '../components/coreDialog';
import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import './ownership-picker.css';
import { Avatar, ShareIcon } from './OwnershipPicker';
import { managementCsrfHeaders } from '../management/managementCsrf';
import { nativeConnectionsBase } from './datasetCatalog';
import './dataset-overview.css';
import './ownership-transfer.css';

type Kind = 'USER' | 'GROUP';
type Recipient = { id: string; kind: Kind; name: string };
type Share = Recipient & { access_role: 'VIEWER' | 'EDITOR' };
type Sharing = { owner_user_id?: string; owner_name: string; effective_role: string; can_manage: boolean; can_transfer?: boolean; shares: Share[] };

async function readSharing<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { credentials: 'include', cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error(result.code);
  return result.data;
}

export default function NativeObjectSharing({ kind, id, compact = false, fallbackOwner, objectName, onTransferred, showOwnerName = false, metadataOnly = false }: { kind: 'CONNECTION' | 'DATASET' | 'PIPELINE' | 'DASHBOARD'; id: string; compact?: boolean; fallbackOwner?: string; objectName?: string; onTransferred?: () => void; showOwnerName?: boolean; metadataOnly?: boolean }) {
  const endpoint = `${nativeConnectionsBase}/sharing/${kind}/${encodeURIComponent(id)}`;
  const [open, setOpen] = useState(false);
  const instance = useRef(Symbol('native-ownership-picker'));
  useEffect(() => {
    const close = (event: Event) => { if (compact && (event as CustomEvent<symbol>).detail !== instance.current) setOpen(false); };
    window.addEventListener('coreanalytics:ownership-picker-open', close);
    return () => window.removeEventListener('coreanalytics:ownership-picker-open', close);
  }, [compact]);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({left:12, top:12});
  useEffect(() => {
    if (!compact || showOwnerName || !trigger.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setVisible(true); observer.disconnect(); } }, {rootMargin:'120px'});
    observer.observe(trigger.current); return () => observer.disconnect();
  }, [compact, id, showOwnerName]);
  useEffect(() => {
    if (!compact || !open) return;
    const update = () => { const r=trigger.current?.getBoundingClientRect(); if (!r) return; const w=Math.min(310,window.innerWidth-24); setPosition({left:Math.max(12,Math.min(r.right-w,window.innerWidth-w-12)),top:Math.max(12,Math.min(r.bottom+8,window.innerHeight-Math.min(440,window.innerHeight*.7)-12))}); };
    const outside = (e: PointerEvent) => { if (e.target instanceof Node && !trigger.current?.contains(e.target) && !dialog.current?.contains(e.target)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if(e.key==='Escape'){setOpen(false);trigger.current?.focus();} };
    update(); window.addEventListener('resize',update); window.addEventListener('scroll',update,true); document.addEventListener('pointerdown',outside,true); document.addEventListener('keydown',escape);
    return () => {window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape);};
  }, [compact,open]);
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const [recipientKind, setRecipientKind] = useState<Kind>('USER');
  const [search, setSearch] = useState('');
  const [grantRole, setGrantRole] = useState<'VIEWER' | 'EDITOR'>('VIEWER');
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [searchError, setSearchError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!open && !(compact && (showOwnerName || visible))) return;
    const controller = new AbortController();
    readSharing<Sharing>(endpoint, controller.signal).then(data => {
      if (!controller.signal.aborted) { setSharing(data); setError(''); }
    }).catch(() => {
      if (!controller.signal.aborted) { setSharing(null); setError('Akses objek belum dapat dimuat.'); }
    });
    return () => controller.abort();
  }, [endpoint, open, revision, compact, visible, showOwnerName]);

  const [transferFrom, setTransferFrom] = useState('');
  const [newOwner, setNewOwner] = useState<Recipient | null>(null);
  const [notice, setNotice] = useState('');
  const canTransfer = (kind === 'CONNECTION' || kind === 'DATASET') && sharing?.can_transfer && sharing.owner_user_id;
  const transferring = Boolean(canTransfer && transferFrom === canTransfer);
  function resetPicker(ownerId = '') {
    setTransferFrom(ownerId);
    setNewOwner(null);
    setRecipients([]);
    setRecipientKind('USER');
    setSearch('');
    setSearchError('');
    setNotice('');
  }
  useEffect(() => {
    if (!open) resetPicker();
  }, [open]);
  const canManage = sharing?.can_manage;
  useEffect(() => {
    const refresh = (event: Event) => { const d = (event as CustomEvent<{endpoint: string; source: symbol}>).detail; if (d?.endpoint === endpoint && d.source !== instance.current) setRevision(v => v + 1); };
    window.addEventListener('coreanalytics:native-sharing-changed', refresh);
    return () => window.removeEventListener('coreanalytics:native-sharing-changed', refresh);
  }, [endpoint]);
  useEffect(() => {
    setRecipients([]);
    setSearchError('');
    if (!open || !canManage || newOwner || search.trim().length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ principal_type: recipientKind, search: search.trim() });
      if (transferring) params.set('purpose','transfer');
      readSharing<Recipient[]>(`${endpoint}?${params}`, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        const matches = transferring ? data.filter(r=>r.kind==='USER' && r.id!==transferFrom) : data;
        setRecipients(matches);
        if (transferring && !matches.length) setSearchError('Tidak ada pengguna yang memenuhi syarat untuk pencarian ini.');
      }).catch(() => {
        if (!controller.signal.aborted) setSearchError('Daftar penerima belum dapat dimuat.');
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [canManage, endpoint, open, recipientKind, search, transferring, transferFrom, newOwner]);

  async function change(recipient: Recipient, action: 'SHARE' | 'REVOKE' | 'TRANSFER', accessRole: 'VIEWER' | 'EDITOR' = grantRole) {
    if (busy || !canManage) return;
    if (action === 'TRANSFER' && (!transferring || recipient.kind !== 'USER')) return;
    if (action === 'REVOKE' && !await coreConfirm(`Cabut akses ${recipient.name}?`)) return;
    setError('');
    setBusy(true);
    try {
      const response = await fetch(`/voice-api/api/studio/native-preview/access/${kind}/${encodeURIComponent(id)}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
        body: JSON.stringify({
          action, principal_type: recipient.kind, principal_id: recipient.id,
          ...(action === 'TRANSFER' ? {expected_owner_id:transferFrom} : {}),
          ...(action === 'SHARE' ? { access_role: accessRole } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok || result.success !== true) throw Error(result.code);
      if (action === 'TRANSFER') {
        resetPicker();
        setNotice('Ownership berhasil dialihkan ke ' + recipient.name + '.');
        setSharing(null);
        setRevision(v=>v+1);
        onTransferred?.();
      } else {
        setSharing(await readSharing<Sharing>(endpoint));
      }
      window.dispatchEvent(new CustomEvent('coreanalytics:native-sharing-changed', {detail:{endpoint,source:instance.current}}));
    } catch {
      if (action === 'TRANSFER') {
        resetPicker();
        setRevision(v=>v+1);
        onTransferred?.();
        setNotice('Transfer belum terkonfirmasi. Periksa pemilik dan izin penerima sebelum mencoba lagi.');
      } else setError('Akses belum dapat diperbarui. Muat ulang daftar akses.');
    } finally {
      setBusy(false);
    }
  }

  const content = <div className="native-ownership-content">
    {objectName && <strong className="connection-access-name">{objectName}</strong>}
    {error && <p className="ownership-error" role="alert">{error} <button type="button" disabled={busy} onClick={() => {setError(''); setRevision(value => value + 1);}}>Muat ulang</button></p>}
    {sharing ? <>
      <div className="ownership-entry"><Avatar id={sharing.owner_user_id || sharing.owner_name || 'owner'} name={sharing.owner_name || 'Owner'}/><span className="ownership-person"><strong>{sharing.owner_name || '—'}</strong><small>Primary owner</small></span><span className="ownership-role">OWNER</span></div>
      <div className="ownership-label">YOUR ACCESS · {sharing.effective_role}</div>
      {notice && <p className="ownership-note" role="status">{notice}</p>}
      {transferring ? <div className="owner-transfer" aria-busy={busy}>
        <div className="ownership-label">TRANSFER OWNERSHIP</div>
        {newOwner ? <>
          <div className="ownership-entry">
            <Avatar id={newOwner.id} name={newOwner.name}/>
            <span className="ownership-person"><strong>{newOwner.name}</strong><small>Pemilik baru</small></span>
          </div>
          <p>Alihkan <strong>{objectName}</strong> dari <strong>{sharing.owner_name}</strong> ke <strong>{newOwner.name}</strong>?</p>
          <p className="ownership-note">Pemilik lama kehilangan hak Owner. Izin lain tetap berlaku.</p>
          <p className="ownership-note">{kind === 'CONNECTION'
            ? 'Dataset terkait tetap pada pemiliknya. Periksa jadwal refresh jika pemilik dataset dan koneksi berbeda.'
            : 'Koneksi sumber tidak ikut berpindah. Pemilik baru mungkin belum bisa menjalankan refresh jika tidak memiliki koneksi tersebut.'}</p>
        </> : <>
          <p className="ownership-note">Pilih pengguna aktif dengan akses menu {kind === 'CONNECTION' ? 'Connections' : 'Datasets'}.{kind === 'DATASET' && !metadataOnly && ' Untuk dataset Direct, penerima juga harus punya akses ke koneksi sumber.'}</p>
          <input autoFocus type="search" className="ownership-search" aria-label="Cari pemilik baru" placeholder="Nama atau username (min. 2 karakter)" maxLength={100}
            value={search} onChange={event=>{setRecipients([]); setSearchError(''); setSearch(event.target.value);}}/>
          {searchError && <p role="status" className="ownership-note">{searchError}</p>}
          <div className="ownership-people">{recipients.map(user=>
            <button key={user.id} type="button" className="owner-transfer-user" onClick={()=>setNewOwner(user)}>
              <Avatar id={user.id} name={user.name}/><span>{user.name}</span>
            </button>)}</div>
        </>}
        <div className="owner-transfer-actions">
          <button type="button" disabled={busy} onClick={()=>resetPicker()}>Batal</button>
          {newOwner && <button className="owner-transfer-confirm" type="button" disabled={busy} onClick={()=>void change(newOwner,'TRANSFER')}>
            {busy ? 'Memproses…' : 'Konfirmasi transfer'}
          </button>}
        </div>
      </div> : <>
      {canTransfer && <button type="button" disabled={busy} className="owner-transfer-start" onClick={()=>resetPicker(canTransfer)}>Transfer ownership</button>}
      {kind === 'DASHBOARD' && <p className="ownership-note">Editor dapat mengubah draft jika memiliki akses ke chart dan dataset terkait. Viewer dapat melihat dashboard setelah diterbitkan.</p>}
      {metadataOnly && <p className="ownership-note">Akses snapshot tetap mengikuti kebijakan dataset.</p>}
      {canManage ? <>
        <div className="ownership-label">SHARED ACCESS · {sharing.shares.length}</div>
        {!sharing.shares.length && <p className="ownership-note">No direct shares</p>}
        {sharing.shares.map(share => <div className="ownership-entry" key={`${share.kind}:${share.id}`}>
          <Avatar id={share.id} name={share.name} kind={share.kind}/><span className="ownership-person" title={share.name}><strong>{share.name}</strong><small>{share.kind === 'GROUP' ? 'Group' : 'User'}</small></span>
          <select aria-label={`Access role for ${share.name}`} value={share.access_role} disabled={busy} onChange={e=>void change(share,'SHARE',e.target.value as 'VIEWER'|'EDITOR')}><option value="VIEWER">Viewer</option><option value="EDITOR">Editor</option></select>
          <button type="button" className="ownership-remove" title={`Revoke access: ${share.name}`} aria-label={`Revoke access: ${share.name}`} disabled={busy} onClick={()=>void change(share,'REVOKE')}>×</button>
        </div>)}
        <div className="ownership-label">ADD PEOPLE</div>
        <div className="native-ownership-options ownership-entry">
          <select aria-label="Recipient type" value={recipientKind} disabled={busy} onChange={e=>{setRecipients([]);setRecipientKind(e.target.value as Kind);}}><option value="USER">User</option><option value="GROUP">Group</option></select>
          <select aria-label="New access role" value={grantRole} disabled={busy} onChange={e=>setGrantRole(e.target.value as 'VIEWER'|'EDITOR')}><option value="VIEWER">Viewer</option><option value="EDITOR">Editor</option></select>
        </div>
        <input className="ownership-search" type="search" aria-label="Search recipients" value={search} maxLength={100} placeholder="Cari nama (min. 2 karakter)…" onChange={e=>{setRecipients([]);setSearch(e.target.value);}}/>
        {searchError && <p className="ownership-error" role="alert">{searchError}</p>}
        <div className="ownership-people">{recipients.map(recipient=>{
          const existing=sharing.shares.find(share=>share.kind===recipient.kind && share.id===recipient.id);
          return <div className="ownership-entry" key={`${recipient.kind}:${recipient.id}`}><Avatar id={recipient.id} name={recipient.name} kind={recipient.kind}/><span className="ownership-person" title={recipient.name}><strong>{recipient.name}</strong></span>{existing?<span className="ownership-role">Shared</span>:<button type="button" className="ownership-share-icon-button" aria-label={`Share with ${recipient.name}`} title={`Share with ${recipient.name}`} disabled={busy} onClick={()=>void change(recipient,'SHARE')}><ShareIcon/></button>}</div>;
        })}</div>
        <p className="ownership-note">{kind === 'CONNECTION'
          ? 'Penerima perlu akses menu Connections. Hanya pemilik dan admin yang dapat mengelola akses dan kredensial.'
          : kind === 'DATASET' ? 'Berbagi akses tidak mengubah pemilik dataset.' : 'Access is verified by the native backend.'}</p>
        {!canTransfer && (kind==='CONNECTION'||kind==='DATASET') && <p className="ownership-note">Hanya admin Data Studio yang dapat mengalihkan kepemilikan.</p>}
      </> : <p className="ownership-note">Share list is restricted to Owner / Administrator.</p>}
      </>}
    </> : open && !error && <p className="ownership-note" role="status">Memuat akses…</p>}
  </div>;
  if (!compact) return <details className="ca-overview-panel native-dataset-settings native-object-sharing" onToggle={event => setOpen(event.currentTarget.open)}><summary>Ownership &amp; Sharing</summary>{content}</details>;
  const owner=sharing?.owner_name || fallbackOwner || 'Owner unavailable';
  const shares=sharing?.can_manage ? sharing.shares : [];
  const summary=error ? 'Access unavailable — click to retry' : !sharing ? 'Loading access' : sharing.can_manage ? `${owner} · Owner; ${shares.map(v=>`${v.name} (${v.access_role})`).join('; ') || 'No direct shares'}` : `${owner} · Owner; Your access: ${sharing.effective_role}; Share list restricted`;
  const label = objectName ? objectName + ' · ' + summary : summary;
  return <span className={showOwnerName ? 'ownership-control connection-access-summary' : 'ownership-control native-access-grid'}>
    <button ref={trigger} type="button" className="ownership-trigger" aria-expanded={open} aria-label={label} title={label} aria-haspopup="dialog" onClick={()=>{if(!open) window.dispatchEvent(new CustomEvent('coreanalytics:ownership-picker-open',{detail:instance.current}));setOpen(v=>!v);}}>
      {showOwnerName ? <>
        <Avatar id={sharing?.owner_user_id || owner} name={owner}/>
        <span className="connection-access-person">
          <strong>{sharing ? `Owner · ${owner}` : error ? 'Access unavailable' : 'Loading…'}</strong>
          {sharing && <small>Your access · {sharing.effective_role}</small>}
        </span>
        <span className="connection-access-action">{canManage && <ShareIcon/>}{error ? 'Retry' : canManage ? 'Share' : 'Details'}</span>
      </> : <>
      <span className="ownership-stack"><Avatar id={sharing?.owner_user_id || owner} name={owner}/>{shares.slice(0,2).map(v=><Avatar key={`${v.kind}:${v.id}`} id={v.id} name={v.name} kind={v.kind}/>)}</span>{shares.length>2 && <span className="ownership-count">+{shares.length-2}</span>}{error && <span aria-label="Unavailable">!</span>}
      </>}
    </button>
    {open && createPortal(<div ref={dialog} className="ownership-popover ownership-popover-portal native-access-popup" style={position} role="dialog" aria-label="Ownership and sharing"><div className="ownership-popover-header"><strong>Ownership &amp; Sharing</strong><button type="button" aria-label="Close" onClick={()=>{setOpen(false);trigger.current?.focus();}}>×</button></div>{content}</div>,document.body)}
  </span>;
}
