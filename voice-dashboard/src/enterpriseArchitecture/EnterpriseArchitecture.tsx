import { eaRoutes } from '../menuAccess';
import { useEaDialogMotion } from './useEaDialogMotion';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useTheme } from '../theme/ThemeContext';
import { Maximize, Minimize, Pause, Play } from 'lucide-react';
import ThemeSwitcher from '../components/ThemeSwitcher';
import '../components/workspace-tools.css';
import { AnnualWizard } from './AnnualWizard';
import { ProjectManagement } from './ProjectManagement';
import { EaFolderHeader } from './EaFolderHeader';
import { readNavigation, writeNavigation } from '../navigationSession';
import { emptyProjectWorkspace } from './projectRecords';
import { supportProjectTasks } from './projectTimeline';
import { useEnterpriseWorkspace } from './workspaceRepository';
import { useEaDock } from './useEaDock';
import { TemplateBuilder, TemplateField } from './TemplateBuilder';
import { StrategyAtlas, nodes } from './StrategyAtlas';
import type { Workspace } from './StrategyAtlas';
import {
  annualTemplate, categories, consolidate, departments, entities,
  months, newActivity, newBudget, organizationUnits, perspectives, profitRows, projectProjection, scope, uid,
} from './model';
import type { Activity, Budget, KPI, Plan } from './model';
import './enterpriseArchitecture.css';

const navigation: { id: Workspace; title: string }[] = [
  { id: 'atlas', title: 'Strategy Atlas' }, ...nodes.slice(0, 2),
  nodes[2],
  { id: 'project-management', title: 'Project Management' },
  { id: 'project', title: 'Project P&L' },
];
const corporateDivisions: string[] = ['Legal', 'IT', 'Operasional', 'Business Development', 'Marketing', 'Finance Accounting', 'HC', 'SPI', 'Optik', 'SNM', 'Procurement', 'Logistik'];
const amount = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const format = (number: number) => amount.format(number);
const value = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
const numeric = (data: FormData, key: string) => Number(value(data, key));

function Text({ name, label, initial = '', type = 'text', min, max, step, required = false }: {
  name: string; label: string; initial?: string | number; type?: string; min?: number; max?: number; step?: string; required?: boolean;
}) {
  return <label>{label}<input name={name} type={type} defaultValue={initial} min={min} max={max} step={step} required={required} /></label>;
}
function Select({ name, label, options, initial, required = true }: {
  name: string; label: string; options: (string | [string, string])[]; initial?: string; required?: boolean;
}) {
  return <label>{label}<select name={name} defaultValue={initial} required={required}>{options.map(item => {
    const [id, text] = typeof item === 'string' ? [item, item] : item;
    return <option key={id} value={id}>{text}</option>;
  })}</select></label>;
}
function Table({ heads, rows }: { heads: string[]; rows: ReactNode[][] }) {
  return <div className="ea-table"><table><thead><tr>{heads.map(head => <th key={head} scope="col">{head}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>) :
      <tr><td colSpan={heads.length}>Belum ada data.</td></tr>}</tbody></table></div>;
}
function Pnl({ projection }: { projection: ReturnType<typeof projectProjection> }) {
  const rows = profitRows(projection.rows);
  const total = rows[rows.length - 1];
  return <>
    <dl className="ea-finance-metrics">{[['Revenue', total.revenue], ['EBITDA', total.ebitda], ['EBIT', total.profit], ['CAPEX', total.capex]].map(([label, number]) =>
      <div key={label}><dt>{label}</dt><dd>{format(Number(number))}</dd></div>)}</dl>
    {!!projection.pending && <p role="status">Rp {format(projection.pending)} juta belum dipetakan ke COA.</p>}
    <Table heads={['Bulan', 'Revenue', 'Biaya langsung', 'Gross profit', 'Beban', 'EBITDA', 'Penyusutan', 'EBIT', 'CAPEX']}
      rows={rows.map((r, i) => [months[i] ?? 'Total', ...[r.revenue, r.direct, r.gross, r.expense, r.ebitda, r.depr, r.profit, r.capex].map(format)])} />
  </>;
}
function BudgetFields() {
  return <><Text name="name" label="Kebutuhan" required /><Select name="category" label="Kategori" options={categories} />
    <Text name="month" label="Bulan" type="number" min={1} max={12} initial={1} required />
    <Text name="amount" label="Rp juta" type="number" min={0} step="any" required /></>;
}
function budgetFrom(data: FormData): Budget {
  return { ...newBudget(), name: value(data, 'name'), category: value(data, 'category'), month: numeric(data, 'month'), amount: numeric(data, 'amount') };
}
const updateById = <T extends { id: string }>(items: T[], item: T) =>
  items.some(old => old.id === item.id) ? items.map(old => old.id === item.id ? item : old) : [...items, item];

