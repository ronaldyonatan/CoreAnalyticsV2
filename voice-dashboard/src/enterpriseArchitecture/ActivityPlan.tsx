import { useEffect, useRef, useState } from 'react';
import { categories, departments, months, newActivity, newBudget, organizationUnits } from './model';
import type { Activity, Budget, KPI, Role } from './model';
import VoiceCommandToggle from '../components/VoiceCommandToggle';
import { ActivityNarrativeEditor } from './ActivityNarrativeEditor';
import { ActivitySlideshow } from './ActivitySlideshow';

type DirectoryUser = { user_id: string; username: string; display_name: string; is_active: boolean };
type Props = { year: number; entity: string; activities: Activity[]; kpis: KPI[]; legacyCount: number; onSave: (activity: Activity) => void; onDelete: (id: string) => void; onDirty: (dirty: boolean) => void };
const steps = ['Rencana & hasil', 'PIC & KPI', 'Hasil & target', 'Kolaborasi', 'Investasi & anggaran', 'Waktu & data'];
const outcomes = [
  { value: 'revenue', label: 'Pendapatan atau kinerja keuangan meningkat', perspective: 'Financial' },
  { value: 'patient', label: 'Layanan atau pengalaman pasien membaik', perspective: 'Customer' },
  { value: 'process', label: 'Proses kerja menjadi lebih baik', perspective: 'Internal Process' },
  { value: 'team', label: 'Kemampuan atau kesiapan tim meningkat', perspective: 'Learning & Growth' },
  { value: 'other', label: 'Perubahan lainnya', perspective: '' },
] as const;
const divisionOptions = [...new Set([...departments, ...organizationUnits.filter(unit => unit.id.startsWith('branch-')).map(unit => unit.name)])];
const money = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const emptyRole = (): Role => ({ department: '', pic: '', description: '', dueDate: '' });
const emptyInvestment = () => ({ name: '', category: categories[0], amount: '', dueDate: '', description: '', kind: '' as Budget['kind'], service: '', life: '12' });
const optionalNumber = (value: string) => value === '' ? null : Number(value);

