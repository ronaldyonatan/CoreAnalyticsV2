import { inPtWorkspace, ptAllowed } from '../marketing/organizationTransport';
import { coreConfirm } from '../components/coreDialog';
import {enabled as decksEnabled} from '../presentation/decks';
import {DeckLink} from '../presentation/PresentationDesigner';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { uid } from './model';
import { documentLink, projectRecordDate, projectRecordTypes } from './projectRecords';
import type { MeetingAction, ProjectRecord, ProjectRecordKind } from './projectRecords';
import { ActivityNarrativeEditor } from './ActivityNarrativeEditor';
import { MeetingPresentation } from './MeetingPresentation';
import { coraMeetingExampleHtml, coraMeetingExampleText } from './coraMeetingExample';
import { useEaDialogMotion } from './useEaDialogMotion';
import type { TaskActor } from './projectTimeline';
import { EaFolderHeader } from './EaFolderHeader';
import { MeetingWizard, reviewStep } from './MeetingWizard';
import { MeetingMinutesGrid } from './MeetingMinutesGrid';
import { readNavigation, writeNavigation } from '../navigationSession';

const emptyMinute = (): MeetingAction => ({ id:uid(), description:'', picUserId:'', picName:'', division:'', startDate:'', dueDate:'', status:'pending' });

type Props = {
  kind: ProjectRecordKind;
  records: ProjectRecord[];
  owner: string;
  projectName: string;
  projectId: string;
  actor: TaskActor;
  approvalReady: boolean;
  onApproveAction: (meetingId: string, actionId: string) => Promise<string>;
  onSave: (record: ProjectRecord) => void;
  onDelete: (id: string) => void;
};

