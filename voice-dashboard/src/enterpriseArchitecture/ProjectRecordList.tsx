import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { uid } from './model';
import { documentLink, projectRecordDate, projectRecordTypes } from './projectRecords';
import type { ProjectRecord, ProjectRecordKind } from './projectRecords';

type Props = {
  kind: ProjectRecordKind;
  records: ProjectRecord[];
  owner: string;
  projectName: string;
  onSave: (record: ProjectRecord) => void;
  onDelete: (id: string) => void;
};

export function ProjectRecords({ kind, records, owner, projectName, onSave, onDelete }: Props) {
  const [editing, setEditing] = useState<ProjectRecord | 'new' | null>(null);
  const [deleting, setDeleting] = useState('');
  const config = projectRecordTypes[kind];
  const entries = records.filter(record => record.kind === kind).sort((a, b) =>
    kind === 'meeting' ? b.date.localeCompare(a.date) : a.title.localeCompare(b.title, 'id'));

  return <section className="ea-project-section">
    <div className="ea-project-section-head"><h3>{config.title}</h3>
      <button type="button" className="ea-primary" disabled={!!editing} onClick={() => setEditing('new')}>＋ {config.add}</button>
    </div>
    {editing && <RecordForm key={editing === 'new' ? 'new' : editing.id} kind={kind} record={editing === 'new' ? undefined : editing}
      owner={owner} projectName={projectName} onCancel={() => setEditing(null)} onSave={record => { onSave(record); setEditing(null); }} />}
    {entries.length ? <div className="ea-project-records">{entries.map(record => {
      const href = documentLink(record.url);
      return <article className="ea-project-record" key={record.id}>
        <div className="ea-project-record-meta"><span>{record.category}</span><time dateTime={record.date}>{projectRecordDate(record.date)}</time>{record.startTime && record.endTime && <span>{record.startTime}–{record.endTime} WIB</span>}{record.room && <span>{record.room}</span>}<span>{record.status}</span></div>
        <div className="ea-project-section-head"><h4>{record.title}</h4>
          <div className="ea-project-record-actions">
            <button type="button" disabled={!!editing} aria-label={`Edit ${record.title}`} onClick={() => { setDeleting(''); setEditing(record); }}>Edit</button>
            <button type="button" disabled={!!editing} aria-label={`Hapus ${record.title}`} onClick={() => setDeleting(record.id)}>Hapus</button>
          </div>
        </div>
        {(record.owner || record.version || record.participants) && <p className="ea-project-record-meta">
          {record.owner && <span>PIC · {record.owner}</span>}
          {record.version && <span>Versi {record.version}</span>}
          {record.participants && <span>Peserta · {record.participants}</span>}
        </p>}
        {kind === 'meeting' && record.inviteOnCreate && <MeetingInvitationStatus meetingId={record.id} />}
        {record.notes && <p className="ea-project-prose">{record.notes}</p>}
        {record.followUp && <p className="ea-project-prose"><strong>Tindak lanjut</strong> · {record.followUp}</p>}
        {kind === 'meeting' && documentLink(record.meetingUrl) && <a className="ea-project-link" target="_blank" rel="noopener noreferrer" href={documentLink(record.meetingUrl)}>Bergabung ke meeting ↗</a>}
        {href && <a className="ea-project-link" target="_blank" rel="noopener noreferrer" href={href}>Buka dokumen ↗</a>}
        {deleting === record.id && <div className="ea-project-delete">
          <p>Hapus catatan ini dari proyek?</p>
          <button type="button" onClick={() => setDeleting('')}>Batal</button>
          <button type="button" className="ea-pm-danger" onClick={() => { onDelete(record.id); setDeleting(''); }}>Ya, hapus</button>
        </div>}
      </article>;
    })}</div> : <p className="ea-project-empty">{config.empty}</p>}
  </section>;
}

