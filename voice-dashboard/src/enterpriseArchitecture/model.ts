import type { ProjectTask } from './projectTimeline';
import type { ProjectWorkspaceData } from './projectRecords';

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
export type Role = { department: string; pic: string; description: string; dueDate?: string };
export type CostKind = 'direct' | 'expense' | 'asset' | 'instrument_support' | 'maintenance';
export type Improvement = { quantity?: number | null; unit?: string; baseline?: string; target?: string; amount?: number | null; description?: string; currentQty?: number | null; targetQty?: number | null; currentValue?: number | null; targetValue?: number | null };
export type BscAnswers = { learning?: { enabled?: boolean; training?: string; people?: number | null; date?: string; purpose?: string }; customer?: { enabled?: boolean; audience?: string; current?: string; target?: string }; process?: { enabled?: boolean; process?: string; current?: string; target?: string } };
export type Budget = { id: string; name: string; category: string; month: number; amount: number; coa: string; kind: CostKind | ''; service: number; life: number; dueDate?: string; description?: string };
export type Activity = { source?: 'independent'; id: string; year: number; entity: string; name: string; kpi: string; pic: string; target: string; perspective: string; notes: string; notesHtml?: string; data: string; roles: Role[]; volume: number; price: number; cost: number; from: number; to: number; budget: Budget[]; ownerUserId?: string; ownerDivision?: string; startDate?: string; endDate?: string; patientTarget?: number | null; revenueTarget?: number | null; outcomeChange?: string; outcomeMeasure?: string; outcomeBaseline?: string; outcomeTarget?: string; outcomeUnit?: string; outcomeDate?: string; suggestedPerspective?: string; improvements?: { revenue?: Improvement; cost?: Improvement; other?: Improvement }; bsc?: BscAnswers };
export function activityPerspectives(activity: Activity): string[] {
  const result: string[] = [];
  const filled = (value: unknown) => value !== null && value !== undefined && (typeof value !== 'string' || value.trim() !== '');
  if (Object.values(activity.improvements ?? {}).some(item => item && Object.values(item).some(filled)) || activity.patientTarget != null || activity.revenueTarget != null) result.push('Financial');
  if (activity.bsc?.customer?.enabled === true) result.push('Customer');
  if (activity.bsc?.process?.enabled === true) result.push('Internal Process');
  if (activity.bsc?.learning?.enabled === true) result.push('Learning & Growth');
  // Preserve an older mapping until the corresponding new question is answered.
  const legacy = activity.suggestedPerspective;
  const answered = legacy === 'Customer' ? activity.bsc?.customer?.enabled : legacy === 'Internal Process' ? activity.bsc?.process?.enabled : legacy === 'Learning & Growth' ? activity.bsc?.learning?.enabled : undefined;
  if (legacy && perspectives.includes(legacy) && answered === undefined && !result.includes(legacy)) result.push(legacy);
  return result;
}
export type CashKind = 'revenue' | 'direct' | 'expense' | 'depr';
export type Manual = { id: string; name: string; kind: CashKind; from: number; to: number; amount: number };
export type Cascade = { id: string; year: number; parent: string; level: string; name: string; target: string; owner: string };
export type Field = { id: string; label: string; type: 'text' | 'textarea' | 'integer' | 'number' | 'currency' | 'percent' | 'date' | 'select' | 'boolean'; unit?: string; required?: boolean; min?: string; max?: string; hint?: string; options?: string[] };
export type Section = { id: string; title: string; desc?: string; guide?: string; groups: { id: string; title: string; desc?: string; repeat?: boolean; fields: Field[] }[] };
export type State = { renstraStart?: number; plans: Plan[]; kpis: KPI[]; activities: Activity[]; independentProjects?: Activity[]; projectTasks?: Record<string, ProjectTask[]>; projectWorkspaces?: Record<string, ProjectWorkspaceData>; cascade: Cascade[]; templates: Record<number, Section[]>; templateDrafts?: Record<number, Section[]>; published: number[]; regular: Record<string, Budget[]>; manual: Record<string, Manual[]>; unitRows: Record<string, Record<string, string>[]> };
export const scope = (year: number, entity: string) => `${year}/${entity}`;
export function uid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Non-local HTTP origins may expose getRandomValues but not randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const newBudget = (): Budget => ({ id: uid(), name: '', category: categories[0], month: 1, amount: 0, coa: '', kind: '', service: 1, life: 12 });
export const newActivity = (year: number, entity: string): Activity => ({ id: uid(), year, entity, name: '', kpi: '', pic: '', target: '', perspective: perspectives[0], notes: '', data: '', roles: [], volume: 0, price: 0, cost: 0, from: 1, to: 12, budget: [] });

export const emptyWorkspace = (): State => ({
  renstraStart: 2027, plans: [], kpis: [], activities: [], cascade: [],
  templates: {}, published: [], regular: {}, manual: {}, unitRows: {},
});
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
      // Q&A revenue is an explicit total in Rp juta, never a price per patient.
      rows[month - 1].revenue += activity.revenueTarget != null ? activity.revenueTarget / duration : volume * activity.price;
      rows[month - 1].direct += volume * activity.cost;
    }
  }
  const lines = [...(activity?.budget ?? []), ...budget];
  for (const line of lines) {
    if (!line.kind || line.kind === 'instrument_support' || line.kind === 'maintenance') continue;
    if (line.kind === 'asset') {
      rows[line.month - 1].capex += line.amount;
      for (let i = line.service; i <= 12 && i < line.service + line.life; i++) rows[i - 1].depr += line.amount / line.life;
    } else rows[line.month - 1][line.kind] += line.amount;
  }
  for (const line of manual) {
    for (let i = line.from; i <= line.to; i++) rows[i - 1][line.kind] += line.amount / (line.to - line.from + 1);
  }
  return { rows, pending: lines.filter(line => !line.kind || line.kind === 'instrument_support' || line.kind === 'maintenance').reduce((sum, line) => sum + line.amount, 0) };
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
