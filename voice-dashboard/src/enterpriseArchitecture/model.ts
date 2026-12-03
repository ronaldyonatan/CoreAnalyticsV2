export const departments = ['IT', 'BisDev', 'Marketing', 'HC', 'Operational', 'Legal', 'Finance', 'Accounting', 'SPI', 'Optik', 'SNM', 'Procurement', 'Logistik'];
export const perspectives = ['Financial', 'Customer', 'Internal Process', 'Learning & Growth'];
export const categories = ['Investasi', 'Instrument support', 'Operasional', 'Maintenance'];
export const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];
export const entities = [
  { id: 'corporate', name: 'Corporate' },
  { id: 'branch-0', name: 'Cabang 01' },
  { id: 'branch-1', name: 'Cabang 02' },
];
export const organizationUnits = [
  ...entities,
  ...departments.flatMap(department => [
    { id: `div-${department}`, name: `Corporate / ${department}` },
    { id: `dept-${department}`, name: `Corporate / ${department} / Departemen` },
  ]),
];
export type Plan = { id: string; year: number; subject: string; description: string; pic: string };
export type KPI = { id: string; year: number; plan: string; name: string; note: string; target: string; unit: string; pic: string };
export type Role = { department: string; pic: string; description: string };
export type CostKind = 'direct' | 'expense' | 'asset';
export type Budget = { id: string; name: string; category: string; month: number; amount: number; coa: string; kind: CostKind | ''; service: number; life: number };
export type Activity = { id: string; year: number; entity: string; name: string; kpi: string; pic: string; target: string; perspective: string; notes: string; data: string; roles: Role[]; volume: number; price: number; cost: number; from: number; to: number; budget: Budget[] };
export type CashKind = 'revenue' | 'direct' | 'expense' | 'depr';
export type Manual = { id: string; name: string; kind: CashKind; from: number; to: number; amount: number };
export type Cascade = { id: string; year: number; parent: string; level: string; name: string; target: string; owner: string };
export type Field = { id: string; label: string; type: 'text' | 'textarea' | 'integer' | 'number' | 'currency' | 'percent' | 'date' | 'select' | 'boolean'; unit?: string; required?: boolean; min?: string; max?: string; hint?: string; options?: string[] };
export type Section = { id: string; title: string; desc?: string; guide?: string; groups: { id: string; title: string; desc?: string; repeat?: boolean; fields: Field[] }[] };
export type State = { demoSampleVersion?: number; v9TemplateInstalled?: boolean; plans: Plan[]; kpis: KPI[]; activities: Activity[]; cascade: Cascade[]; templates: Record<number, Section[]>; templateDrafts?: Record<number, Section[]>; published: number[]; regular: Record<string, Budget[]>; manual: Record<string, Manual[]>; unitRows: Record<string, Record<string, string>[]> };
export const scope = (year: number, entity: string) => `${year}/${entity}`;
export const uid = () => crypto.randomUUID();
export const newBudget = (): Budget => ({ id: uid(), name: '', category: categories[0], month: 1, amount: 0, coa: '', kind: '', service: 1, life: 12 });
export const newActivity = (year: number, entity: string): Activity => ({ id: uid(), year, entity, name: '', kpi: '', pic: '', target: '', perspective: perspectives[0], notes: '', data: '', roles: [], volume: 0, price: 0, cost: 0, from: 1, to: 12, budget: [] });