export function RecordForm({ kind, record, owner, projectName, initialDate, initialStartTime, initialEndTime, compact = false, onSave, onCancel }: {
  kind: ProjectRecordKind; record?: ProjectRecord; owner: string; projectName: string; initialDate?: string; initialStartTime?: string; initialEndTime?: string; compact?: boolean;
  onSave: (record: ProjectRecord) => void; onCancel: () => void;
}) {
  const config = projectRecordTypes[kind];
  const [error, setError] = useState('');
  const [ownerName, setOwnerName] = useState(record?.owner ?? owner);
  const [ownerUserId, setOwnerUserId] = useState(record?.ownerUserId ?? '');
  const [users, setUsers] = useState<{ user_id: string; display_name: string; username: string; is_active: boolean }[]>([]);
  const [directoryError, setDirectoryError] = useState(false);
  const [invitees, setInvitees] = useState(record?.invitees ?? []);
  const [inviteesOpen, setInviteesOpen] = useState(!compact);
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteUsers, setInviteUsers] = useState<{ user_id: string; display_name: string; username: string; email?: string; is_active: boolean }[]>([]);
  const [inviteDirectoryError, setInviteDirectoryError] = useState(false);
  const [externalName, setExternalName] = useState('');
  const [externalEmail, setExternalEmail] = useState('');
  useEffect(() => {
    if (kind !== 'meeting') return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: '1', page_size: '50', status: 'active', search: ownerName });
      fetch(`${import.meta.env.VITE_VOICE_API_URL || '/voice-api'}/api/management/users?${params}`, { credentials: 'same-origin', signal: controller.signal })
        .then(async response => { const result = await response.json(); if (!response.ok || !result.success || !Array.isArray(result.items)) throw new Error(); setUsers(result.items.filter((user: { is_active: boolean }) => user.is_active)); setDirectoryError(false); })
        .catch(() => { if (!controller.signal.aborted) { setUsers([]); setDirectoryError(true); } });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kind, ownerName]);
  useEffect(() => {
    if (kind !== 'meeting' || !inviteSearch.trim()) { setInviteUsers([]); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: '1', page_size: '25', status: 'active', search: inviteSearch });
      fetch(`${import.meta.env.VITE_VOICE_API_URL || '/voice-api'}/api/management/users?${params}`, { credentials: 'same-origin', signal: controller.signal })
        .then(async response => { const result = await response.json(); if (!response.ok || !result.success || !Array.isArray(result.items)) throw new Error(); setInviteUsers(result.items.filter((user: { is_active: boolean }) => user.is_active)); setInviteDirectoryError(false); })
        .catch(() => { if (!controller.signal.aborted) { setInviteUsers([]); setInviteDirectoryError(true); } });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kind, inviteSearch]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const title = value('title');
    const url = value('url');
    const meetingUrl = value('meetingUrl');
    if (!title || (url && !documentLink(url))) {
      setError('Isi judul dan gunakan tautan dokumen HTTP atau HTTPS.');
      return;
    }
    if (kind === 'meeting' && meetingUrl && !documentLink(meetingUrl)) {
      setError('Gunakan tautan meeting HTTP atau HTTPS yang valid.');
      return;
    }
    if (kind === 'meeting' && (!value('startTime') || !value('endTime') || value('endTime') <= value('startTime'))) {
      setError('Isi jam mulai dan jam selesai setelah jam mulai.');
      return;
    }
    onSave({
      ...record,
      id: record?.id ?? uid(), kind, title, category: value('category') || record?.category || config.categories[0],
      date: value('date'), owner: value('owner'), status: value('status') || record?.status || config.statuses[0], notes: compact ? record?.notes ?? '' : value('notes'),
      participants: compact ? record?.participants ?? '' : value('participants'), followUp: compact ? record?.followUp ?? '' : value('followUp'),
      version: value('version'), url: documentLink(url),
      ...(kind === 'meeting' ? { ownerUserId: ownerUserId || undefined, startTime: value('startTime'), endTime: value('endTime'), room: value('room'), meetingUrl: documentLink(meetingUrl), invitees, inviteOnCreate: record ? record.inviteOnCreate : invitees.length > 0 } : {}),
    });
  };

  return <form className="ea-project-record-form" onSubmit={submit} onChange={() => setError('')}>
    {kind === 'meeting' && !compact && <div className="ea-project-meeting-project"><span>PROYEK TERKAIT</span><strong>{projectName}</strong></div>}
    <label>Judul<input name="title" required defaultValue={record?.title} maxLength={180} /></label>
    <div className="ea-pm-fields">
      {!compact && <><label>Jenis<select name="category" defaultValue={record?.category}>{config.categories.map(category => <option key={category}>{category}</option>)}</select></label><label>Status<select name="status" defaultValue={record?.status}>{config.statuses.map(status => <option key={status}>{status}</option>)}</select></label></>}
      <label>{kind === 'document' ? 'Tanggal revisi' : 'Tanggal'}<input name="date" type="date" required defaultValue={record?.date ?? initialDate} /></label>
      {kind === 'meeting' ? <label>PIC<input name="owner" list="ea-meeting-users" value={ownerName} onChange={event => { const name = event.target.value; setOwnerName(name); const matches = users.filter(user => (user.display_name || user.username) === name); setOwnerUserId(matches.length === 1 ? matches[0].user_id : ''); }} placeholder="Cari user CA atau ketik nama" maxLength={120} /><datalist id="ea-meeting-users">{users.map(user => <option key={user.user_id} value={user.display_name || user.username}>@{user.username}</option>)}</datalist><small>{directoryError ? 'Direktori tidak tersedia; nama dapat diisi manual.' : ownerUserId ? 'Terhubung ke user CoreAnalytics' : 'Pilih dari daftar atau ketik nama di luar sistem.'}</small></label> : <label>PIC<input name="owner" defaultValue={record?.owner ?? owner} maxLength={120} /></label>}
      {kind === 'meeting' && <><label>Jam mulai (WIB)<input name="startTime" type="time" required defaultValue={record?.startTime ?? initialStartTime} /></label><label>Jam selesai (WIB)<input name="endTime" type="time" required defaultValue={record?.endTime ?? initialEndTime} /></label><label>Ruang meeting<select name="room" defaultValue={record?.room ?? ''}><option value="">Belum ditentukan</option><option>Nexus 1</option><option>Nexus 2</option><option>Nexus 3</option></select></label></>}
      {kind === 'document' && <>
        <label>Versi<input name="version" defaultValue={record?.version} maxLength={40} /></label>
        <label>Tautan dokumen<input name="url" type="url" defaultValue={record?.url} /></label>
      </>}
    </div>
    {kind === 'meeting' && <label>Link online meeting<input name="meetingUrl" type="url" defaultValue={record?.meetingUrl ?? ''} placeholder="https://zoom.us/... atau https://meet.google.com/..." maxLength={2048} /><small>Link disertakan dalam undangan meeting baru.</small></label>}
    {kind === 'meeting' && <>{!compact && <label>Catatan peserta<input name="participants" defaultValue={record?.participants} placeholder="Opsional: catatan peserta lainnya" maxLength={240} /></label>}
      <div className="ea-meeting-invitees">{compact ? <button className="ea-meeting-invitees-toggle" type="button" aria-expanded={inviteesOpen} onClick={() => setInviteesOpen(!inviteesOpen)}><strong>Peserta undangan{invitees.length ? ` · ${invitees.length}` : ''}</strong><span>{inviteesOpen ? '−' : '+'}</span></button> : <strong>Peserta undangan</strong>}
        <div className="ea-meeting-invitees-content" hidden={compact && !inviteesOpen}><p>Pilih user CoreAnalytics atau tambahkan email peserta dari luar sistem.</p>
        <label>Cari user<input value={inviteSearch} onChange={event => setInviteSearch(event.target.value)} placeholder="Cari nama, username, atau email" /></label>
        {inviteDirectoryError && <small>Direktori user tidak tersedia.</small>}
        {inviteUsers.length > 0 && <div className="ea-meeting-user-results">{inviteUsers.map(user => <button type="button" key={user.user_id} disabled={!user.email || invitees.some(item => item.email.toLowerCase() === user.email?.toLowerCase())} onClick={() => { if (!user.email) return; setInvitees([...invitees, { id: user.user_id, name: user.display_name || user.username, email: user.email }]); setInviteSearch(''); }}><strong>{user.display_name || user.username}</strong><small>{user.email || 'Email belum tersedia'}</small></button>)}</div>}
        <div className="ea-pm-fields"><label>Nama peserta luar<input value={externalName} onChange={event => setExternalName(event.target.value)} placeholder="Nama peserta" /></label><label>Email peserta luar<input type="email" value={externalEmail} onChange={event => setExternalEmail(event.target.value)} placeholder="nama@perusahaan.com" /></label></div>
        <button type="button" onClick={() => { const email = externalEmail.trim(); const name = externalName.trim(); if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError('Isi nama dan email peserta luar yang valid.'); return; } if (invitees.some(item => item.email.toLowerCase() === email.toLowerCase())) { setError('Peserta dengan email tersebut sudah ditambahkan.'); return; } setInvitees([...invitees, { name, email }]); setExternalName(''); setExternalEmail(''); }}>＋ Tambah peserta luar</button>
        {invitees.length > 0 && <ul className="ea-meeting-invitee-list">{invitees.map(person => <li key={person.email.toLowerCase()}><span><strong>{person.name}</strong> · {person.email}</span><button type="button" aria-label={`Hapus ${person.name}`} onClick={() => setInvitees(invitees.filter(item => item.email !== person.email))}>×</button></li>)}</ul>}
        <small>{record ? 'Perubahan meeting tidak mengirim ulang undangan secara otomatis.' : 'Undangan email dengan file kalender akan dikirim setelah meeting baru tersimpan.'}</small></div>
      </div></>}
    {!compact && <label>{kind === 'meeting' ? 'Notulen / update' : kind === 'document' ? 'Catatan dokumen' : 'Rincian'}<textarea name="notes" rows={3} defaultValue={record?.notes} /></label>}
    {!compact && kind !== 'document' && <label>Tindak lanjut<textarea name="followUp" rows={2} defaultValue={record?.followUp} /></label>}
    {error && <p role="alert" className="ea-pm-form-error">{error}</p>}
    <div className="ea-project-record-actions"><button type="button" onClick={onCancel}>Batal</button><button type="submit" className="ea-primary">Simpan catatan</button></div>
  </form>;
}

function MeetingInvitationStatus({ meetingId }: { meetingId: string }) {
  const [items, setItems] = useState<{ email: string; state: string; error?: string }[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => fetch(`/voice-api/api/enterprise-architecture/meeting-invitations?meeting=${encodeURIComponent(meetingId)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error(); const body = await response.json(); setItems(body.items); setError(false); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    void refresh(); const timer = window.setInterval(refresh, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [meetingId]);
  const labels: Record<string, string> = { pending: 'Menunggu', sending: 'Mengirim', sent: 'Diterima server email', failed: 'Gagal / perlu diperiksa' };
  return <div className="ea-project-invitation-status"><strong>Undangan kalender</strong>{error ? <small>Status tidak tersedia.</small> : !items ? <small>Memuat status…</small> : items.length ? items.map(item => <small key={item.email}>{item.email} · {labels[item.state] || item.state}{item.error === 'MEETING_CHANGED' ? ' (jadwal berubah sebelum terkirim)' : ''}</small>) : <small>Menunggu penyimpanan meeting.</small>}</div>;
}
