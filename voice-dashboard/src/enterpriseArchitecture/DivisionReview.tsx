import { activityPerspectives, organizationUnits } from './model';
import type { Activity, KPI } from './model';

const format = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const perspectives = [
  { id: 'Financial', color: 'financial', name: 'Keuangan', note: 'Pendapatan dan kinerja keuangan' },
  { id: 'Customer', color: 'customer', name: 'Pasien & pelanggan', note: 'Layanan dan pengalaman pasien' },
  { id: 'Internal Process', color: 'process', name: 'Proses internal', note: 'Perbaikan proses kerja' },
  { id: 'Learning & Growth', color: 'growth', name: 'Pembelajaran & pertumbuhan', note: 'Kemampuan dan kesiapan tim' },
];
function perspectiveSummary(item: Activity, id: string) {
  if (id === 'Learning & Growth' && item.bsc?.learning?.enabled) return [item.bsc.learning.training, item.bsc.learning.people != null ? `${format.format(item.bsc.learning.people)} orang` : '', item.bsc.learning.date].filter(Boolean).join(' · ') || 'Rencana pengembangan tim';
  if (id === 'Customer' && item.bsc?.customer?.enabled) return item.bsc.customer.target || item.bsc.customer.audience || 'Manfaat untuk pasien atau pelanggan';
  if (id === 'Internal Process' && item.bsc?.process?.enabled) return item.bsc.process.target || item.bsc.process.process || 'Perbaikan proses internal';
  if (id === 'Financial') return item.improvements?.revenue?.description || item.improvements?.cost?.description || item.improvements?.other?.description || item.outcomeMeasure || 'Rencana hasil keuangan';
  return item.outcomeMeasure || item.outcomeChange || 'Ukuran keberhasilan belum diisi';
}

export function DivisionReview({ year, entity, division, activities, kpis, rows, scopeKey, onOpenActivities }: {
  year: number; entity: string; division: string; activities: Activity[]; kpis: KPI[];
  rows: Record<string, Record<string, string>[]>; scopeKey: string; onOpenActivities: (origin: HTMLElement) => void;
}) {
  const items = activities.filter(item => item.year === year && (!entity || item.entity === entity));
  const rowCount = (group: string) => entity ? (rows[`${scopeKey}/${group}`] ?? []).length : Object.entries(rows).filter(([key]) => key.startsWith(`${year}/`) && key.endsWith(`/${group}`)).reduce((sum, [, entries]) => sum + entries.length, 0);
  const revenueItems = items.filter(item => item.revenueTarget != null);
  const patientItems = items.filter(item => item.patientTarget != null);
  const budgets = items.flatMap(item => item.budget ?? []);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const cards = [
    { title: 'Aktivitas', value: format.format(items.length), note: 'Rencana tersimpan' },
    { title: 'Kebutuhan anggaran', value: budgets.length ? `Rp ${format.format(sum(budgets.map(item => item.amount)))} juta` : '—', note: budgets.length ? `${budgets.length} kebutuhan` : 'Belum diisi' },
    { title: 'Target revenue', value: revenueItems.length ? `Rp ${format.format(sum(revenueItems.map(item => item.revenueTarget ?? 0)))} juta` : '—', note: `${revenueItems.length} dari ${items.length} aktivitas memiliki target` },
    { title: 'Target pasien', value: patientItems.length ? format.format(sum(patientItems.map(item => item.patientTarget ?? 0))) : '—', note: `${patientItems.length} dari ${items.length} aktivitas memiliki target` },
  ];
  const unmapped = items.filter(item => activityPerspectives(item).length === 0);
  return <div className="ea-review-dashboard">
    <div className="ea-review-intro"><div><span className="ea-kicker">{entity ? 'Ringkasan divisi' : 'Ringkasan keseluruhan'} · {year}</span><h3>{entity ? division : 'Seluruh organisasi'}</h3><p>{entity ? 'Gambaran rencana yang sudah disimpan dalam draft.' : 'Gabungan rencana seluruh lingkup yang tersimpan dalam draft.'}</p></div>{entity && <button type="button" onClick={event => onOpenActivities(event.currentTarget)}>Isi / edit Annual RKAT →</button>}</div>
    <div className="ea-review-metrics">{cards.map(card => <article key={card.title}><span>{card.title}</span><strong>{card.value}</strong><small>{card.note}</small></article>)}</div>
    <p className="ea-review-note">Total merupakan penjumlahan target dan anggaran per aktivitas, bukan realisasi. Periksa kemungkinan target yang saling tumpang tindih.</p>
    <div className="ea-review-heading"><div><span className="ea-kicker">Arah strategis</span><h3>Gambaran Balanced Scorecard</h3><p>Ringkasan berdasarkan bagian aktivitas yang diisi; bukan skor atau capaian aktual.</p></div></div>
    <div className="ea-review-perspectives">{perspectives.map(perspective => {
      const matched = items.filter(item => activityPerspectives(item).includes(perspective.id));
      return <article key={perspective.id} className={`ea-review-perspective ea-review-perspective--${perspective.color}`}><div className="ea-review-perspective-head"><div><h4>{perspective.name}</h4><small>{perspective.note}</small></div><strong>{matched.length}</strong></div>
        {matched.length ? matched.map(item => <div className="ea-review-activity" key={item.id}><strong>{item.name}</strong>{!entity && <small>{organizationUnits.find(unit => unit.id === item.entity)?.name ?? item.entity}</small>}<span>{perspectiveSummary(item, perspective.id)}</span>{item.kpi && kpis.find(kpi => kpi.id === item.kpi) && <small>KPI · {kpis.find(kpi => kpi.id === item.kpi)?.name}</small>}</div>) : <p>Belum ada aktivitas dalam usulan ini.</p>}</article>;
    })}</div>
    {unmapped.length > 0 && <p className="ea-review-note">{unmapped.length} aktivitas belum memiliki isian yang dipetakan ke perspektif.</p>}
    <div className="ea-review-records"><span>Legalitas · {['v9-permit', 'v9-doctors', 'v9-medical'].reduce((total, group) => total + rowCount(group), 0)} isian</span><span>Sumber daya · {rowCount('v9-resource-readiness')} isian</span></div>
    {rowCount('v9-budget-plan') > 0 && <p className="ea-review-note">Anggaran lama tetap tersimpan dan belum termasuk total aktivitas.</p>}
    <p className="ea-review-note">Data Annual RKAT dikelola di workspace EA.</p>
  </div>;
}