export interface StrategyDemoRepository {
  load(): State;
  save(value: State): boolean;
}
const storageKey = 'coreanalytics:enterprise-architecture:demo:v1';
const defaults: State = {
  demoSampleVersion: 1,
  plans: [
    { id: 'ren-27', year: 2027, subject: 'Pertumbuhan bisnis dan keberlangsungan layanan', description: 'Memperluas akses pasien, mengembangkan kemitraan penjamin dan meningkatkan efisiensi operasional.', pic: 'Corporate Management' },
    { id: 'demo-ren-digital-27', year: 2027, subject: 'Transformasi layanan digital', description: 'Meningkatkan kemudahan akses dan pengalaman pasien melalui layanan digital yang terintegrasi.', pic: '' },
    { id: 'demo-ren-governance-27', year: 2027, subject: 'Penguatan tata kelola dan kepatuhan', description: 'Memperkuat kepatuhan, pengelolaan risiko dan kualitas proses di seluruh organisasi.', pic: '' },
  ],
  kpis: [
    { id: 'kpi-27', year: 2027, plan: 'ren-27', name: 'Pertumbuhan bisnis penjamin', note: 'Contoh target pertumbuhan kemitraan penjamin per tahun.', target: '5', unit: '%', pic: 'Marketing' },
    { id: 'demo-kpi-digital-27', year: 2027, plan: 'demo-ren-digital-27', name: 'Adopsi pendaftaran digital', note: 'Contoh target proporsi pendaftaran melalui kanal digital.', target: '60', unit: '%', pic: 'IT' },
    { id: 'demo-kpi-compliance-27', year: 2027, plan: 'demo-ren-governance-27', name: 'Pemenuhan dokumen perizinan', note: 'Contoh target dokumen perizinan yang berlaku dan ditinjau tepat waktu.', target: '100', unit: '%', pic: 'Legal' },
  ],
  activities: [], cascade: [], templates: {}, published: [], regular: {}, manual: {}, unitRows: {},
};
export function v9Template(year: number): Section[] {
  const field = (id: string, label: string, type: Field['type'] = 'text', extra: Partial<Field> = {}): Field =>
    ({ id: `v9-${id}`, label, type, required: true, ...extra });
  const count = (id: string, label: string) => field(id, label, 'integer', { min: '0' });
  const note = (id: string, label: string) => field(id, label, 'textarea', { required: false });
  return [
    { id: 'v9-legality', title: 'Legality for Business Operations Sustainability', desc: 'Memastikan legalitas dan keberlangsungan operasional bisnis.', guide: 'Laporkan izin, lisensi dan sertifikat, termasuk yang kedaluwarsa, dalam penanganan, dan membutuhkan bantuan.', groups: [
      { id: 'v9-permit', title: 'Izin, lisensi & sertifikat unit bisnis', desc: 'Isi satu baris untuk setiap jenis izin.', repeat: true, fields: [field('permit-type','Jenis izin / sertifikat'), count('permit-total','Jumlah'), count('permit-expired','Expired'), count('permit-control','Under Control'), count('permit-support','Need Support'), field('permit-pic','PIC'), note('permit-followup','Tindak lanjut')] },
      { id: 'v9-doctors', title: 'Izin dokter', repeat: false, fields: [count('doctor-total','Jumlah dokter'), count('doctor-expired','Expired'), count('doctor-control','Under Control'), count('doctor-support','Need Support'), note('doctor-followup','Tindak lanjut')] },
      { id: 'v9-medical', title: 'Izin tenaga medis', repeat: false, fields: [count('medical-total','Jumlah tenaga medis'), count('medical-expired','Expired'), count('medical-control','Under Control'), count('medical-support','Need Support'), note('medical-followup','Tindak lanjut')] },
    ] },
    { id: 'v9-resources', title: 'Resources to Generate Revenues', desc: 'Memastikan sumber daya siap mendukung pendapatan.', guide: 'Jelaskan sumber daya yang tersedia, kebutuhan tambahan, dan kesiapan untuk mencapai target.', groups: [
      { id: 'v9-resource-readiness', title: 'Kesiapan sumber daya', repeat: true, fields: [field('resource-type','Jenis sumber daya'), count('resource-now','Jumlah saat ini'), count('resource-need','Jumlah yang dibutuhkan'), field('resource-target','Target kesiapan','percent',{unit:'%',min:'0',max:'100'}), field('resource-pic','PIC')] },
    ] },
    { id: 'v9-activities', title: `${year} – Activities Plan`, desc: 'Rencana aktivitas, program kerja, dan project.', guide: 'Jelaskan tujuan, hasil, waktu pelaksanaan, PIC, serta bantuan unit lain.', groups: [
      { id: 'v9-activity-plan', title: 'Rencana aktivitas', repeat: true, fields: [field('activity-name','Nama rencana'), field('activity-kpi','Target / KPI'), note('activity-result','Hasil yang diharapkan'), field('activity-pic','PIC'), field('activity-start','Mulai','date'), field('activity-end','Selesai','date'), note('activity-support','Unit pendukung'), note('activity-data','Kebutuhan data')] },
    ] },
    { id: 'v9-budgeting', title: `${year} – Budgeting`, desc: 'Kebutuhan investasi dan anggaran pendukung.', guide: 'Sebutkan kebutuhan, estimasi biaya, waktu pengadaan, dan alasan kebutuhan.', groups: [
      { id: 'v9-budget-plan', title: 'Rencana anggaran', repeat: true, fields: [field('budget-name','Nama kebutuhan'), field('budget-category','Kategori','select',{options: [...categories]}), field('budget-cost','Estimasi biaya','currency',{unit:'Rp',min:'0'}), field('budget-date','Rencana pengadaan','date'), field('budget-strategy','Strategi terkait')] },
    ] },
  ];
}
function installV9(data: State): State {
  if (data.v9TemplateInstalled) return data;
  const year = 2027;
  const draft = data.templateDrafts?.[year] ?? data.templates[year] ?? [];
  const existing = new Set(draft.map(section => section.id));
  const additions = v9Template(year).filter(section => !existing.has(section.id));
  return { ...data, templateDrafts: { ...data.templateDrafts, [year]: [...draft, ...additions] }, v9TemplateInstalled: true };
}
export const demoRepository: StrategyDemoRepository = {
  load() {
    try {
      const data = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (data && Array.isArray(data.plans) && Array.isArray(data.kpis) && Array.isArray(data.activities)) {
        if (!data.demoSampleVersion) {
          const plans = defaults.plans.filter(sample => !data.plans.some((item: Plan) => item.id === sample.id));
          const kpis = defaults.kpis.filter(sample => !data.kpis.some((item: KPI) => item.id === sample.id));
          return installV9({ ...structuredClone(defaults), ...data, plans: [...data.plans, ...structuredClone(plans)], kpis: [...data.kpis, ...structuredClone(kpis)], demoSampleVersion: 1 });
        }
        return installV9({ ...structuredClone(defaults), ...data });
      }
    } catch { /* Demo storage is optional. */ }
    return installV9(structuredClone(defaults));
  },
  save(value) {
    try { localStorage.setItem(storageKey, JSON.stringify(value)); return true; }
    catch { return false; }
  },
};
const base = () => ({ revenue: 0, direct: 0, expense: 0, depr: 0, capex: 0 });
type Month = ReturnType<typeof base>;
const keys = Object.keys(base()) as (keyof Month)[];
export function annualTemplate(): Section[] {
  return [
    { id: 'legality', title: 'Legality', groups: [{ id: 'legal', title: 'Dokumen legalitas', fields: [{ id: 'document', label: 'Dokumen', type: 'text' }, { id: 'expiry', label: 'Berlaku sampai', type: 'date' }] }] },
    { id: 'resources', title: 'Resources', groups: [{ id: 'people', title: 'Kebutuhan SDM', fields: [{ id: 'need', label: 'Kebutuhan', type: 'text' }, { id: 'quantity', label: 'Jumlah', type: 'number' }] }] },
    { id: 'activities', title: 'Activities Plan', groups: [{ id: 'activity-plan', title: 'Rencana aktivitas', repeat: true, fields: [{ id: 'activity-name', label: 'Nama aktivitas', type: 'text' }, { id: 'activity-target', label: 'Target', type: 'textarea' }, { id: 'activity-date', label: 'Tanggal', type: 'date' }] }] },
    { id: 'budgeting', title: 'Budgeting', groups: [{ id: 'budget-plan', title: 'Rencana anggaran', repeat: true, fields: [{ id: 'budget-name', label: 'Nama kebutuhan', type: 'text' }, { id: 'budget-category', label: 'Kategori', type: 'select', options: categories }, { id: 'budget-amount', label: 'Estimasi', type: 'currency', unit: 'Rp', min: '0' }] }] },
    { id: 'projection', title: 'P&L Projection', groups: [{ id: 'projection-input', title: 'Asumsi proyeksi', repeat: false, fields: [{ id: 'projection-revenue', label: 'Revenue', type: 'currency', unit: 'Rp', min: '0' }, { id: 'projection-cost', label: 'Biaya langsung', type: 'currency', unit: 'Rp', min: '0' }] }] },
  ];
}
export function projectProjection(activity: Activity | null, budget: Budget[] = [], manual: Manual[] = []) {
  const rows = Array.from({ length: 12 }, base);
  if (activity) {
    const duration = activity.to - activity.from + 1;
    for (let month = activity.from; month <= activity.to; month++) {
      const volume = Math.floor(activity.volume / duration) + (month - activity.from < activity.volume % duration ? 1 : 0);
      rows[month - 1].revenue += volume * activity.price;
      rows[month - 1].direct += volume * activity.cost;
    }
  }
  const lines = [...(activity?.budget ?? []), ...budget];
  for (const line of lines) {
    if (!line.kind) continue;
    if (line.kind === 'asset') {
      rows[line.month - 1].capex += line.amount;
      for (let i = line.service; i <= 12 && i < line.service + line.life; i++) rows[i - 1].depr += line.amount / line.life;
    } else rows[line.month - 1][line.kind] += line.amount;
  }
  for (const line of manual) {
    for (let i = line.from; i <= line.to; i++) rows[i - 1][line.kind] += line.amount / (line.to - line.from + 1);
  }
  return { rows, pending: lines.filter(line => !line.kind).reduce((sum, line) => sum + line.amount, 0) };
}
export function consolidate(state: State, year: number, selected: string[]) {
  const scopes = new Set(selected.flatMap(id => {
    if (id === 'corporate') return organizationUnits.filter(unit => unit.name.startsWith('Corporate')).map(unit => unit.id);
    if (id.startsWith('div-')) return [id, 'dept-' + id.slice(4)];
    return [id];
  }));
  const projects = state.activities.filter(a => a.year === year && scopes.has(a.entity)).map(a => projectProjection(a));
  const existing = [...scopes].map(id => projectProjection(null, state.regular[scope(year, id)], state.manual[scope(year, id)]));
  const projections = [...projects, ...existing];
  const rows = Array.from({ length: 12 }, (_, i) => projections.reduce((row, value) => {
    for (const key of keys) row[key] += value.rows[i][key];
    return row;
  }, base()));
  return { rows, pending: projections.reduce((sum, value) => sum + value.pending, 0) };
}
export function profitRows(rows: Month[]) {
  const total = rows.reduce((sum, row) => {
    for (const key of keys) sum[key] += row[key];
    return sum;
  }, base());
  return [...rows, total].map(row => ({
    ...row, gross: row.revenue - row.direct, ebitda: row.revenue - row.direct - row.expense,
    profit: row.revenue - row.direct - row.expense - row.depr,
  }));
}
