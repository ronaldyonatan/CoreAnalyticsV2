import { projectRecordDate } from './projectRecords';
import type { MeetingAction, ProjectRecord } from './projectRecords';

type Props = {
  items: MeetingAction[];
  draft: MeetingAction;
  editingId: string | null;
  invitees: NonNullable<ProjectRecord['invitees']>;
  onDraft: (draft: MeetingAction) => void;
  onAdd: () => void;
  onEdit: (item: MeetingAction) => void;
  onRemove: (id: string) => void;
  onCancel: () => void;
};

export function MeetingMinutesGrid({ items, draft, editingId, invitees, onDraft, onAdd, onEdit, onRemove, onCancel }: Props) {
  const set = (fields: Partial<MeetingAction>) => onDraft({ ...draft, ...fields });
  return <section className="ea-minutes-grid">
    <div className="ea-minutes-heading"><div><h3>Notulen meeting</h3><p>PIC, divisi, dan tanggal bersifat opsional. Pilih PIC peserta jika poin perlu menjadi task.</p></div><span>{items.length} poin</span></div>
    <div className="ea-minutes-table-wrap"><table><thead><tr><th scope="col">Poin notulen</th><th scope="col">PIC / divisi</th><th scope="col">Target</th><th scope="col"><span className="ea-task-sr-only">Tindakan</span></th></tr></thead><tbody>
      {items.map(item => <tr key={item.id}><td><span className="ea-minutes-description">{item.description}</span><small>{item.status === 'approved' ? 'Disetujui · task terhubung' : item.picUserId ? 'Menunggu persetujuan PIC' : 'Catatan'}</small></td><td>{item.picName || '—'}{item.division && <small>{item.division}</small>}</td><td>{item.dueDate ? projectRecordDate(item.dueDate) : '—'}</td><td><div className="ea-minutes-row-actions">{item.status !== 'approved' && <><button type="button" onClick={() => onEdit(item)} disabled={!!editingId && editingId !== item.id}>Edit</button><button type="button" onClick={() => onRemove(item.id)} disabled={editingId === item.id} aria-label={`Hapus ${item.description}`}>×</button></>}</div></td></tr>)}
      <tr className="ea-minutes-input-row"><td><label><span className="ea-task-sr-only">Poin notulen</span><textarea rows={2} placeholder="Tuliskan poin notulen…" value={draft.description} onChange={event => set({ description:event.target.value })} /></label></td><td><div className="ea-minutes-pic-division"><label><span className="ea-task-sr-only">PIC peserta</span><select value={draft.picUserId} onChange={event => { const person=invitees.find(entry => entry.id === event.target.value); set({picUserId:person?.id ?? '',picName:person?.name ?? ''}); }}><option value="">Pilih PIC</option>{invitees.filter(person => person.id).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><label><span className="ea-task-sr-only">Divisi atau unit</span><input value={draft.division} onChange={event => set({ division:event.target.value })} placeholder="Divisi / unit" /></label></div></td><td><label><span className="ea-task-sr-only">Tanggal target</span><input type="date" min={draft.startDate || undefined} value={draft.dueDate} onChange={event => set({ dueDate:event.target.value })} /></label>{draft.startDate && <small>Mulai tersimpan: {projectRecordDate(draft.startDate)}</small>}</td><td><div className="ea-minutes-row-actions"><button type="button" className="ea-primary" onClick={onAdd}>{editingId ? 'Simpan' : 'Tambah'}</button>{(editingId || draft.description || draft.picUserId || draft.division || draft.startDate || draft.dueDate) && <button type="button" onClick={onCancel}>Batal</button>}</div></td></tr>
    </tbody></table></div>
    {!items.length && <small>Belum ada poin notulen. Tambahkan jika diperlukan.</small>}
  </section>;
}