function ActivityWizard({ initial, kpis, onSave, onCancel }: {
  initial: Activity; kpis: KPI[]; onSave: (activity: Activity) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const titles = ['Apa yang ingin dicapai?', 'Apakah menghasilkan pendapatan?', 'Kontribusi dan kebutuhan data', 'Kebutuhan anggaran', 'Review business case'];
  function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const data = new FormData(event.currentTarget);
    if (step === 0) setDraft(old => ({ ...old, name: value(data, 'name'), kpi: value(data, 'kpi'), pic: value(data, 'pic'), target: value(data, 'target'), perspective: value(data, 'perspective'), notes: value(data, 'notes'), notesHtml: value(data, 'notes') === old.notes ? old.notesHtml : undefined }));
    if (step === 1) {
      const from = numeric(data, 'from'), to = numeric(data, 'to');
      if (to < from) { setError('Bulan selesai harus sama atau setelah bulan mulai.'); return; }
      setDraft(old => ({ ...old, from, to, volume: numeric(data, 'volume'), price: numeric(data, 'price'), cost: numeric(data, 'cost') }));
    }
    if (step === 4) { onSave(draft); return; }
    setStep(step + 1);
  }
  return <section className="ea-panel" aria-label="Activity Plan Q&A">
    <h2>Activity Plan · Q&A {step + 1}/5</h2><p>{titles[step]}</p>
    <form key={step} onSubmit={next}>
      {step === 0 && <div className="ea-fields"><Text name="name" label="Nama aktivitas" initial={draft.name} required />
        <Select name="kpi" label="Corporate KPI" initial={draft.kpi} options={[['', 'Pilih KPI'], ...kpis.map(k => [k.id, k.name] as [string, string])]} />
        <Text name="pic" label="PIC" initial={draft.pic} required /><Text name="target" label="Hasil atau KPI unit" initial={draft.target} required />
        <Select name="perspective" label="Perspektif Balanced Scorecard" initial={draft.perspective} options={perspectives} />
        <label>Deskripsi<textarea name="notes" defaultValue={draft.notes} /></label></div>}
      {step === 1 && <div className="ea-fields">{([
        ['volume', 'Volume pasien', draft.volume, undefined], ['price', 'Pendapatan per pasien (Rp juta)', draft.price, 'any'],
        ['cost', 'Biaya per pasien (Rp juta)', draft.cost, 'any'],
      ] as const).map(([name, label, initial, increment]) => <Text key={name} name={name} label={label} initial={initial} type="number" min={0} step={increment} required />)}
        <Text name="from" label="Bulan mulai" initial={draft.from} type="number" min={1} max={12} required />
        <Text name="to" label="Bulan selesai" initial={draft.to} type="number" min={1} max={12} required /></div>}
      {step === 2 && <label>Kebutuhan data<textarea value={draft.data} onChange={e => setDraft({ ...draft, data: e.target.value })} /></label>}
      {step === 4 && <><p>{draft.name} · {draft.pic} · {draft.target}</p><p>{draft.roles.length} kontribusi · {draft.budget.length} item anggaran</p></>}
      {error && <p role="alert">{error}</p>}
      <div className="ea-actions"><button type="button" onClick={onCancel}>Batal</button>
        {step > 0 && <button type="button" onClick={() => setStep(step - 1)}>Back</button>}
        <button type="submit">{step === 4 ? 'Simpan activity' : 'Next →'}</button></div>
    </form>
    {step === 2 && <>
      <form className="ea-fields" onSubmit={e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        setDraft({ ...draft, roles: [...draft.roles, { department: value(data, 'department'), pic: value(data, 'pic'), description: value(data, 'description') }] }); e.currentTarget.reset();
      }}><Select name="department" label="Departemen" options={departments} /><Text name="pic" label="PIC pendukung" required />
        <Text name="description" label="Kontribusi" required /><button>Tambah kontribusi</button></form>
      <Table heads={['Departemen', 'PIC', 'Kontribusi', 'Aksi']} rows={draft.roles.map((r, i) => [r.department, r.pic, r.description,
        <button onClick={() => setDraft({ ...draft, roles: draft.roles.filter((_, j) => i !== j) })}>Hapus</button>])} />
    </>}
    {step === 3 && <>
      <form className="ea-fields" onSubmit={e => { e.preventDefault(); setDraft({ ...draft, budget: [...draft.budget, budgetFrom(new FormData(e.currentTarget))] }); e.currentTarget.reset(); }}>
        <BudgetFields /><button>Tambah ke grid</button>
      </form>
      <Table heads={['Kebutuhan', 'Kategori', 'Bulan', 'Rp juta', 'Aksi']} rows={draft.budget.map(b => [b.name, b.category, months[b.month - 1], format(b.amount),
        <button onClick={() => setDraft({ ...draft, budget: draft.budget.filter(other => other.id !== b.id) })}>Hapus</button>])} />
    </>}
  </section>;
}