export function ActivityPlan({ year, entity, activities, kpis, legacyCount, onSave, onDelete, onDirty }: Props) {
  const [draft, setDraft] = useState<Activity | null>(null);
  const [presentation, setPresentation] = useState<Activity[] | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [dirtyDraft, setDirtyDraft] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [role, setRole] = useState<Role>(emptyRole);
  const [investment, setInvestment] = useState(emptyInvestment);
  const [investmentDirty, setInvestmentDirty] = useState(false);
  const [investmentEditId, setInvestmentEditId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [directory, setDirectory] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const dialog = useRef<HTMLDialogElement>(null);
  const entries = activities.filter(item => item.year === year && item.entity === entity);
  useEffect(() => {
    if (draft && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [draft?.id]);
  useEffect(() => {
    if (!draft) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setDirectory('loading');
        const params = new URLSearchParams({ page: '1', page_size: '100', status: 'active', search });
        const base = import.meta.env.VITE_VOICE_API_URL || '/voice-api';
        const response = await fetch(`${base}/api/management/users?${params}`, { credentials: 'same-origin', signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.items)) throw new Error('directory unavailable');
        setUsers(result.items.filter((user: DirectoryUser) => user.user_id && user.is_active)); setDirectory('ready');
      } catch { if (!controller.signal.aborted) { setDirectory('unavailable'); setUsers([]); } }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [draft?.id, search]);
  const markDirty = () => { setDirtyDraft(true); onDirty(true); };
  const patch = (change: Partial<Activity>) => { setDraft(old => old && ({ ...old, ...change })); markDirty(); setError(''); };
  const resetInvestment = () => { setInvestment(emptyInvestment()); setInvestmentDirty(false); setInvestmentEditId(null); };
  const start = (item?: Activity) => { setDraft(item ? structuredClone(item) : { ...newActivity(year, entity), perspective: '' }); setStep(0); setRole(emptyRole()); resetInvestment(); setSearch(''); setNotice(''); setError(''); setDirtyDraft(false); setConfirmCancel(false); onDirty(false); };
  const close = () => { setDraft(null); setRole(emptyRole()); setError(''); setDirtyDraft(false); setConfirmCancel(false); onDirty(false); };
  const next = () => {
    if (!draft) return;
    if (step === 0 && (!draft.name.trim() || !draft.notes.trim() || !draft.target.trim())) { setError('Lengkapi rencana, penjelasan, dan hasil yang diharapkan.'); return; }
    if (step === 1 && (!draft.pic.trim() || !draft.ownerDivision)) { setError('Pilih atau isi PIC utama dan divisinya.'); return; }
    if (step === 2 && ((draft.patientTarget != null && (!Number.isInteger(draft.patientTarget) || draft.patientTarget < 0)) || (draft.revenueTarget != null && (!Number.isFinite(draft.revenueTarget) || draft.revenueTarget < 0)))) { setError('Target pasien harus berupa bilangan bulat dan target revenue tidak boleh negatif.'); return; }
    if (step === 3 && (role.department || role.description || role.dueDate || role.pic)) { setError('Tambahkan kontribusi yang sedang diisi atau kosongkan terlebih dahulu.'); return; }
    if (step === 4 && investmentDirty) { setError('Tambahkan kebutuhan yang sedang diisi atau kosongkan terlebih dahulu.'); return; }
    if (step === 5) {
      if (!draft.startDate || !draft.endDate || draft.endDate < draft.startDate || !draft.startDate.startsWith(`${year}-`) || !draft.endDate.startsWith(`${year}-`)) { setError(`Pilih tanggal mulai dan selesai yang berurutan di tahun ${year}.`); return; }
      if (role.department || role.description || role.dueDate || role.pic) { setError('Tambahkan kontribusi yang sedang diisi atau kosongkan terlebih dahulu.'); return; }
      onSave({ ...draft, name: draft.name.trim(), target: draft.target.trim(), notes: draft.notes.trim(), data: draft.data.trim(), suggestedPerspective: outcomes.find(item => item.value === draft.outcomeChange)?.perspective ?? '', from: Number(draft.startDate.slice(5, 7)), to: Number(draft.endDate.slice(5, 7)), volume: draft.patientTarget === undefined ? draft.volume : (draft.patientTarget ?? 0), price: draft.revenueTarget == null ? draft.price : 0 });
      close(); setNotice('Aktivitas dan ukuran keberhasilannya tersimpan sebagai draft.'); return;
    }
    setError(''); setStep(value => value + 1);
  };
  const changeInvestment = (change: Partial<ReturnType<typeof emptyInvestment>>) => { setInvestment(old => ({ ...old, ...change })); setInvestmentDirty(true); markDirty(); setError(''); };
  const saveInvestment = () => {
    if (!draft) return;
    const number = Number(investment.amount);
    if (!investment.name.trim() || investment.amount === '' || !Number.isFinite(number) || number < 0 || !investment.dueDate.startsWith(`${year}-`)) { setError(`Isi nama kebutuhan, nilai tidak negatif, dan tanggal target di tahun ${year}.`); return; }
    const month = Number(investment.dueDate.slice(5, 7));
    const service = investment.service ? Number(investment.service) : month;
    const life = Number(investment.life);
    if (investment.kind === 'asset' && (!Number.isInteger(service) || service < 1 || service > 12 || !Number.isInteger(life) || life < 1)) { setError('Isi bulan mulai penyusutan (1–12) dan masa manfaat yang valid.'); return; }
    const original = draft.budget.find(item => item.id === investmentEditId);
    const entry: Budget = { ...(original ?? newBudget()), name: investment.name.trim(), category: investment.category, amount: number, dueDate: investment.dueDate, description: investment.description.trim(), month, kind: investment.kind, service, life: investment.kind === 'asset' ? life : 12 };
    patch({ budget: original ? draft.budget.map(item => item.id === original.id ? entry : item) : [...draft.budget, entry] });
    resetInvestment();
  };
  return <div className="ea-activity-plan">
    <div className="ea-qa-header">
      <div><span className="ea-kicker">Activity plan · {year}</span><h3>Rencana menjadi aksi</h3><p>Susun aktivitas, pemilik, kolaborasi, dan target dalam satu alur.</p></div>
      {!draft && <div className="ea-qa-header-actions">
        {entries.some(item => item.notes.trim() || item.notesHtml?.trim()) && (
          <button type="button" onClick={() => setPresentation(entries)}>▷ Presentasikan semua</button>
        )}
        <button type="button" className="ea-primary" onClick={() => start()}>＋ Tambah aktivitas</button>
      </div>}
    </div>
    {presentation && <ActivitySlideshow year={year} activities={presentation} onClose={() => setPresentation(null)} />}
    {notice && <p role="status" className="ea-qa-status">{notice}</p>}
    {legacyCount > 0 && <p className="ea-qa-status">Ada {legacyCount} baris Activity Plan lama yang tetap tersimpan di draft browser. Baris lama belum otomatis menjadi proyek karena belum memiliki rincian PIC dan target.</p>}
    {draft && <dialog className="studio-window ea-qa-dialog" data-aurora-deck="v5" ref={dialog} aria-labelledby="ea-qa-dialog-title" onCancel={event => { event.preventDefault(); event.stopPropagation(); if (dirtyDraft) setConfirmCancel(true); else close(); }}>
      <header className="studio-window-header ea-qa-folder-header"><div className="studio-window-heading"><span className="studio-window-glyph lobby-folder-glyph" aria-hidden="true">◇</span><h2 id="ea-qa-dialog-title">{entries.some(item => item.id === draft.id) ? 'Edit Activity Plan' : 'Activity Plan'}</h2></div><span className="ea-qa-voice"><VoiceCommandToggle /></span><button type="button" className="studio-window-close" aria-label="Tutup dialog aktivitas" onClick={() => dirtyDraft ? setConfirmCancel(true) : close()}>×</button></header>
      <div className="ea-qa-editor">
      <nav className="ea-qa-steps" aria-label="Tahapan aktivitas">{steps.map((label, index) => <span key={label} aria-current={index === step ? 'step' : undefined}><b>{String(index + 1).padStart(2, '0')}</b>{label}</span>)}</nav>
      <div className="ea-qa-step" key={step}>
        {step === 0 && <><div className="ea-qa-question"><label htmlFor="qa-name">Rencana apa yang akan Anda lakukan di {year}?</label><small>Berikan highlight singkat agar mudah dikenali.</small><input id="qa-name" value={draft.name} maxLength={200} onChange={e => patch({ name: e.target.value })} /></div>
          <div className="ea-qa-question"><label htmlFor="qa-detail">Detailkan rencana Anda</label><ActivityNarrativeEditor text={draft.notes} html={draft.notesHtml} onChange={(notes, notesHtml) => patch({ notes, notesHtml })} /></div>
          <div className="ea-qa-question"><label htmlFor="qa-result">Apa yang diharapkan akan dicapai?</label><textarea id="qa-result" rows={3} value={draft.target} onChange={e => patch({ target: e.target.value })} placeholder="Hasil atau dampak yang diharapkan" /></div></>}
        {step === 1 && <><div className="ea-qa-question"><label htmlFor="qa-user-search">Siapa PIC utama proyek ini?</label><small>Cari dan pilih user aktif, lalu tentukan divisi pengaju.</small><div className="ea-qa-grid"><label>Cari user<input id="qa-user-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Cari nama atau username" /></label><label>Nama user<select value={draft.ownerUserId ?? ''} onChange={e => { const user = users.find(item => item.user_id === e.target.value); patch({ ownerUserId: user?.user_id ?? '', pic: user?.display_name || user?.username || '' }); }}><option value="">{!draft.ownerUserId && draft.pic ? `${draft.pic} (belum terhubung ke user)` : 'Pilih user'}</option>{draft.ownerUserId && !users.some(u => u.user_id === draft.ownerUserId) && <option value={draft.ownerUserId}>{draft.pic}</option>}{users.map(user => <option key={user.user_id} value={user.user_id}>{user.display_name || user.username} (@{user.username})</option>)}</select></label><label>Divisi PIC<select value={draft.ownerDivision ?? ''} onChange={e => patch({ ownerDivision: e.target.value })}><option value="">Pilih divisi</option>{divisionOptions.map(item => <option key={item}>{item}</option>)}</select></label></div>
          {directory === 'loading' && <small role="status">Memuat direktori user…</small>}{directory === 'unavailable' && <><small role="status">Direktori user tidak tersedia untuk akun ini. Isi nama manual untuk draft; nama belum terhubung ke user.</small><label>Nama PIC manual<input value={draft.ownerUserId ? '' : draft.pic} onChange={e => patch({ pic: e.target.value, ownerUserId: '' })} placeholder="Nama PIC" /></label></>}
          </div><div className="ea-qa-question"><label htmlFor="qa-kpi">Corporate KPI terkait <small>(opsional)</small></label><select id="qa-kpi" value={draft.kpi} onChange={e => patch({ kpi: e.target.value })}><option value="">Belum ditentukan</option>{kpis.map(kpi => <option key={kpi.id} value={kpi.id}>{kpi.name}</option>)}</select></div></>}
        {step === 2 && <><div className="ea-qa-question"><label htmlFor="qa-outcome">Perubahan apa yang paling ingin Anda lihat setelah kegiatan ini berjalan?</label><small>Opsional. Pilih hasil utama yang paling mendekati rencana Anda.</small><select id="qa-outcome" value={draft.outcomeChange ?? ''} onChange={e => patch({ outcomeChange: e.target.value })}><option value="">Belum ditentukan</option>{outcomes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></div><div className="ea-qa-question"><label htmlFor="qa-measure">Bagaimana Anda mengetahui bahwa perubahan tersebut sudah tercapai?</label><small>Opsional.</small><input id="qa-measure" value={draft.outcomeMeasure ?? ''} onChange={e => patch({ outcomeMeasure: e.target.value })} placeholder="Apa yang akan dilihat atau diukur?" /></div><div className="ea-qa-question"><label>Berapa hasil yang ingin dicapai?</label><small>Opsional. Isi target yang relevan; revenue adalah total selama periode aktivitas.</small><div className="ea-qa-grid"><label>Jumlah pasien (QTY)<input type="number" min="0" step="1" value={draft.patientTarget ?? ''} onChange={e => patch({ patientTarget: optionalNumber(e.target.value) })} placeholder="Tidak ditentukan" /></label><label>Target revenue (Rp juta)<input type="number" min="0" step="any" value={draft.revenueTarget ?? ''} onChange={e => patch({ revenueTarget: optionalNumber(e.target.value) })} placeholder="Tidak ditentukan" /></label></div><small>Untuk ukuran lain yang Anda tulis di atas, tambahkan kondisi awal dan target bila diperlukan.</small><div className="ea-qa-grid"><label>Kondisi saat ini<input value={draft.outcomeBaseline ?? ''} onChange={e => patch({ outcomeBaseline: e.target.value })} /></label><label>Yang ingin dicapai<input value={draft.outcomeTarget ?? ''} onChange={e => patch({ outcomeTarget: e.target.value })} /></label><label>Satuan<input value={draft.outcomeUnit ?? ''} onChange={e => patch({ outcomeUnit: e.target.value })} /></label><label>Target tercapai pada<input type="date" value={draft.outcomeDate ?? ''} onChange={e => patch({ outcomeDate: e.target.value })} /></label></div></div></>}
        {step === 3 && <><div className="ea-qa-question"><label>Apakah ada divisi atau unit lain yang terlibat?</label><small>Tambahkan setiap kontribusi dan target waktunya. Bagian ini boleh dikosongkan.</small><div className="ea-qa-support"><div className="ea-qa-grid"><label>Divisi / unit<select value={role.department} onChange={e => { setRole({ ...role, department: e.target.value }); markDirty(); }}><option value="">Pilih divisi / unit</option>{divisionOptions.map(item => <option key={item}>{item}</option>)}</select></label><label>Target selesai<input type="date" value={role.dueDate ?? ''} onChange={e => { setRole({ ...role, dueDate: e.target.value }); markDirty(); }} /></label></div><label>Rincian kegiatan<textarea rows={3} value={role.description} onChange={e => { setRole({ ...role, description: e.target.value }); markDirty(); }} placeholder="Apa yang akan dilakukan divisi ini?" /></label><button type="button" onClick={() => { if (!role.department || !role.description.trim() || !role.dueDate) { setError('Lengkapi divisi, rincian kegiatan, dan target selesai.'); return; } patch({ roles: [...draft.roles, { ...role, description: role.description.trim() }] }); setRole(emptyRole()); }}>＋ Tambah divisi terlibat</button></div>
          {draft.roles.map((item, index) => <div className="ea-qa-role" key={index}><div><strong>{item.department}</strong><p>{item.description}</p><small>Target selesai · {item.dueDate || 'Belum ditentukan'}</small></div><button type="button" onClick={() => patch({ roles: draft.roles.filter((_, i) => i !== index) })} aria-label={`Hapus kontribusi ${item.department}`}>Hapus</button></div>)}</div></>}
        {step === 4 && <div className="ea-qa-question"><label>Apa investasi atau anggaran yang dibutuhkan?</label><small>Opsional. Tambahkan setiap kebutuhan beserta estimasi dan target pengadaannya. Nilai menggunakan Rp juta.</small>
          <div className="ea-qa-support">
            <label>Nama kebutuhan<input value={investment.name} onChange={e => changeInvestment({ name: e.target.value })} /></label>
            <div className="ea-qa-grid"><label>Kategori<select value={investment.category} onChange={e => changeInvestment({ category: e.target.value })}>{categories.map(category => <option key={category}>{category}</option>)}</select></label><label>Estimasi nilai (Rp juta)<input type="number" min="0" step="any" value={investment.amount} onChange={e => changeInvestment({ amount: e.target.value })} /></label><label>Target pengadaan<input type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={investment.dueDate} onChange={e => changeInvestment({ dueDate: e.target.value })} /></label></div>
            <label>Rincian kebutuhan <small>(opsional)</small><textarea rows={2} value={investment.description} onChange={e => changeInvestment({ description: e.target.value })} placeholder="Jelaskan kegunaan atau rincian kebutuhan" /></label>
            <label>Perlakuan dalam proyeksi <small>(opsional)</small><select value={investment.kind} onChange={e => changeInvestment({ kind: e.target.value as Budget['kind'] })}><option value="">Belum dipetakan</option><option value="direct">Biaya langsung</option><option value="expense">Beban operasional</option><option value="asset">Investasi / aset</option></select></label>
            {investment.kind === 'asset' && <div className="ea-qa-grid"><label>Mulai penyusutan (bulan 1–12)<input type="number" min="1" max="12" value={investment.service} onChange={e => changeInvestment({ service: e.target.value })} placeholder="Sama dengan bulan pengadaan" /></label><label>Masa manfaat (bulan)<input type="number" min="1" step="1" value={investment.life} onChange={e => changeInvestment({ life: e.target.value })} /></label></div>}
            <small>Jika belum dipetakan, nilai tetap tersimpan tetapi belum masuk perhitungan P&amp;L. Aset dihitung sebagai investasi dan disusutkan sesuai masa manfaat.</small>
            <div className="ea-actions"><button type="button" onClick={saveInvestment}>{investmentEditId ? 'Simpan perubahan kebutuhan' : '＋ Tambah kebutuhan'}</button>{investmentDirty && <button type="button" onClick={resetInvestment}>Kosongkan</button>}</div>
          </div>
          {draft.budget.map(item => <div className="ea-qa-role" key={item.id}><div><strong>{item.name}</strong><p>{item.category} · Rp {money.format(item.amount)} juta</p><small>Target · {item.dueDate || `${months[item.month - 1]} ${year}`} · {item.kind === 'asset' ? 'Investasi / aset' : item.kind === 'direct' ? 'Biaya langsung' : item.kind === 'expense' ? 'Beban operasional' : 'Belum dipetakan'}</small>{item.description && <p>{item.description}</p>}</div><div className="ea-card-actions"><button type="button" onClick={() => { if (investmentDirty) { setError('Simpan atau kosongkan kebutuhan yang sedang diisi terlebih dahulu.'); return; } setInvestment({ name: item.name, category: item.category, amount: String(item.amount), dueDate: item.dueDate || `${year}-${String(item.month).padStart(2, '0')}-01`, description: item.description ?? '', kind: item.kind, service: String(item.service), life: String(item.life) }); setInvestmentEditId(item.id); setInvestmentDirty(true); }}>Edit</button><button type="button" onClick={() => { if (investmentEditId === item.id) resetInvestment(); patch({ budget: draft.budget.filter(entry => entry.id !== item.id) }); }}>Hapus</button></div></div>)}
          {draft.budget.length > 0 && <small>Total kebutuhan · Rp {money.format(draft.budget.reduce((sum, item) => sum + item.amount, 0))} juta</small>}
        </div>}
        {step === 5 && <><div className="ea-qa-question"><label>Kapan rencana kegiatan dilakukan?</label><small>Untuk draft RKAT ini, tanggal berada di tahun {year}.</small><div className="ea-qa-grid"><label>Mulai<input type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={draft.startDate ?? ''} onChange={e => patch({ startDate: e.target.value })} /></label><label>Selesai<input type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={draft.endDate ?? ''} onChange={e => patch({ endDate: e.target.value })} /></label></div></div>
          <div className="ea-qa-question"><label htmlFor="qa-data">Apakah ada data yang dibutuhkan untuk mendukung kegiatan?</label><small>Opsional. Jelaskan data, sumber, atau dukungan yang diperlukan.</small><textarea id="qa-data" rows={4} value={draft.data} onChange={e => patch({ data: e.target.value })} /></div>
          <div className="ea-qa-summary"><strong>Siap disimpan</strong><p>{draft.name} · {draft.pic} · {draft.ownerDivision}</p><small>{draft.roles.length} divisi/unit pendukung · {draft.budget.length} kebutuhan anggaran · Rp {money.format(draft.budget.reduce((sum, item) => sum + item.amount, 0))} juta · Target revenue {draft.revenueTarget == null ? 'belum ditentukan' : `Rp ${money.format(draft.revenueTarget)} juta`}</small></div></>}
      </div>
      </div>
      <footer className="ea-qa-dialog-footer">{error && <p className="ea-qa-error" role="alert">{error}</p>}{confirmCancel && <div className="ea-wizard-notice" role="alert"><p>Isian aktivitas belum disimpan. Batalkan perubahan?</p><button type="button" onClick={() => setConfirmCancel(false)}>Lanjut mengisi</button><button type="button" onClick={close}>Ya, batalkan</button></div>}
        <div className="ea-qa-actions"><button type="button" onClick={() => dirtyDraft ? setConfirmCancel(true) : close()}>Batal</button><div>{step > 0 && <button type="button" onClick={() => { setError(''); setStep(step - 1); }}>← Kembali</button>}<button type="button" className="ea-primary" onClick={next}>{step === steps.length - 1 ? 'Simpan aktivitas' : 'Lanjut →'}</button></div></div></footer>
    </dialog>}
    <div className="ea-qa-list ea-plan-list">{entries.length === 0 ? <p className="ea-wizard-empty">Belum ada aktivitas. Mulai dengan menambahkan rencana pertama.</p> : entries.map(item => <article className="ea-plan ea-kpi-card ea-qa-entry" key={item.id}><div className="ea-qa-entry-top"><h3>{item.name}</h3><div className="ea-card-actions"><button type="button" onClick={() => start(item)}>Edit</button>{deleteId === item.id ? <><button type="button" onClick={() => { onDelete(item.id); setDeleteId(null); setNotice('Aktivitas dihapus dari draft proyek.'); }}>Ya, hapus</button><button type="button" onClick={() => setDeleteId(null)}>Batal</button></> : <button type="button" aria-label={`Hapus aktivitas ${item.name}`} onClick={() => setDeleteId(item.id)}>Hapus</button>}</div></div><p className="ea-description">{item.target}</p><div className="ea-kpi-meta"><span>PIC · {item.pic || 'Belum ditentukan'}</span><span>Divisi · {item.ownerDivision || 'Belum ditentukan'}</span><span>Periode · {item.startDate && item.endDate ? `${item.startDate} – ${item.endDate}` : `${months[item.from - 1]} – ${months[item.to - 1]} ${year}`}</span><span>{item.roles.length} divisi/unit terlibat</span>{item.budget.length > 0 && <span>Anggaran · Rp {money.format(item.budget.reduce((sum, entry) => sum + entry.amount, 0))} juta</span>}{item.patientTarget != null && <strong>{money.format(item.patientTarget)} pasien</strong>}{item.revenueTarget != null && <strong>Rp {money.format(item.revenueTarget)} juta</strong>}</div></article>)}</div>
  </div>;
}
