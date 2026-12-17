import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import './ownership-picker.css';
import { Avatar, ShareIcon } from './OwnershipPicker';
import { managementCsrfHeaders } from '../management/managementCsrf';
import { nativeConnectionsBase } from './datasetCatalog';
import './dataset-overview.css';

type Kind = 'USER' | 'GROUP';
type Recipient = { id: string; kind: Kind; name: string };
type Share = Recipient & { access_role: 'VIEWER' | 'EDITOR' };
type Sharing = { owner_user_id?: string; owner_name: string; effective_role: string; can_manage: boolean; shares: Share[] };

async function readSharing<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { credentials: 'include', cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error(result.code);
  return result.data;
}

export default function NativeObjectSharing({ kind, id, compact = false, fallbackOwner, metadataOnly = false }: { kind: 'CONNECTION' | 'DATASET' | 'PIPELINE' | 'DASHBOARD'; id: string; compact?: boolean; fallbackOwner?: string; metadataOnly?: boolean }) {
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
    if (!compact || !trigger.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setVisible(true); observer.disconnect(); } }, {rootMargin:'120px'});
    observer.observe(trigger.current); return () => observer.disconnect();
  }, [compact, id]);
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
    if (!open && !(compact && visible)) return;
    const controller = new AbortController();
    readSharing<Sharing>(endpoint, controller.signal).then(data => {
      if (!controller.signal.aborted) { setSharing(data); setError(''); }
    }).catch(() => {
      if (!controller.signal.aborted) { setSharing(null); setError('Akses objek belum dapat dimuat.'); }
    });
    return () => controller.abort();
  }, [endpoint, open, revision, compact, visible]);

  const canManage = sharing?.can_manage;
  useEffect(() => {
    const refresh = (event: Event) => { const d = (event as CustomEvent<{endpoint: string; source: symbol}>).detail; if (d?.endpoint === endpoint && d.source !== instance.current) setRevision(v => v + 1); };
    window.addEventListener('coreanalytics:native-sharing-changed', refresh);
    return () => window.removeEventListener('coreanalytics:native-sharing-changed', refresh);
  }, [endpoint]);
  useEffect(() => {
    setRecipients([]);
    setSearchError('');
    if (!open || !canManage || search.trim().length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ principal_type: recipientKind, search: search.trim() });
      readSharing<Recipient[]>(`${endpoint}?${params}`, controller.signal).then(data => {
        if (!controller.signal.aborted) setRecipients(data);
      }).catch(() => {
        if (!controller.signal.aborted) setSearchError('Daftar penerima belum dapat dimuat.');
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [canManage, endpoint, open, recipientKind, search]);

  async function change(recipient: Recipient, action: 'SHARE' | 'REVOKE', accessRole: 'VIEWER' | 'EDITOR' = grantRole) {
    if (busy || !canManage) return;
    if (action === 'REVOKE' && !window.confirm(`Cabut akses ${recipient.name}?`)) return;
    setError('');
    setBusy(true);
    try {
      const response = await fetch(`/voice-api/api/studio/native-preview/access/${kind}/${encodeURIComponent(id)}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
        body: JSON.stringify({
          action, principal_type: recipient.kind, principal_id: recipient.id,
          ...(action === 'SHARE' ? { access_role: accessRole } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok || result.success !== true) throw Error(result.code);
      setSharing(await readSharing<Sharing>(endpoint));
      window.dispatchEvent(new CustomEvent('coreanalytics:native-sharing-changed', {detail:{endpoint,source:instance.current}}));
    } catch {
      setError('Akses belum dapat diperbarui. Muat ulang daftar akses.');
    } finally {
      setBusy(false);
    }
  }

  const content = <div className="native-ownership-content">
    {error && <p className="ownership-error" role="alert">{error} <button type="button" disabled={busy} onClick={() => {setError(''); setRevision(value => value + 1);}}>Muat ulang</button></p>}
    {sharing ? <>
      <div className="ownership-entry"><Avatar id={sharing.owner_user_id || sharing.owner_name || 'owner'} name={sharing.owner_name || 'Owner'}/><span className="ownership-person"><strong>{sharing.owner_name || '—'}</strong><small>Primary owner</small></span><span className="ownership-role">OWNER</span></div>
      <div className="ownership-label">YOUR ACCESS · {sharing.effective_role}</div>
      {kind === 'DASHBOARD' && <p className="ownership-note">Editor dapat mengubah draft jika memiliki akses ke chart dan dataset terkait. Viewer dapat melihat dashboard setelah diterbitkan.</p>}
      {metadataOnly && <p className="ownership-note">Stored sharing records only. Recipient snapshot access still requires the existing backend policy; sharing alone does not unlock data.</p>}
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
        <p className="ownership-note">Access is verified by the native backend. Ownership transfer is not available in this panel yet.</p>
      </> : <p className="ownership-note">Share list is restricted to Owner / Administrator.</p>}
    </> : open && !error && <p className="ownership-note" role="status">Memuat akses…</p>}
  </div>;
  if (!compact) return <details className="ca-overview-panel native-dataset-settings native-object-sharing" onToggle={event => setOpen(event.currentTarget.open)}><summary>Ownership &amp; Sharing</summary>{content}</details>;
  const owner=sharing?.owner_name || fallbackOwner || 'Owner unavailable';
  const shares=sharing?.can_manage ? sharing.shares : [];
  const summary=error ? 'Access unavailable — click to retry' : !sharing ? 'Loading access' : sharing.can_manage ? `${owner} · Owner; ${shares.map(v=>`${v.name} (${v.access_role})`).join('; ') || 'No direct shares'}` : `${owner} · Owner; Your access: ${sharing.effective_role}; Share list restricted`;
  return <span className="ownership-control native-access-grid">
    <button ref={trigger} type="button" className="ownership-trigger" aria-expanded={open} aria-label={summary} title={summary} onClick={()=>{if(!open) window.dispatchEvent(new CustomEvent('coreanalytics:ownership-picker-open',{detail:instance.current}));setOpen(v=>!v);}}>
      <span className="ownership-stack"><Avatar id={sharing?.owner_user_id || owner} name={owner}/>{shares.slice(0,2).map(v=><Avatar key={`${v.kind}:${v.id}`} id={v.id} name={v.name} kind={v.kind}/>)}</span>{shares.length>2 && <span className="ownership-count">+{shares.length-2}</span>}{error && <span aria-label="Unavailable">!</span>}
    </button>
    {open && createPortal(<div ref={dialog} className="ownership-popover ownership-popover-portal native-access-popup" style={position} role="dialog" aria-label="Ownership and sharing"><div className="ownership-popover-header"><strong>Ownership &amp; Sharing</strong><button type="button" aria-label="Close" onClick={()=>{setOpen(false);trigger.current?.focus();}}>×</button></div>{content}</div>,document.body)}
  </span>;
}