export default function EnterpriseArchitecture({ authorizedRoutes, organizationName, onExit, userId, userName, preparing = false, intro = false, returning }: { authorizedRoutes: string[]; organizationName?: string; onExit: () => void; userId?: string; userName?: string; preparing?: boolean; intro?: boolean; returning?: 'travel' | 'handoff' | null }) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const { isStaticTheme } = useTheme();
  const workspace = useEnterpriseWorkspace();
  const { data, setData } = workspace;
  const canOpen = (id: Workspace) => id === 'atlas' || authorizedRoutes.includes(eaRoutes[id] ?? '');
  const [page, setPage] = useState<Workspace>(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem('coreanalytics:ea-page') || 'null');
      const allowed: Workspace[] = ['atlas', 'renstra', 'kpi', 'annual', 'project-management'];
      return stored?.userId === userId && allowed.includes(stored.page) && canOpen(stored.page) ? stored.page : 'atlas';
    } catch { return 'atlas'; }
  });
  useEffect(() => {
    if (!userId || preparing) return;
    try { sessionStorage.setItem('coreanalytics:ea-page', JSON.stringify({ userId, page })); } catch { /* Storage is optional. */ }
  }, [page, userId, preparing]);
  const [selectedYear, setYear] = useState(() => { try { const saved = JSON.parse(sessionStorage.getItem('coreanalytics:ea-context') || 'null'); return saved?.userId === userId && Number.isInteger(saved.year) ? saved.year : 2027; } catch { return 2027; } });
  const start = data.renstraStart ?? 2027;
  const year = selectedYear >= start && selectedYear <= start + 4 ? selectedYear : start;
  const [entity, setEntity] = useState('corporate');
  const [annualDivision, setAnnualDivision] = useState(() => { try { const saved = JSON.parse(sessionStorage.getItem('coreanalytics:ea-context') || 'null'); return saved?.userId === userId && typeof saved.division === 'string' && organizationUnits.some(unit => unit.id === saved.division && unit.id.startsWith('div-')) ? saved.division : ''; } catch { return ''; } });
  useEffect(() => { if (!userId || preparing) return; try { sessionStorage.setItem('coreanalytics:ea-context', JSON.stringify({ userId, year: selectedYear, division: annualDivision })); } catch { /* Storage is optional. */ } }, [userId, preparing, selectedYear, annualDivision]);
  const [selection, setSelection] = useState(entities.map(item => item.id));
  const [combined, setCombined] = useState(false);
  const [motion, setMotion] = useState(true);
  const [hidden, setHidden] = useState(document.hidden);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'plan' | 'kpi'; id: string; name: string } | null>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [templateError, setTemplateError] = useState('');
  const [deleteMessage, setDeleteMessage] = useState('');
  const [planEditor, setPlanEditor] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planDirty, setPlanDirty] = useState(false);
  const [restoredPlan] = useState(() => readNavigation<{open?:boolean;id?:string;year?:number}>('ea-renstra-editor',userId));
  const planRestorePending = useRef(!!restoredPlan?.open);
  const planDialog = useRef<HTMLDialogElement>(null);
  const planOrigin = useRef<DOMRect | null>(null);
  const planBounds = useRef<DOMRect | null>(null);
  const planAnimations = useRef<Animation[]>([]);
  const planClosing = useRef(false);
  const [kpiEditor, setKpiEditor] = useState(false);
  const [kpi, setKpi] = useState<KPI | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [project, setProject] = useState('');
  const [unitStep, setUnitStep] = useState(0);
  const shell = useRef<HTMLElement>(null);
  const [isFullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === document.documentElement
      || (shell.current !== null && document.fullscreenElement === shell.current));
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);
  const scroll = useRef<HTMLElement>(null);
  const workspaceTitle = useRef<HTMLHeadingElement>(null);
  const atlasOrigin = useRef<Workspace>('annual');
  const dock = useEaDock(scroll, motion && !isStaticTheme && !hidden && !preparing && !returning);
  useEffect(() => {
    if (!planRestorePending.current || workspace.status === 'loading' || preparing) return;
    planRestorePending.current = false;
    if (!restoredPlan || page !== 'renstra' || restoredPlan.year !== year) return;
    const existing = restoredPlan.id ? data.plans.find(item => item.id === restoredPlan.id && item.year === year) : null;
    if (!restoredPlan.id || existing) { setPlan(existing ?? null); setPlanEditor(true); }
  }, [workspace.status,preparing,page,year,data.plans,restoredPlan]);
  useEffect(() => { if (!planRestorePending.current && !preparing) writeNavigation('ea-renstra-editor',userId,{open:planEditor,id:plan?.id,year}); }, [userId,year,planEditor,plan,preparing]);
  useEffect(() => { if (!planEditor) setPlanDirty(false); },[planEditor]);
  useEffect(() => { if (!planDirty) return; const warn = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue=''; }; window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn); },[planDirty]);

  useLayoutEffect(() => {
    const dialog = planDialog.current;
    if (!planEditor || !dialog || dialog.open) return;
    planClosing.current = false;
    dialog.showModal();
    const from = planOrigin.current;
    const to = dialog.getBoundingClientRect();
    planBounds.current = to;
    if (!from || !to.width || !to.height || !motion || isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const panel = dialog.animate([
      { transformOrigin: '0 0', transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: .55 },
      { transformOrigin: '0 0', transform: 'translate(0, 0) scale(1)', opacity: 1 },
    ], { duration: 467, easing: 'cubic-bezier(.22,.72,.2,1)', fill: 'both' });
    const shade = getComputedStyle(dialog, '::backdrop');
    const backdrop = dialog.animate([
      { backgroundColor: 'rgba(0,5,14,0)', backdropFilter: 'blur(0px)' },
      { backgroundColor: shade.backgroundColor, backdropFilter: shade.backdropFilter },
    ], { duration: 467, easing: 'cubic-bezier(.22,.72,.2,1)', fill: 'both', pseudoElement: '::backdrop' });
    planAnimations.current = [panel, backdrop];
  }, [planEditor, motion, isStaticTheme]);

  const closePlanEditor = () => {
    const dialog = planDialog.current;
    if (planClosing.current) return;
    planClosing.current = true;
    const finish = () => { setPlanEditor(false); setPlan(null); setPlanDirty(false); planClosing.current = false; };
    if (!dialog || !motion || isStaticTheme || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !planOrigin.current) { finish(); return; }
    const rect = planBounds.current;
    const origin = planOrigin.current;
    if (!rect || !rect.width || !rect.height) { finish(); return; }
    const panelStyle = getComputedStyle(dialog);
    const backdropStyle = getComputedStyle(dialog, '::backdrop');
    const panelStart = { transform: panelStyle.transform, opacity: panelStyle.opacity };
    const backdropStart = { backgroundColor: backdropStyle.backgroundColor, backdropFilter: backdropStyle.backdropFilter };
    planAnimations.current.forEach(animation => animation.cancel());
    const panel = dialog.animate([
      { ...panelStart, transformOrigin: '0 0' },
      { transformOrigin: '0 0', transform: `translate(${origin.left - rect.left}px, ${origin.top - rect.top}px) scale(${origin.width / rect.width}, ${origin.height / rect.height})`, opacity: .55 },
    ], { duration: 320, easing: 'cubic-bezier(.4,0,.78,.28)', fill: 'both' });
    const backdrop = dialog.animate([
      backdropStart,
      { backgroundColor: 'rgba(0,5,14,0)', backdropFilter: 'blur(0px)' },
    ], { duration: 320, easing: 'cubic-bezier(.4,0,.78,.28)', fill: 'both', pseudoElement: '::backdrop' });
    planAnimations.current = [panel, backdrop];
    void panel.finished.then(finish, finish);
  };

  const animateDeleteClose = useEaDialogMotion(deleteDialog, !!deleteTarget);
  const closeDeleteDialog = () => animateDeleteClose(() => { deleteDialog.current?.close(); setDeleteTarget(null); });

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => { scroll.current?.scrollTo(0, 0); workspaceTitle.current?.focus(); }, [page]);

  useEffect(() => {
    if (workspace.status !== 'ready' || !workspace.canEdit || !authorizedRoutes.includes('ea_project_management')) return;
    const needsImport = [...data.activities, ...(data.independentProjects ?? [])].some(item => item.roles?.some(role => role.description?.trim()) && !data.projectWorkspaces?.[item.id]?.supportImported);
    if (!needsImport) return;
    setData(old => {
      const projectTasks = { ...old.projectTasks }, projectWorkspaces = { ...old.projectWorkspaces };
      for (const item of [...old.activities, ...(old.independentProjects ?? [])]) {
        if (!item.roles?.some(role => role.description?.trim()) || projectWorkspaces[item.id]?.supportImported) continue;
        const existing = projectTasks[item.id] ?? [];
        projectTasks[item.id] = [...existing, ...supportProjectTasks(item).filter(task => !existing.some(row => row.id === task.id))];
        projectWorkspaces[item.id] = { ...(projectWorkspaces[item.id] ?? emptyProjectWorkspace), supportImported: true };
      }
      return { ...old, projectTasks, projectWorkspaces };
    });
  }, [workspace.status, workspace.canEdit, data, setData, authorizedRoutes]);

  const plans = data.plans.filter(item => item.year === year);
  const kpis = data.kpis.filter(item => item.year === year);
  const projects = data.activities.filter(item => item.year === year);
  const allProjects = [...projects, ...(data.independentProjects ?? []).filter(item => item.year === year).map(item => ({ ...item, source:'independent' as const }))];
  const cascade = data.cascade.filter(item => item.year === year);
  const key = scope(year, entity);
  const regular = data.regular[key] ?? [];
  const template = data.templates[year] ?? annualTemplate();
  const published = data.published.includes(year);
  const revision = data.templateDrafts?.[year];
  const editorTemplate = revision ?? template;
  const budgetLines = [...regular, ...projects.filter(item => item.entity === entity).flatMap(item => item.budget)];
  const selectedProject = allProjects.find(item => item.id === project) ?? allProjects[0];
  const section = template[Math.min(unitStep, template.length - 1)];
  const navigate = (target: Workspace, origin?: Element) => {
    if (!canOpen(target) || target === page) return;
    if (page === 'atlas') atlasOrigin.current = target;
    const atlasTarget = target === 'atlas' ? (nodes.some(node => node.id === page) ? page : atlasOrigin.current) : undefined;
    dock.run(() => {
      setActivity(null);
      setDeleteMessage('');
      setPlanEditor(false);
      setPlan(null);
      setKpiEditor(false);
      setKpi(null);
      if (target === 'finance' && !entities.some(item => item.id === entity)) setEntity('corporate');
      setPage(target);
    }, target === 'atlas' || (page === 'project' && target === 'project-management') ? 'back' : 'forward', 'page', page === 'atlas' ? origin : undefined, atlasTarget);
  };
  const saveTemplate = (next: typeof template) => setData(old => (published || !!old.templateDrafts?.[year])
    ? { ...old, templateDrafts: { ...old.templateDrafts, [year]: next } }
    : { ...old, templates: { ...old.templates, [year]: next } });
  const mapBudget = (id: string, patch: Partial<Budget>) => setData(old => ({
    ...old, regular: { ...old.regular, [key]: regular.map(b => b.id === id ? { ...b, ...patch } : b) },
    activities: old.activities.map(a => ({ ...a, budget: a.budget.map(b => b.id === id ? { ...b, ...patch } : b) })),
  }));
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement === document.documentElement || document.fullscreenElement === shell.current) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { /* The workspace remains available in the app shell. */ }
  };
  const paused = !motion || isStaticTheme || hidden;
  const animationLabel = isStaticTheme ? (en ? 'Static theme' : 'Tema statis')
    : motion ? (en ? 'Pause animation' : 'Jeda animasi') : (en ? 'Resume animation' : 'Lanjutkan animasi');
  const fullscreenLabel = isFullscreen ? (en ? 'Exit fullscreen' : 'Keluar dari layar penuh')
    : (en ? 'Fullscreen' : 'Layar penuh');
  const nav = navigation.find(item => item.id === page);
  return <section ref={shell} className="ea-shell" data-motion={!paused ? 'on' : 'off'} data-preparing={preparing || undefined} data-intro={intro || undefined} data-returning={returning || undefined} aria-label="Enterprise Architecture" aria-hidden={preparing || undefined}>
    <div className="ea-atmosphere" aria-hidden="true"><div className="ea-meteors"><i /><i /><i /></div></div>
    <main className="ea-main" ref={scroll}>
      <header className="ea-toolbar"><span className="ea-kicker">Enterprise Architecture{organizationName&&<small className="ea-organization">{organizationName}</small>}</span><div className="ea-actions lobby-command-tools lobby-quick-tools">
        <label>{en ? 'RKAT year' : 'Tahun RKAT'}<select value={year} onChange={e => { setYear(Number(e.target.value)); setPlanEditor(false); setPlan(null); setKpi(null); setActivity(null); setUnitStep(0); }}>
          {Array.from({ length: 5 }, (_, i) => start + i).map(y => <option key={y}>{y}</option>)}</select></label>
        <div className="ea-toolbar-icons">
          <div className="lobby-theme-switcher" title={en ? 'Appearance' : 'Tampilan'}>
            <ThemeSwitcher compact align="right" menuZIndex={12050} />
          </div>
          <button type="button" className="studio-header-button" aria-label={animationLabel} title={animationLabel}
            disabled={isStaticTheme} onClick={() => setMotion(!motion)}>
            {motion && !isStaticTheme ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
          </button>
          <button type="button" className="studio-header-button" aria-label={fullscreenLabel} title={fullscreenLabel}
            onClick={() => void fullscreen()}>
            {isFullscreen ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
          </button>
        </div>
        <button type="button" className="studio-header-button ea-lobby-exit" disabled={workspace.pending} onClick={() => { dock.cancel(); if (document.fullscreenElement === document.documentElement || document.fullscreenElement === shell.current) void document.exitFullscreen(); onExit(); }}>{en ? 'Back to Lobby' : 'Kembali ke Lobby'}</button>
      </div></header>
      {preparing ? <StrategyAtlas canOpen={canOpen} year={year} start={start} paused={paused} counts={[plans.length, kpis.length, projects.length, cascade.length]} onNavigate={navigate} /> : workspace.status === 'loading' ? <p role="status">Memuat workspace PostgreSQL…</p> :
        workspace.status === 'unavailable' || !workspace.canEdit ? <div className="ea-actions">
          <p role="alert">Workspace PostgreSQL belum bisa dibuka.</p><button type="button" onClick={workspace.reloadData}>Coba lagi</button>
        </div> : <>
      {(workspace.status === 'conflict' || workspace.status === 'failed') && <div className="ea-actions ea-workspace-storage">
        <p role="status">{workspace.status === 'conflict' ? 'Ada versi yang lebih baru di database. Memuat versi terbaru akan membuang perubahan yang belum tersimpan.' :
          'Perubahan belum tersimpan. Coba simpan kembali.'}</p>
        {workspace.status === 'failed' && <button type="button" onClick={workspace.retrySave}>Coba simpan lagi</button>}
        {(workspace.status === 'conflict' || workspace.status === 'failed') && <button type="button" onClick={workspace.reloadData}>Buang perubahan dan muat versi database</button>}
      </div>}
      {page === 'atlas' ? <StrategyAtlas canOpen={canOpen} year={year} start={start} paused={paused} counts={[plans.length, kpis.length, projects.length, cascade.length]} onNavigate={navigate} /> :
        <div className="ea-workspace" key={page}>
          {page !== 'annual' && page !== 'project-management' && <header className="ea-workspace-heading">
            <div><button className="ea-atlas-link" type="button" onClick={() => navigate('atlas')}>Strategy Atlas</button>
              <h1 tabIndex={-1} ref={workspaceTitle}>{page === 'renstra' ? 'From Dream to Vision' : nav?.title}</h1>
              {page === 'renstra' && <p className="ea-renstra-invitation"><span className="ea-renstra-subtitle-label">{en ? 'Strategic Plan' : 'Renstra'}</span><span aria-hidden="true"> · </span>{en ? 'Five-year direction' : 'Arah lima tahun'}</p>}</div>
            <span>{year} · RKAT</span>
          </header>}
          {page === 'renstra' && <>
            <div className="ea-renstra-period"><div className="ea-period-head"><div><h2>{en ? 'Period' : 'Periode'} {start}–{start + 4}</h2><p>{en ? 'Select a year to view its objectives.' : 'Pilih tahun untuk melihat sasarannya.'}</p></div><label>{en ? 'Plan start' : 'Awal Renstra'}<input aria-label={en ? 'Plan start' : 'Awal Renstra'} type="number" min={2000} max={2096} value={start}
              onChange={e => { const next = e.target.valueAsNumber; if (next >= 2000 && next <= 2096) { setData(old => ({ ...old, renstraStart: next })); setYear(next); setPlanEditor(false); setPlan(null); } }} /></label></div>
              <div className="ea-timeline">{Array.from({ length: 5 }, (_, i) => start + i).map(y =>
                <button aria-pressed={year === y} key={y} onClick={() => { setYear(y); setPlanEditor(false); setPlan(null); }}>{y}<small>{data.plans.filter(p => p.year === y).length} {en ? 'objectives' : 'sasaran'}</small></button>)}</div></div>
            <section className="ea-panel ea-renstra-objectives">
              <div className="ea-period-head"><h2>{en ? 'Objectives' : 'Sasaran'} {year}</h2><button type="button" className="ea-primary" onClick={event => { planOrigin.current = event.currentTarget.getBoundingClientRect(); setPlan(null); setPlanEditor(true); }}>+ {en ? 'Add objective' : 'Tambah sasaran'}</button></div>
              {deleteMessage && <p role="status">{deleteMessage}</p>}
              <div className="ea-plan-layout"><div className="ea-plan-list">{!plans.length && <p>{en ? 'No objectives for this year yet.' : 'Belum ada sasaran untuk tahun ini.'}</p>}{plans.map(p => <article className="ea-plan" key={p.id}>
                <div><h3>{p.subject}</h3><div className="ea-card-actions"><button type="button" onClick={event => { planOrigin.current = event.currentTarget.getBoundingClientRect(); setPlan(p); setPlanEditor(true); }}>Edit</button>
                  <button type="button" aria-label={`Hapus sasaran ${p.subject}`} onClick={() => {
                    if (data.kpis.some(item => item.plan === p.id)) { setDeleteMessage('Sasaran masih digunakan oleh Corporate KPI. Hapus atau pindahkan KPI terkait terlebih dahulu.'); return; }
                    setDeleteMessage('');
                    setDeleteTarget({ kind: 'plan', id: p.id, name: p.subject });
                  }}>Hapus</button></div></div>
                <p className="ea-description">{p.description}</p>
              </article>)}</div><aside className="ea-year-summary">
                <span>{en ? 'Year' : 'Tahun'} {year}</span><strong>{plans.length}</strong><p>{en ? 'Strategic objectives' : 'Sasaran strategis'}</p><strong>{kpis.length}</strong><p>Corporate KPI</p>
                {canOpen('kpi') && <button type="button" onClick={() => navigate('kpi')}>Corporate KPI →</button>}
              </aside></div>
              {planEditor && <dialog ref={planDialog} className="ea-renstra-dialog ea-folder-dialog" aria-labelledby="ea-renstra-dialog-title" onCancel={event => { event.preventDefault(); event.stopPropagation(); }}>
                <EaFolderHeader titleId="ea-renstra-dialog-title" title={plan ? (en ? 'Edit objective' : 'Edit sasaran') : (en ? 'Add objective' : 'Tambah sasaran')} context={`${en ? 'Strategic Plan' : 'Renstra'} · ${year}`} closeLabel={en ? 'Close' : 'Tutup'} onClose={closePlanEditor} />
                <form key={plan?.id ?? year} className="ea-fields ea-edit-form" onChange={() => setPlanDirty(true)} onSubmit={e => {
                e.preventDefault(); if (planClosing.current) return; const form = new FormData(e.currentTarget);
                const item = { id: plan?.id ?? uid(), year, subject: value(form, 'subject'), description: value(form, 'description'), pic: plan?.pic ?? '' };
                setData(old => ({ ...old, plans: updateById(old.plans, item) })); closePlanEditor();
              }}><Text name="subject" label={en ? 'Objective' : 'Sasaran'} initial={plan?.subject} required /><label>{en ? 'Description' : 'Deskripsi'}<textarea name="description" rows={5} defaultValue={plan?.description} required /></label><div className="ea-actions"><button type="button" onClick={closePlanEditor}>{en ? 'Cancel' : 'Batal'}</button><button className="ea-primary">{plan ? (en ? 'Save changes' : 'Simpan perubahan') : (en ? 'Save objective' : 'Simpan sasaran')}</button></div></form></dialog>}
            </section>
          </>}
          {page === 'kpi' && <section className="ea-panel ea-renstra-objectives">
            <div className="ea-period-head"><div><h2>Corporate KPI · {year}</h2><p>Target organisasi berdasarkan sasaran Renstra.</p></div>
              {<button type="button" className="ea-primary" disabled={!plans.length} onClick={() => { setKpi(null); setKpiEditor(true); }}>+ Tambah KPI</button>}</div>
            {!plans.length && <p>Tambahkan sasaran Renstra untuk tahun ini dahulu.</p>}
            
            {deleteMessage && <p role="status">{deleteMessage}</p>}
            <div className="ea-plan-layout"><div className="ea-plan-list">
              {!kpis.length && <p>Belum ada Corporate KPI untuk tahun ini.</p>}
              {kpis.map(item => <article className="ea-plan ea-kpi-card" key={item.id}>
                <div><h3>{item.name}</h3><div className="ea-card-actions"><button type="button"  onClick={() => { setKpi(item); setKpiEditor(true); }}>Edit</button>
                  <button type="button"  aria-label={`Hapus KPI ${item.name}`} onClick={() => {
                    if (data.activities.some(activity => activity.kpi === item.id)) { setDeleteMessage('KPI masih digunakan oleh activity. Hapus atau ubah activity terkait terlebih dahulu.'); return; }
                    setDeleteMessage('');
                    setDeleteTarget({ kind: 'kpi', id: item.id, name: item.name });
                  }}>Hapus</button></div></div>
                <p className="ea-description">{item.note}</p>
                <div className="ea-kpi-meta"><span>Renstra · {plans.find(p => p.id === item.plan)?.subject ?? '—'}</span><span>Divisi · {item.pic || '—'}</span><strong>Target · {item.target ? `${item.target} ${item.unit}` : 'Kualitatif'}</strong></div>
              </article>)}
            </div><aside className="ea-year-summary"><span>Tahun {year}</span><strong>{kpis.length}</strong><p>Corporate KPI</p><strong>{plans.length}</strong><p>Sasaran Renstra</p>
              {canOpen('renstra') && <button type="button" onClick={() => navigate('renstra')}>← Renstra</button>}</aside></div>
            {kpiEditor && plans.length > 0 && <form key={kpi?.id ?? year} className="ea-fields ea-edit-form ea-kpi-form" onSubmit={e => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              const item = { id: kpi?.id ?? uid(), year, plan: value(f, 'plan'), name: value(f, 'name'), note: value(f, 'note'), target: value(f, 'target'), unit: value(f, 'unit'), pic: value(f, 'pic') };
              setData(old => ({ ...old, kpis: updateById(old.kpis, item) })); e.currentTarget.reset(); setKpi(null); setKpiEditor(false);
            }}><Select name="plan" label="Renstra" initial={kpi?.plan} options={plans.map(p => [p.id, p.subject])} />
              <Text name="name" label="Nama KPI" initial={kpi?.name} required /><label>Deskripsi<textarea name="note" rows={3} defaultValue={kpi?.note} /></label>
              <Text name="target" label="Target" initial={kpi?.target} /><Text name="unit" label="Satuan" initial={kpi?.unit} />
              <Select name="pic" label="Divisi PIC" initial={kpi?.pic ?? ''} options={[['', 'Pilih divisi'], ...corporateDivisions.map(d => [d, d] as [string, string]), ...(kpi?.pic && !corporateDivisions.includes(kpi.pic) ? [[kpi.pic, kpi.pic] as [string, string]] : [])]} />
              <div className="ea-actions"><button>Simpan KPI</button><button type="button" onClick={() => { setKpi(null); setKpiEditor(false); }}>Batal</button></div>
            </form>}
          </section>}
          {page === 'template' && <>
            <section className="ea-panel"><h2>Template tahunan · {year}</h2>
              <p>{revision && published ? 'Draft revisi · template terbit tetap digunakan untuk pengisian' : published ? 'Diterbitkan untuk seluruh unit dan divisi · demo' : 'Draft template bersama · demo'}</p>
              <div className="ea-actions">{canOpen('annual') && <button onClick={() => navigate('annual')}>Buka pengisian RKAT →</button>}
                {published && !revision && <button type="button" onClick={() => setData(old => ({ ...old, templateDrafts: { ...old.templateDrafts, [year]: structuredClone(template) } }))}>Buat draft revisi</button>}
                {(!published || revision) && <button onClick={() => {
                  const invalid = !editorTemplate.length || editorTemplate.some(section => !section.title.trim() || section.groups.some(group =>
                    !group.title.trim() || !group.fields.length || group.fields.some(field =>
                      !field.label.trim() || (field.type === 'select' && !(field.options ?? []).some(option => option.trim())) ||
                      (field.min != null && field.min !== '' && field.max != null && field.max !== '' && Number(field.min) > Number(field.max)) ||
                      (field.type === 'integer' && [field.min, field.max].some(n => n != null && n !== '' && !Number.isInteger(Number(n)))))));
                  if (invalid) { setTemplateError('Lengkapi nama komponen, subtemplate, kolom, pilihan dropdown, dan batas angka yang valid.'); return; }
                  setTemplateError('');
                  setData(old => {
                    const drafts = { ...old.templateDrafts };
                    delete drafts[year];
                    return { ...old, templates: { ...old.templates, [year]: structuredClone(editorTemplate) },
                      templateDrafts: drafts, published: old.published.includes(year) ? old.published : [...old.published, year] };
                  });
                }}>Terbitkan template demo</button>}</div>
              {templateError && <p role="alert">{templateError}</p>}
            </section>
            <TemplateBuilder sections={editorTemplate} published={published && !revision} onChange={saveTemplate} />

          </>}
          {(['unit', 'activity', 'budget', 'coa'] as Workspace[]).includes(page) && <section className="ea-panel ea-scope">
            <label>Enterprise / Corporate / Cabang<select value={entity} onChange={e => { setEntity(e.target.value); setActivity(null); setUnitStep(0); }}>
              {organizationUnits.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
            {entity === 'corporate' && <p>Corporate · Divisi dan departemen simulasi · {departments.join(', ')}</p>}
          </section>}
          {page === 'annual' && <AnnualWizard key={year} userId={userId} year={year} entity={annualDivision} scopeKey={scope(year, annualDivision)} onBack={() => navigate('atlas')} divisions={organizationUnits.filter(item => item.id.startsWith('div-')).map(item => ({ id: item.id, name: item.name.replace('Corporate / ', '') }))} onChangeDivision={division => { setAnnualDivision(division); if (division) setEntity(division); setActivity(null); setUnitStep(0); }} rows={data.unitRows} activities={data.activities} kpis={kpis}
            saveStatus={workspace.status} savePending={workspace.pending} saveError={workspace.errorCode} retrySave={workspace.retrySave}
            onSave={(rowKey, entries) => setData(old => ({ ...old, unitRows: { ...old.unitRows, [rowKey]: entries } }))}
            onSaveActivity={item => setData(old => {
              const previous = old.activities.find(activity => activity.id === item.id);
              const existing = old.projectTasks?.[item.id] ?? [];
              const previousIds = new Set(previous ? supportProjectTasks(previous).map(task => task.id) : []);
              const additions = supportProjectTasks(item).filter(task => !previousIds.has(task.id) && !existing.some(row => row.id === task.id));
              return { ...old, activities: updateById(old.activities, item), projectTasks: { ...old.projectTasks, [item.id]: [...existing, ...additions] }, projectWorkspaces: { ...old.projectWorkspaces, [item.id]: { ...(old.projectWorkspaces?.[item.id] ?? emptyProjectWorkspace), supportImported: true } } };
            })}
            onDeleteActivity={id => setData(old => {
              const projectTasks = { ...old.projectTasks };
              const projectWorkspaces = { ...old.projectWorkspaces };
              delete projectTasks[id];
              delete projectWorkspaces[id];
              return { ...old, projectTasks, projectWorkspaces, activities: old.activities.filter(item => item.id !== id) };
            })}
            />}
          {page === 'unit' && section && <>
            <section className="ea-panel"><h2>Pengisian RKAT · {section.title}</h2><p>Langkah {unitStep + 1} dari {template.length}</p>
              <div className="ea-actions"><button disabled={unitStep === 0} onClick={() => setUnitStep(unitStep - 1)}>Back</button>
                <button disabled={unitStep + 1 >= template.length} onClick={() => setUnitStep(unitStep + 1)}>Next</button></div>
              {section.groups.map(g => {
                const id = `${key}/${g.id}`, rows = data.unitRows[id] ?? [];
                return <div className="ea-subtemplate" key={g.id}><h3>{g.title}</h3>{g.desc && <p>{g.desc}</p>}
                  {!!g.fields.length && <><Table heads={g.fields.map(f => f.label)} rows={rows.map(row => g.fields.map(f => row[f.id]))} />
                    <form className="ea-fields" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget);
                      const row = Object.fromEntries(g.fields.map(field => [field.id, value(f, field.id)]));
                      setData(old => ({ ...old, unitRows: { ...old.unitRows, [id]: g.repeat === false ? [row] : [...rows, row] } })); e.currentTarget.reset();
                    }}>{g.fields.map(f => <TemplateField key={f.id} field={f} initial={g.repeat === false ? rows[0]?.[f.id] : undefined} />)}<button>Simpan ke grid</button></form></>}
                </div>;
              })}
            </section>
            {page === 'unit' && <details className="ea-panel ea-disclosure"><summary>Konsolidasi Enterprise · Rp juta</summary><Pnl projection={consolidate(data, year, entities.map(item => item.id))} /></details>}
          </>}
          {page === 'activity' && (activity ? <ActivityWizard initial={activity} kpis={kpis} onCancel={() => setActivity(null)} onSave={item => {
            setData(old => ({ ...old, activities: updateById(old.activities, item) })); setActivity(null);
          }} /> : <section className="ea-panel"><button disabled={!kpis.length} onClick={() => setActivity(newActivity(year, entity))}>Tambah activity</button>
            {!kpis.length && <p>Tambahkan Corporate KPI dahulu.</p>}
            <Table heads={['Activity', 'Target', 'PIC', 'Balanced Scorecard', 'Aksi']} rows={projects.filter(p => p.entity === entity).map(p => [p.name, p.target, p.pic, p.perspective, <button onClick={() => setActivity(p)}>Edit</button>])} />
            <h2>Balanced Scorecard</h2><dl className="ea-summary">{perspectives.map(p => <div key={p}><dt>{p}</dt><dd>{projects.filter(a => a.entity === entity && a.perspective === p).length}</dd></div>)}</dl>
          </section>)}
          {page === 'budget' && <section className="ea-panel"><h2>Anggaran aktivitas dan regular · Rp juta</h2>
            <Table heads={['Kategori', 'Activity', 'Regular', 'Total']} rows={categories.map(category => {
              const sum = (rows: Budget[]) => rows.filter(b => b.category === category).reduce((total, b) => total + b.amount, 0);
              const a = sum(projects.filter(p => p.entity === entity).flatMap(p => p.budget)), b = sum(regular);
              return [category, format(a), format(b), format(a + b)];
            })} />
            <form className="ea-fields" onSubmit={e => { e.preventDefault(); const line = budgetFrom(new FormData(e.currentTarget)); setData(old => ({ ...old, regular: { ...old.regular, [key]: [...regular, line] } })); e.currentTarget.reset(); }}><BudgetFields /><button>Tambah anggaran regular</button></form>
            <button onClick={() => navigate('coa')}>Buka COA Mapping</button>
          </section>}
          {page === 'coa' && <section className="ea-panel"><h2>COA Mapping · Rp juta</h2>
            {budgetLines.length ? budgetLines.map(b => <form key={b.id} className="ea-fields ea-mapping" onSubmit={e => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              mapBudget(b.id, { coa: value(f, 'coa'), kind: value(f, 'kind') as Budget['kind'], service: numeric(f, 'service'), life: numeric(f, 'life') });
            }}><strong>{b.name} · {format(b.amount)}</strong><Text name="coa" label="Kode COA" initial={b.coa} required />
              <Select name="kind" label="Perlakuan" options={[[ '', 'Pilih perlakuan' ], ['direct', 'Biaya langsung'], ['expense', 'Beban operasional'], ['asset', 'Aset']]} initial={b.kind} />
              <Text name="service" label="Bulan mulai aset" type="number" min={1} max={12} initial={b.service} required />
              <Text name="life" label="Umur aset (bulan)" type="number" min={1} initial={b.life} required /><button>Simpan mapping</button>
              {b.coa && <small role="status">Tersimpan · {b.coa}</small>}
            </form>) : <p>Tambahkan anggaran melalui Activity Plan atau Budgeting.</p>}
          </section>}
          {page === 'project-management' && <ProjectManagement key={year} year={year} projects={allProjects} kpis={kpis}
            approvalReady={workspace.status === 'ready' && !workspace.pending} onApproveAction={workspace.approveMeetingAction}
            onSaveIndependent={item => setData(old => {
              const previous = (old.independentProjects ?? []).find(project => project.id === item.id);
              const independent = { ...item, source: 'independent' as const };
              const existing = old.projectTasks?.[item.id] ?? [];
              const previousIds = new Set(previous ? supportProjectTasks(previous).map(task => task.id) : []);
              const additions = supportProjectTasks(independent).filter(task => !previousIds.has(task.id) && !existing.some(row => row.id === task.id));
              return { ...old, independentProjects: updateById(old.independentProjects ?? [], independent), projectTasks: { ...old.projectTasks, [item.id]: [...existing, ...additions] }, projectWorkspaces: { ...old.projectWorkspaces, [item.id]: { ...(old.projectWorkspaces?.[item.id] ?? emptyProjectWorkspace), supportImported: true } } };
            })}
            actor={{ id: userId, name: userName || 'Pengguna' }}
            canEdit={workspace.canEdit}
            onDock={dock.run}
            onAtlas={() => navigate('atlas')}
            tasksByProject={data.projectTasks} workspaceByProject={data.projectWorkspaces}
            onWorkspaceChange={(id, update) => setData(old => ({
              ...old, projectWorkspaces: { ...old.projectWorkspaces, [id]: update(old.projectWorkspaces?.[id] ?? emptyProjectWorkspace) },
            }))}
            onTasksChange={(id, tasks) => setData(old => ({ ...old, projectTasks: { ...old.projectTasks, [id]: tasks } }))}
            onAnnualRkat={canOpen('annual') ? () => navigate('annual') : undefined}
            onProjection={id => { setProject(id); navigate('project'); }} />}
          {page === 'project' && <section className="ea-panel"><h2>Proyeksi aktivitas · Rp juta</h2>
            <button type="button" onClick={() => navigate('project-management')}>← Gantt proyek</button>
            <label>Project<select value={selectedProject?.id ?? ''} onChange={e => setProject(e.target.value)}>
              {!allProjects.length && <option value="">Belum ada project</option>}{allProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>{selectedProject && <>{selectedProject.revenueTarget == null && selectedProject.price === 0 && <p>Target revenue belum ditentukan; proyeksi revenue saat ini 0, bukan target final.</p>}{selectedProject.revenueTarget != null && <p>Target revenue dibagi rata per bulan selama periode kegiatan sebagai asumsi proyeksi.</p>}<Pnl projection={projectProjection(selectedProject)} /></>}
          </section>}
          {page === 'finance' && <section className="ea-panel"><h2>Proyeksi keuangan · Rp juta</h2>
            <label>Mode<select value={combined ? 'combined' : 'single'} onChange={e => setCombined(e.target.value === 'combined')}><option value="single">Standalone</option><option value="combined">Konsolidasi</option></select></label>
            <fieldset><legend>Entitas</legend>{entities.map(item => <label className="ea-choice" key={item.id}>
              <input type={combined ? 'checkbox' : 'radio'} name="finance" checked={combined ? selection.includes(item.id) : entity === item.id}
                onChange={e => combined ? setSelection(e.target.checked ? [...selection, item.id] : selection.filter(id => id !== item.id)) : setEntity(item.id)} />{item.name}</label>)}</fieldset>
            <Pnl projection={consolidate(data, year, combined ? selection : [entity])} />
            {!combined && <form className="ea-fields" onSubmit={e => {
              e.preventDefault(); const f = new FormData(e.currentTarget), from = numeric(f, 'from'), to = numeric(f, 'to');
              if (to < from) { const input = e.currentTarget.elements.namedItem('to') as HTMLInputElement; input.setCustomValidity('Bulan selesai harus setelah atau sama dengan bulan mulai.'); input.reportValidity(); return; }
              const item = { id: uid(), name: value(f, 'name'), kind: value(f, 'kind') as 'revenue' | 'direct' | 'expense' | 'depr', from, to, amount: numeric(f, 'amount') };
              setData(old => ({ ...old, manual: { ...old.manual, [key]: [...(old.manual[key] ?? []), item] } })); e.currentTarget.reset();
            }} onChange={e => { const input = e.currentTarget.elements.namedItem('to') as HTMLInputElement; input.setCustomValidity(''); }}>
              <Text name="name" label="Proyeksi bisnis existing" required /><Select name="kind" label="Pos" options={[[ 'revenue', 'Revenue' ], ['direct', 'Biaya langsung'], ['expense', 'Beban'], ['depr', 'Penyusutan']]} />
              <Text name="from" label="Bulan mulai" type="number" min={1} max={12} initial={1} required /><Text name="to" label="Bulan selesai" type="number" min={1} max={12} initial={12} required />
              <Text name="amount" label="Rp juta" type="number" min={0} step="any" required /><button>Tambah proyeksi</button>
            </form>}
          </section>}
          {page === 'cascade' && <section className="ea-panel">
            <Table heads={['KPI', 'Level', 'Induk', 'Target', 'Pemilik']} rows={cascade.map(c => [c.name, c.level, projects.find(p => p.id === c.parent)?.name ?? cascade.find(p => p.id === c.parent)?.name, c.target, c.owner])} />
            {!!projects.length && <form className="ea-fields" onSubmit={e => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              const item = { id: uid(), year, parent: value(f, 'parent'), level: value(f, 'level'), name: value(f, 'name'), target: value(f, 'target'), owner: value(f, 'owner') };
              setData(old => ({ ...old, cascade: [...old.cascade, item] })); e.currentTarget.reset();
            }}><Select name="parent" label="KPI induk" options={[...projects.map(p => [p.id, p.name] as [string, string]), ...cascade.filter(c => c.level !== 'Individu').map(c => [c.id, c.name] as [string, string])]} />
              <Select name="level" label="Level" options={['Unit / Divisi', 'Departemen', 'Individu']} /><Text name="name" label="Nama KPI" required />
              <Text name="target" label="Target" required /><Text name="owner" label="Pemilik" required /><button>Turunkan KPI</button>
            </form>}
          </section>}
        </div>}
      </>}
    </main>
    <dialog ref={deleteDialog} className="ea-delete-dialog" aria-labelledby="ea-delete-title" aria-describedby="ea-delete-description"
      onCancel={event => { event.preventDefault(); closeDeleteDialog(); }}>
      {deleteTarget && <>
        <h2 id="ea-delete-title">Hapus {deleteTarget.kind === 'plan' ? 'sasaran Renstra' : 'Corporate KPI'}?</h2>
        <p id="ea-delete-description">Anda akan menghapus <strong>{deleteTarget.name}</strong> dari workspace EA.</p>
        <div className="ea-delete-actions">
          <button type="button" autoFocus onClick={closeDeleteDialog}>Batal</button>
          <button type="button" className="ea-delete-confirm" onClick={() => {
            if (deleteTarget.kind === 'plan') {
              if (data.kpis.some(item => item.plan === deleteTarget.id)) { setDeleteMessage('Sasaran masih digunakan oleh Corporate KPI. Hapus atau pindahkan KPI terkait terlebih dahulu.'); closeDeleteDialog(); return; }
              setData(old => ({ ...old, plans: old.plans.filter(item => item.id !== deleteTarget.id) }));
              setDeleteMessage('Sasaran berhasil dihapus.');
              if (plan?.id === deleteTarget.id) { setPlan(null); setPlanEditor(false); }
            } else {
              if (data.activities.some(activity => activity.kpi === deleteTarget.id)) { setDeleteMessage('KPI masih digunakan oleh activity.'); closeDeleteDialog(); return; }
              setData(old => ({ ...old, kpis: old.kpis.filter(item => item.id !== deleteTarget.id) }));
              setDeleteMessage('KPI berhasil dihapus.');
              if (kpi?.id === deleteTarget.id) { setKpi(null); setKpiEditor(false); }
            }
            closeDeleteDialog();
          }}>Hapus</button>
        </div>
      </>}
    </dialog>
  </section>;
}