export function ProjectRecords({ kind, records, owner, projectName, projectId, onSave, onDelete, actor, approvalReady, onApproveAction }: Props) {
  const navKey = `ea-record:${projectId}:${kind}`;
  const [editing, setEditing] = useState<ProjectRecord | 'new' | null>(() => {
    const saved = readNavigation<{ editingId?: string }>(navKey, actor.id);
    return saved?.editingId === 'new' ? 'new' : records.find(record => record.kind === kind && record.id === saved?.editingId) ?? null;
  });
  const [detailId, setDetailId] = useState(() => kind === 'meeting' && !editing
    ? readNavigation<{ detailId?: string }>(navKey, actor.id)?.detailId : undefined);
  const detail = detailId ? records.find(record => record.kind === 'meeting' && record.id === detailId) : undefined;
  useEffect(() => {
    writeNavigation(navKey, actor.id, { editingId: editing === 'new' ? 'new' : editing?.id ?? null, detailId: detail?.id });
  }, [navKey, actor.id, editing, detail?.id]);
  const [deleting, setDeleting] = useState('');
  const [presenting, setPresenting] = useState<ProjectRecord | null>(null);
  const config = projectRecordTypes[kind];
  const entries = records.filter(record => record.kind === kind).sort((a, b) =>
    kind === 'meeting' ? b.date.localeCompare(a.date) : a.title.localeCompare(b.title, 'id'));

  return <section className="ea-project-section">
    <div className="ea-project-section-head"><h3>{config.title}</h3>
      <button type="button" className="ea-primary" disabled={!!editing} onClick={() => setEditing('new')}>＋ {config.add}</button>
    </div>
    {editing && (kind === 'meeting' ? <ProjectRecordDialog key={editing === 'new' ? 'new' : editing.id} kind={kind} record={editing === 'new' ? undefined : editing}
      owner={owner} projectName={projectName} onCancel={() => setEditing(null)} onSave={record => { onSave(record); setEditing(null); }} /> : <RecordForm key={editing === 'new' ? 'new' : editing.id} kind={kind} record={editing === 'new' ? undefined : editing}
      owner={owner} projectName={projectName} onCancel={() => setEditing(null)} onSave={record => { onSave(record); setEditing(null); }} />)}
    {detail && <MeetingDetail key={detail.id} record={detail} projectName={projectName} actor={actor}
      approvalReady={approvalReady} onApproveAction={onApproveAction} onClose={() => setDetailId(undefined)} />}
    {presenting && <MeetingPresentation meeting={presenting} projectName={projectName} onClose={() => setPresenting(null)} />}
    {entries.length ? <div className="ea-project-records">{entries.map(record => {
      const href = documentLink(record.url);
      const meeting = record.kind === 'meeting';
      const hasSlides = meeting && ((decksEnabled && ptAllowed('Meeting Presentation') && !!record.presentationDeck) || !!record.presentationText?.trim() || /<img\b/i.test(record.presentationHtml || ''));
      const locked = record.actionItems?.some(item => item.status === 'approved');
      const actions = <div className="ea-project-record-actions">
        {meeting && <>
          <button type="button" className="ea-meeting-show" aria-haspopup="dialog"
            onClick={() => { setDeleting(''); setDetailId(record.id); }}>Lihat detail</button>
          <button type="button" disabled={!hasSlides} title={hasSlides ? undefined : 'Tambahkan materi melalui Edit untuk memulai presentasi.'}
            onClick={() => { setDeleting(''); setPresenting(record); }}>▷ Presentasikan</button>
        </>}
        <button type="button" disabled={!!editing} aria-label={`Edit ${record.title}`} onClick={() => { setDeleting(''); setEditing(record); }}>Edit</button>
        <button type="button" disabled={!!editing || locked} title={locked ? 'Meeting dengan tindak lanjut yang sudah disetujui harus dipertahankan sebagai referensi task.' : undefined}
          aria-label={`Hapus ${record.title}`} onClick={() => setDeleting(record.id)}>Hapus</button>
      </div>;
      return <article className="ea-project-record" key={record.id} aria-label={record.title}>
        {meeting ? <div className="ea-meeting-row">
          <div className="ea-meeting-summary">
            <h4 title={record.title}>{record.title}</h4>
            <MeetingParticipants record={record} />
          </div>
          {actions}
        </div> : <>
          <RecordMeta record={record} />
          <div className="ea-project-section-head"><h4>{record.title}</h4>{actions}</div>
          {(record.owner || record.version || record.participants) && <p className="ea-project-record-meta">
            {record.owner && <span>PIC · {record.owner}</span>}
            {record.version && <span>Versi {record.version}</span>}
            {record.participants && <span>Peserta · {record.participants}</span>}
          </p>}
          {record.notes && <p className="ea-project-prose">{record.notes}</p>}
          {record.followUp && <p className="ea-project-prose"><strong>Tindak lanjut</strong> · {record.followUp}</p>}
          {href && <a className="ea-project-link" target="_blank" rel="noopener noreferrer" href={href}>Buka dokumen ↗</a>}
        </>}
        {deleting === record.id && <div className="ea-project-delete">
          <p>Hapus catatan ini dari proyek?</p>
          <button type="button" onClick={() => setDeleting('')}>Batal</button>
          <button type="button" className="ea-pm-danger" onClick={() => { onDelete(record.id); setDeleting(''); }}>Ya, hapus</button>
        </div>}
      </article>;
    })}</div> : <p className="ea-project-empty">{config.empty}</p>}
  </section>;
}

function RecordMeta({ record }: { record: ProjectRecord }) {
  return <div className="ea-project-record-meta">
    <span>{record.category}</span>
    <time dateTime={record.date}>{projectRecordDate(record.date)}</time>
    {record.startTime && record.endTime && <span>{record.startTime}–{record.endTime} WIB</span>}
    {record.room && <span>{record.room}</span>}
    <span>{record.status}</span>
  </div>;
}

