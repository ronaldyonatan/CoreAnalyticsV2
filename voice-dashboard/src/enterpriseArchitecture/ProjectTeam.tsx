import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Avatar } from '../dataStudio/OwnershipPicker';
import { departments } from './model';
import type { ProjectTeamMember } from './projectRecords';
import './project-org-chart.css';

const roles = ['Project Sponsor', 'Project Manager', 'Project Lead', 'Koordinator', 'Anggota / Eksekutor', 'Stakeholder'];
const blank = (reportsTo = '') => ({ name: '', role: '', division: '', reportsTo, userId: '' });
type Person = { user_id: string; username: string; display_name: string; is_active: boolean };

export function ProjectTeam({ members, onChange }: { members: ProjectTeamMember[]; onChange: (members: ProjectTeamMember[]) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(blank);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [directory, setDirectory] = useState<'loading' | 'ready' | 'unavailable'>('loading');

  useEffect(() => {
    if (!picker || !open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setDirectory('loading');
        const params = new URLSearchParams({ page: '1', page_size: '50', status: 'active', search });
        const response = await fetch(`${import.meta.env.VITE_VOICE_API_URL || '/voice-api'}/api/management/users?${params}`, { credentials: 'same-origin', signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.success || !Array.isArray(data.items)) throw new Error('DIRECTORY_UNAVAILABLE');
        setPeople(data.items.filter((person: Person) => person.user_id && person.is_active)); setDirectory('ready');
      } catch { if (!controller.signal.aborted) { setPeople([]); setDirectory('unavailable'); } }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [picker, open, search]);

  const excluded = useMemo(() => {
    const found = new Set<string>(editing ? [editing] : []);
    let count = -1;
    while (count !== found.size) {
      count = found.size;
      members.forEach(member => { if (member.reportsTo && found.has(member.reportsTo)) found.add(member.id); });
    }
    return found;
  }, [editing, members]);
  function add(reportsTo = '') { setEditing(null); setForm(blank(reportsTo)); setPicker(false); setSearch(''); setDeleting(null); setOpen(true); }
  function edit(member: ProjectTeamMember) { setEditing(member.id); setForm({ name: member.name, role: member.role, division: member.division, reportsTo: member.reportsTo ?? '', userId: member.userId ?? '' }); setPicker(false); setSearch(''); setDeleting(null); setOpen(true); }
  function save(event: FormEvent) {
    event.preventDefault();
    const name = form.name.trim(), role = form.role.trim(), division = form.division.trim();
    if (!name || !role || !division || (form.reportsTo && (!members.some(member => member.id === form.reportsTo) || excluded.has(form.reportsTo)))) return;
    const previous = members.find(member => member.id === editing);
    const member: ProjectTeamMember = { ...previous, id: editing ?? crypto.randomUUID(), name, role, division, reportsTo: form.reportsTo || undefined, userId: form.userId || undefined };
    onChange(editing ? members.map(item => item.id === editing ? member : item) : [...members, member]);
    setOpen(false); setEditing(null); setPicker(false); setForm(blank());
  }
  function remove(id: string) {
    onChange(members.filter(member => member.id !== id).map(member => member.reportsTo === id ? { ...member, reportsTo: undefined } : member));
    setDeleting(null);
  }
  const roots = members.filter(member => !member.reportsTo || !members.some(parent => parent.id === member.reportsTo));
  const reachable = new Set<string>();
  function mark(member: ProjectTeamMember) { if (reachable.has(member.id)) return; reachable.add(member.id); members.filter(child => child.reportsTo === member.id).forEach(mark); }
  roots.forEach(mark);
  const remaining = members.filter(member => !reachable.has(member.id));
  const forest = [...roots];
  remaining.forEach(member => { if (!reachable.has(member.id)) { forest.push(member); mark(member); } });

  function editor() {
    return <form className="ea-org-editor ea-org-inline-editor" onSubmit={save}>
      <div className="ea-org-editor-head"><div><span className="ea-kicker">{editing ? 'EDIT ANGGOTA' : 'ANGGOTA BARU'}</span><h4>{editing ? 'Perbarui anggota' : 'Tambahkan anggota'}</h4></div><button type="button" onClick={() => { setOpen(false); setPicker(false); }} aria-label="Tutup">✕</button></div>
      <div className="ea-org-editor-fields">
        <div className="ea-org-directory"><span className="ea-org-field-label">Anggota</span><button className="ea-org-person-select" type="button" onClick={() => setPicker(!picker)} aria-expanded={picker}>
          {form.name ? <><Avatar id={form.userId || editing || form.name} name={form.name} /><span className="ea-org-person-name"><strong>{form.name}</strong><small>{form.userId ? 'Anggota terpilih' : 'Anggota tersimpan'}</small></span></> : <><span className="ea-org-person-placeholder">＋</span><span>Pilih anggota</span></>}<span className="ea-org-select-chevron">⌄</span></button>
          {picker && <div className="ea-org-picker"><label>Cari anggota<input autoFocus type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari nama atau username" /></label>
            {directory === 'loading' && <small>Memuat pengguna…</small>}{directory === 'unavailable' && <small>Direktori pengguna tidak tersedia. Silakan coba lagi.</small>}
            {directory === 'ready' && (people.length ? people.map(person => <button key={person.user_id} type="button" onClick={() => { setForm({ ...form, name: person.display_name || person.username, userId: person.user_id }); setPicker(false); }}><Avatar id={person.user_id} name={person.display_name || person.username} /><span>{person.display_name || person.username}<small>@{person.username}</small></span></button>) : <small>Pengguna tidak ditemukan.</small>)}
          </div>}</div>
        <label>Peran dalam proyek<input required list="ea-org-roles" maxLength={160} value={form.role} onChange={event => setForm({ ...form, role: event.target.value })} placeholder="Contoh: Project Manager" /><datalist id="ea-org-roles">{roles.map(role => <option key={role} value={role} />)}</datalist></label>
        <label>Divisi / unit<input required list="ea-org-divisions" maxLength={160} value={form.division} onChange={event => setForm({ ...form, division: event.target.value })} placeholder="Pilih atau tulis divisi" /><datalist id="ea-org-divisions">{departments.map(department => <option key={department} value={department} />)}</datalist></label>
        <label>Melapor kepada<select value={form.reportsTo} onChange={event => setForm({ ...form, reportsTo: event.target.value })}><option value="">Tingkat teratas</option>{members.filter(member => !excluded.has(member.id)).map(member => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}</select></label>
      </div><footer><button type="button" onClick={() => { setOpen(false); setPicker(false); }}>Batal</button><button type="submit" className="ea-primary" disabled={!form.name}>Simpan</button></footer>
    </form>;
  }

  function branch(member: ProjectTeamMember, path: Set<string>): React.ReactNode {
    if (path.has(member.id)) return null;
    const nextPath = new Set(path).add(member.id);
    const children = members.filter(child => child.reportsTo === member.id && !nextPath.has(child.id));
    return <li key={member.id}>
      {open && editing === member.id ? editor() : <article className="ea-org-card">
        <div className="ea-org-card-person"><Avatar id={member.userId || member.id} name={member.name} /><div><span className="ea-org-role">{member.role}</span><strong>{member.name}</strong><small>{member.division}</small></div></div>
        <div className="ea-org-card-actions"><button type="button" disabled={open} onClick={() => add(member.id)} aria-label={`Tambah anggota di bawah ${member.name}`} title="Tambah anggota di bawah">＋ <span>Anggota</span></button><div><button type="button" disabled={open} onClick={() => edit(member)}>Edit</button><button type="button" disabled={open} onClick={() => setDeleting(member.id)}>Hapus</button></div></div>
        {deleting === member.id && <div className="ea-org-confirm" role="alert"><p>Hapus {member.name}? Anggota di bawahnya akan menjadi tingkat teratas.</p><button type="button" onClick={() => setDeleting(null)}>Batal</button><button type="button" onClick={() => remove(member.id)}>Ya, hapus</button></div>}
      </article>}
      {(children.length > 0 || (open && !editing && form.reportsTo === member.id)) && <ul>{children.map(child => branch(child, nextPath))}{open && !editing && form.reportsTo === member.id && <li key="new-member">{editor()}</li>}</ul>}
    </li>;
  }

  return <section className="ea-project-section ea-project-team ea-org">
    <header className="ea-org-header"><div><span className="ea-kicker">PROJECT TEAM</span><h3>Struktur organisasi proyek</h3><p>Susun penanggung jawab dan pelaksana sesuai kebutuhan proyek.</p></div><div className="ea-org-header-actions"><span>{members.length} anggota</span><button type="button" className="ea-primary" disabled={open} onClick={() => add()}>＋ Tambah anggota</button></div></header>
    {members.length || open ? <div className="ea-org-scroll" tabIndex={0} aria-label="Bagan organisasi proyek, gulir untuk melihat seluruh struktur"><ul className="ea-org-tree">{forest.map(member => branch(member, new Set()))}{open && !editing && !form.reportsTo && <li key="new-root">{editor()}</li>}</ul></div> : <div className="ea-org-empty"><span aria-hidden="true">◇</span><h4>Mulai susun tim proyek</h4><p>Tambahkan penanggung jawab pertama, lalu gunakan tombol ＋ pada kartunya untuk membangun struktur.</p><button type="button" disabled={open} onClick={() => add()}>＋ Tambah anggota pertama</button></div>}
  </section>;
}