function MeetingParticipants({ record }: { record: ProjectRecord }) {
  const names = (record.invitees ?? []).map(person => person.name.trim() || person.email).filter(Boolean);
  const summary = names.length ? names.slice(0, 3).join(', ') : record.participants?.trim();
  return <p>
    <span>Peserta{names.length ? ` (${names.length})` : ''}</span>
    <span title={names.join(', ') || summary}>{summary || 'Belum ditentukan'}</span>
    {names.length > 3 && <span>+{names.length - 3} lainnya</span>}
  </p>;
}

function MeetingDetail({ record, projectName, actor, approvalReady, onApproveAction, onClose }:
  Pick<Props, 'projectName' | 'actor' | 'approvalReady' | 'onApproveAction'> & { record: ProjectRecord; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const animateClose = useEaDialogMotion(dialog, true);
  const [approving, setApproving] = useState('');
  const [approvalError, setApprovalError] = useState('');
  const meetingUrl = documentLink(record.meetingUrl);
  const documentUrl = documentLink(record.url);
  const approve = async (id: string) => {
    setApprovalError('');
    setApproving(id);
    try { await onApproveAction(record.id, id); }
    catch (error) { setApprovalError(error instanceof Error ? error.message : 'Persetujuan gagal.'); }
    finally { setApproving(''); }
  };
  return <dialog ref={dialog} className="ea-pm-drawer ea-pm-drawer-project ea-folder-dialog ea-meeting-detail"
    aria-labelledby="ea-meeting-detail-title" onCancel={event => { event.preventDefault(); event.stopPropagation(); }}>
    <EaFolderHeader title="Detail meeting" context={projectName} onClose={() => animateClose(onClose)} />
    <div className="ea-pm-drawer-body ea-project-preview-body">
      <div>
        <h3 id="ea-meeting-detail-title">{record.title}</h3>
        <RecordMeta record={record} />
      </div>
      <div className="ea-meeting-people">
        <p><strong>PIC</strong> {record.owner || 'Belum ditentukan'}</p>
        <p><strong>Peserta</strong> {record.invitees?.map(person => person.name || person.email).join(', ') || record.participants || 'Belum ditentukan'}</p>
        {!!record.invitees?.length && record.participants && <p><strong>Catatan peserta</strong> {record.participants}</p>}
        {record.version && <p>Versi {record.version}</p>}
        {meetingUrl && <a className="ea-project-link" target="_blank" rel="noopener noreferrer" href={meetingUrl}>Bergabung ke meeting ↗</a>}
        {documentUrl && <a className="ea-project-link" target="_blank" rel="noopener noreferrer" href={documentUrl}>Buka dokumen ↗</a>}
      </div>
      {ptAllowed('Email Invitations') && record.inviteOnCreate && <MeetingInvitationStatus meetingId={record.id} />}
      <section className="ea-meeting-actions-list">
        <h4>Notulen meeting</h4>
        {!record.notes && !record.followUp && !record.actionItems?.length && <p className="ea-pm-muted">Belum ada notulen.</p>}
        {record.notes && <p className="ea-project-prose">{record.notes}</p>}
        {record.followUp && <p className="ea-project-prose"><strong>Tindak lanjut</strong> · {record.followUp}</p>}
        {record.actionItems?.map(item => {
          const meta = [item.picName, item.division, item.startDate && `Mulai ${projectRecordDate(item.startDate)}`,
            item.dueDate && `Target ${projectRecordDate(item.dueDate)}`].filter(Boolean).join(' · ');
          return <div className="ea-meeting-action-item" key={item.id}>
            <div>
              <p className="ea-project-prose">{item.description}</p>
              {meta && <p className="ea-pm-muted">{meta}</p>}
              {item.picUserId && <small>{item.status === 'approved' ? 'Disetujui · task terhubung' : 'Menunggu persetujuan PIC'}</small>}
            </div>
            {item.status === 'pending' && !!item.picUserId && actor.id === item.picUserId &&
              <button type="button" className="ea-primary" disabled={!approvalReady || !!approving} onClick={() => void approve(item.id)}>
                {approving === item.id ? 'Menyetujui…' : 'Setujui & buat task'}
              </button>}
          </div>;
        })}
        {approvalError && <p role="alert">{approvalError}</p>}
      </section>
    </div>
  </dialog>;
}

export function ProjectRecordDialog({kind, record, owner, projectName, onSave, onCancel, origin, initialDirty = false}: {
  kind: ProjectRecordKind; record?: ProjectRecord; owner: string; projectName: string;
  onSave: (record: ProjectRecord) => void; onCancel: () => void; origin?: DOMRect | null; initialDirty?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const originRef = useRef(origin ?? null);
  const animateClose = useEaDialogMotion(dialog, true, originRef);
  const title = kind === 'meeting' ? (record && !initialDirty ? 'Edit meeting / update' : 'Tambah meeting / update') : (record ? 'Detail dokumen' : 'Tambah dokumen');
  return <dialog ref={dialog} className="ea-pm-drawer ea-meeting-full-dialog ea-folder-dialog" aria-label={title} onCancel={event=>{event.preventDefault();event.stopPropagation();}}>
    <EaFolderHeader title={title} context={projectName} onClose={()=>animateClose(onCancel)} />
    <div className={kind === 'meeting' ? 'ea-meeting-wizard-shell' : 'ea-meeting-full-scroll'}><RecordForm key={record?.id ?? 'new'} kind={kind} record={record} owner={owner} projectName={projectName} initialDirty={initialDirty} onCancel={()=>animateClose(onCancel)} onSave={item=>animateClose(()=>onSave(item))}/></div>
  </dialog>;
}

export function RecordForm({ kind, record, owner, projectName, initialDate, initialStartTime, initialEndTime, compact = false, initialDirty = false, onSave, onCancel, onFullEdit }: {
  kind: ProjectRecordKind; record?: ProjectRecord; owner: string; projectName: string; initialDate?: string; initialStartTime?: string; initialEndTime?: string; compact?: boolean;
  onSave: (record: ProjectRecord) => void; onCancel: () => void; onFullEdit?: (record: ProjectRecord, origin: DOMRect) => void; initialDirty?: boolean;
}) {
  const config = projectRecordTypes[kind];
  const [error, setError] = useState('');
  const [formDirty, setFormDirty] = useState(initialDirty);
  useEffect(() => {
    if (!formDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [formDirty]);
  const [ownerName, setOwnerName] = useState(record?.owner ?? owner);
  const [ownerUserId, setOwnerUserId] = useState(record?.ownerUserId ?? '');
  const [users, setUsers] = useState<{ user_id: string; display_name: string; username: string; is_active: boolean }[]>([]);
  const [directoryError, setDirectoryError] = useState(false);
  const [invitees, setInvitees] = useState(record?.invitees ?? []);
  const [actionItems, setActionItems] = useState<MeetingAction[]>(() => [
    ...(kind === 'meeting' && !compact ? [record?.notes, record?.followUp].filter((text): text is string => !!text?.trim()).map(description => ({ id:uid(), description, picUserId:'', picName:'', division:'', startDate:'', dueDate:'', status:'pending' as const })) : []),
    ...(record?.actionItems ?? []),
  ]);
  const [minuteDraft, setMinuteDraft] = useState<MeetingAction>(emptyMinute);
  const [editingMinuteId, setEditingMinuteId] = useState<string | null>(null);
  const [inviteesOpen, setInviteesOpen] = useState(!compact);
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteUsers, setInviteUsers] = useState<{ user_id: string; display_name: string; username: string; email?: string; is_active: boolean }[]>([]);
  const [inviteDirectoryError, setInviteDirectoryError] = useState(false);
  const [externalName, setExternalName] = useState('');
  const [externalEmail, setExternalEmail] = useState('');
  const [presentationDeck,setPresentationDeck]=useState(record?.presentationDeck);
  const [presentationText, setPresentationText] = useState(record?.presentationText ?? '');
  const [presentationHtml, setPresentationHtml] = useState(record?.presentationHtml ?? '');
  const [presentationRevision, setPresentationRevision] = useState(0);
  const [presentingDraft, setPresentingDraft] = useState<ProjectRecord | null>(null);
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
  const wizard = kind === 'meeting' && !compact;
  const editingMeeting = !!record && !initialDirty;
  const [sendMail,setSendMail] = useState(!!record?.inviteOnCreate);
  const outside = invitees.some(p=>!p.email.trim().toLowerCase().endsWith('@jec.co.id'));
  const maySend = ptAllowed('Email Invitations') && (!outside || ptAllowed('External Guests'));
  const queueInvite = inPtWorkspace()
    ? (editingMeeting ? record?.inviteOnCreate : sendMail && maySend && invitees.length>0)
    : (record ? record.inviteOnCreate : invitees.length>0);
  const formRef = useRef<HTMLFormElement>(null);
  const [step, setStep] = useState(0);
  const [review, setReview] = useState<ProjectRecord>();
  const fail = (index: number, message: string): undefined => {
    setStep(index);
    setError(message);
  };
  function scheduleError(data: FormData) {
    const get = (key: string) => String(data.get(key) ?? '').trim();
    if (!get('title')) return 'Isi judul meeting.';
    if (!get('date')) return 'Pilih tanggal meeting.';
    if (!get('startTime') || !get('endTime') || get('endTime') <= get('startTime')) {
      return 'Isi jam mulai dan jam selesai setelah jam mulai.';
    }
    if (get('meetingUrl') && !documentLink(get('meetingUrl'))) return 'Gunakan tautan meeting HTTP atau HTTPS yang valid.';
    return '';
  }
  function readRecord(element: HTMLFormElement): ProjectRecord | undefined {
    const form = new FormData(element);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const title = value('title');
    const url = value('url');
    const meetingUrl = value('meetingUrl');
    if (kind === 'meeting') {
      const issue = scheduleError(form);
      if (issue) return fail(0, issue);
    } else if (!title || (url && !documentLink(url))) {
      setError('Isi judul dan gunakan tautan dokumen HTTP atau HTTPS.');
      return;
    }
    if (wizard && (externalName.trim() || externalEmail.trim())) {
      return fail(1, 'Klik Tambah peserta luar atau kosongkan nama dan email yang belum ditambahkan.');
    }
    if (!compact && kind === 'meeting' && (editingMinuteId || minuteDraft.description.trim() || minuteDraft.picUserId || minuteDraft.division.trim() || minuteDraft.startDate || minuteDraft.dueDate)) {
      fail(3, 'Tambahkan atau batalkan poin notulen yang sedang diisi sebelum menyimpan meeting.'); return;
    }
    if (!compact && kind === 'meeting' && actionItems.some(item => !item.description.trim() || (item.picUserId && !invitees.some(person => person.id === item.picUserId)) || (item.startDate && item.dueDate && item.startDate > item.dueDate))) {
      fail(3, 'Isi setiap poin notulen, pilih PIC dari peserta jika diperlukan, dan pastikan tanggal berurutan.'); return;
    }
    return {
      ...record,
      id: record?.id ?? uid(), kind, title, category: value('category') || record?.category || config.categories[0],
      date: value('date'), owner: value('owner'), status: value('status') || record?.status || config.statuses[0], notes: compact ? record?.notes ?? '' : kind === 'meeting' ? '' : value('notes'),
      participants: compact ? record?.participants ?? '' : value('participants'), followUp: compact ? record?.followUp ?? '' : kind === 'meeting' ? '' : value('followUp'),
      version: value('version'), url: documentLink(url),
      ...(kind === 'meeting' ? { ownerUserId: ownerUserId || undefined, startTime: value('startTime'), endTime: value('endTime'), room: value('room'), meetingUrl: documentLink(meetingUrl), invitees, inviteOnCreate: queueInvite, ...(!compact ? { presentationText, presentationHtml, presentationDeck, actionItems } : {}) } : {}),
    };
  }

  function navigate(next: number) {
    setError('');
    if (next === reviewStep) {
      const draft = readRecord(formRef.current!);
      if (!draft) return;
      setReview(draft);
    }
    setStep(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (wizard && step !== reviewStep) {
      if (step === 0) {
        const issue = scheduleError(new FormData(event.currentTarget));
        if (issue) return fail(0, issue);
      }
      navigate(step + 1);
      return;
    }
    const item = wizard ? review : readRecord(event.currentTarget);
    if (!item) return;
    if (inPtWorkspace() && !editingMeeting && item.inviteOnCreate) {
      const recipients=(item.invitees??[]).map(p=>p.email);
      if (!maySend || !await coreConfirm('Kirim undangan kalender ke '+recipients.length+' penerima'+
          (outside?' termasuk tamu luar organisasi':'')+'? '+recipients.join(', ')+
          '. Email memuat judul, proyek, PIC, waktu, lokasi dan tautan rapat. Slide serta akses PT tidak disertakan.')) return;
    }
    setFormDirty(false);
    onSave(item);
  }

  const details = <>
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
    {kind === 'document' && documentLink(record?.url) && <a className="ea-project-link" href={documentLink(record?.url)} target="_blank" rel="noopener noreferrer">Buka dokumen ↗</a>}
  </>;
  const participants = kind === 'meeting' && <>{!compact && <label>Catatan peserta<input name="participants" defaultValue={record?.participants} placeholder="Opsional: catatan peserta lainnya" maxLength={240} /></label>}
      <div className="ea-meeting-invitees">{compact ? <button className="ea-meeting-invitees-toggle" type="button" aria-expanded={inviteesOpen} onClick={() => setInviteesOpen(!inviteesOpen)}><strong>Peserta undangan{invitees.length ? ` · ${invitees.length}` : ''}</strong><span>{inviteesOpen ? '−' : '+'}</span></button> : <strong>Peserta undangan</strong>}
        <div className="ea-meeting-invitees-content" hidden={compact && !inviteesOpen}><p>Pilih user CoreAnalytics atau tambahkan email peserta dari luar sistem.</p>
        <label>Cari user<input value={inviteSearch} onChange={event => setInviteSearch(event.target.value)} placeholder="Cari nama, username, atau email" /></label>
        {inviteDirectoryError && <small>Direktori user tidak tersedia.</small>}
        {inviteUsers.length > 0 && <div className="ea-meeting-user-results">{inviteUsers.map(user => <button type="button" key={user.user_id} disabled={!user.email || invitees.some(item => item.email.toLowerCase() === user.email?.toLowerCase())} onClick={() => { if (!user.email) return; setInvitees([...invitees, { id: user.user_id, name: user.display_name || user.username, email: user.email }]); setInviteSearch(''); }}><strong>{user.display_name || user.username}</strong><small>{user.email || 'Email belum tersedia'}</small></button>)}</div>}
        <div className="ea-pm-fields"><label>Nama peserta luar<input value={externalName} onChange={event => setExternalName(event.target.value)} placeholder="Nama peserta" /></label><label>Email peserta luar<input type="email" value={externalEmail} onChange={event => setExternalEmail(event.target.value)} placeholder="nama@perusahaan.com" /></label></div>
        <button type="button" onClick={() => { const email = externalEmail.trim(); const name = externalName.trim(); if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError('Isi nama dan email peserta luar yang valid.'); return; } if (invitees.some(item => item.email.toLowerCase() === email.toLowerCase())) { setError('Peserta dengan email tersebut sudah ditambahkan.'); return; } setInvitees([...invitees, { name, email }]); setError(''); setExternalName(''); setExternalEmail(''); }}>＋ Tambah peserta luar</button>
        {invitees.length > 0 && <ul className="ea-meeting-invitee-list">{invitees.map(person => <li key={person.email.toLowerCase()}><span><strong>{person.name}</strong> · {person.email}</span><button type="button" aria-label={`Hapus ${person.name}`} onClick={() => setInvitees(invitees.filter(item => item.email !== person.email))}>×</button></li>)}</ul>}
        {inPtWorkspace() && !editingMeeting && ptAllowed('Email Invitations') &&
          <label className="ea-send-invite"><input type="checkbox" checked={sendMail&&maySend} disabled={!maySend}
            onChange={e=>setSendMail(e.target.checked)}/>Kirim email dan undangan kalender saat rapat disimpan</label>}
        <small>{inPtWorkspace() && !editingMeeting ? !maySend ?
          outside && ptAllowed('Email Invitations') ? 'Perlu izin External Guests untuk email di luar @jec.co.id. Peserta hanya dicatat.' :
          'Peserta hanya dicatat. Izin Email Invitations diperlukan untuk mengirim email.' :
          'Alamat @jec.co.id boleh belum terdaftar. Undangan tidak memberikan akun atau akses ke materi.' : editingMeeting ? 'Perubahan meeting tidak mengirim ulang undangan secara otomatis.' : 'Undangan email dengan file kalender akan dikirim setelah meeting baru tersimpan.'}</small></div>
      </div></>;
  const material = <div className="ea-meeting-material-editor"><div className="ea-meeting-material-body">
      {decksEnabled&&ptAllowed('Meeting Presentation','Workspace','Presentation Designer')&&<DeckLink value={presentationDeck} change={ref=>{setFormDirty(true);setPresentationDeck(ref)}}/>}
      <div className="ea-meeting-example">{decksEnabled&&ptAllowed('Meeting Presentation')&&presentationDeck?<p>Versi tertaut akan ditampilkan. Lepas tautan untuk menggunakan kembali materi manual.</p>:<p>Gunakan editor untuk menyusun materi. Pilih “Slide baru” untuk menambahkan halaman; perubahan disimpan bersama meeting.</p>}<div className="ea-meeting-presentation-controls"><button hidden={decksEnabled&&ptAllowed('Meeting Presentation')&&!!presentationDeck} type="button" onClick={async () => { if ((presentationText.trim() || /<img\b/i.test(presentationHtml)) && !await coreConfirm('Ganti materi yang sedang diedit dengan contoh CoRa? Perubahan ini baru tersimpan saat meeting disimpan.')) return; setFormDirty(true); setPresentationText(coraMeetingExampleText); setPresentationHtml(coraMeetingExampleHtml); setPresentationRevision(value => value + 1); }}>Muat contoh progress CoRa</button><button type="button" disabled={!(decksEnabled&&ptAllowed('Meeting Presentation')&&presentationDeck) && !presentationText.trim() && !/<img\b/i.test(presentationHtml)} onClick={event => { const form = event.currentTarget.form; if (!form) return; const fields = new FormData(form); const value = (name: string) => String(fields.get(name) ?? '').trim(); setPresentingDraft({ ...record, id: record?.id || 'draft', kind: 'meeting', title: value('title') || 'Meeting proyek', category: value('category') || config.categories[0], date: value('date'), owner: ownerName, status: value('status') || config.statuses[0], notes: value('notes'), startTime: value('startTime'), endTime: value('endTime'), room: value('room'), presentationText, presentationHtml, presentationDeck }); }}>▷ Presentasikan</button></div></div>{!(decksEnabled&&ptAllowed('Meeting Presentation')&&presentationDeck)&&<ActivityNarrativeEditor key={presentationRevision} text={presentationText} html={presentationHtml} onChange={(text, html) => { setFormDirty(true); setPresentationText(text); setPresentationHtml(html); }} title="Dokumen presentasi meeting" editorLabel="Materi presentasi meeting" />}</div></div>;
  const minutes = <MeetingMinutesGrid items={actionItems} draft={minuteDraft} editingId={editingMinuteId} invitees={invitees}
      onDraft={setMinuteDraft} onCancel={() => { setEditingMinuteId(null); setMinuteDraft(emptyMinute()); setError(''); }}
      onEdit={item => { if (minuteDraft.description.trim() || minuteDraft.picUserId || minuteDraft.division.trim() || minuteDraft.startDate || minuteDraft.dueDate) { setError('Tambahkan atau batalkan poin yang sedang diisi terlebih dahulu.'); return; } setEditingMinuteId(item.id); setMinuteDraft({ ...item }); setError(''); }}
      onRemove={id => setActionItems(current => current.filter(item => item.id !== id))}
      onAdd={() => { if (!minuteDraft.description.trim()) { setError('Isi poin notulen sebelum menambahkan ke daftar.'); return; } if (minuteDraft.picUserId && !invitees.some(person => person.id === minuteDraft.picUserId)) { setError('Pilih PIC dari peserta meeting.'); return; } if (minuteDraft.startDate && minuteDraft.dueDate && minuteDraft.startDate > minuteDraft.dueDate) { setError('Tanggal target harus setelah atau sama dengan tanggal mulai.'); return; } const item = { ...minuteDraft, description:minuteDraft.description.trim(), division:minuteDraft.division.trim() }; setActionItems(current => editingMinuteId ? current.map(row => row.id === editingMinuteId ? item : row) : [...current, item]); setEditingMinuteId(null); setMinuteDraft(emptyMinute()); setError(''); }} />;

  const markChanged = () => { setFormDirty(true); setError(''); };
  if (wizard) return <form ref={formRef} className="ea-project-record-form ea-meeting-wizard" noValidate onSubmit={submit} onChange={markChanged}>
    {presentingDraft && <MeetingPresentation meeting={presentingDraft} projectName={projectName} onClose={() => setPresentingDraft(null)} />}
    <MeetingWizard step={step} navigate={navigate} review={review} editing={editingMeeting} error={error} onCancel={onCancel}
      details={details} participants={participants} material={material} minutes={minutes} />
  </form>;

  return <form className="ea-project-record-form" onSubmit={submit} onChange={markChanged}>
    {details}
    {participants}
    {!compact && kind !== 'meeting' && <label>{kind === 'document' ? 'Catatan dokumen' : 'Rincian'}<textarea name="notes" rows={3} defaultValue={record?.notes} /></label>}
    {!compact && kind === 'governance' && <label>Tindak lanjut<textarea name="followUp" rows={2} defaultValue={record?.followUp} /></label>}

    {compact && kind === 'meeting' && <small>Materi presentasi dapat dibuat melalui Meeting &amp; Updates di proyek.</small>}
    {error && <p role="alert" className="ea-pm-form-error">{error}</p>}
    <div className="ea-project-record-actions">{compact && onFullEdit && <button type="button" onClick={event=>{const form=event.currentTarget.form;if(!form)return;const fields=new FormData(form);const value=(name:string)=>String(fields.get(name)??'').trim();onFullEdit({...record,id:record?.id??uid(),kind,title:value('title'),category:record?.category??config.categories[0],date:value('date'),owner:ownerName,status:record?.status??config.statuses[0],notes:record?.notes??'',startTime:value('startTime'),endTime:value('endTime'),room:value('room'),meetingUrl:value('meetingUrl'),ownerUserId:ownerUserId||undefined,invitees,inviteOnCreate:inPtWorkspace()?queueInvite:(record ? record.inviteOnCreate : true)}, event.currentTarget.getBoundingClientRect());}}>Edit lengkap ↗</button>}<button type="button" onClick={onCancel}>Batal</button><button type="submit" className="ea-primary">Simpan catatan</button></div>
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
