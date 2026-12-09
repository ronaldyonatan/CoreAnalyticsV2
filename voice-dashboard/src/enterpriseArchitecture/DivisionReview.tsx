import { organizationUnits } from './model';
import type { Activity, KPI } from './model';

const format = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const perspectives = [
  { id: 'Financial', color: 'financial', name: 'Keuangan', note: 'Pendapatan dan kinerja keuangan' },
  { id: 'Customer', color: 'customer', name: 'Pasien & pelanggan', note: 'Layanan dan pengalaman pasien' },
  { id: 'Internal Process', color: 'process', name: 'Proses internal', note: 'Perbaikan proses kerja' },
  { id: 'Learning & Growth', color: 'growth', name: 'Pembelajaran & pertumbuhan', note: 'Kemampuan dan kesiapan tim' },
];

export function DivisionReview({ year, entity, division, activities, kpis, rows, scopeKey, onOpenActivities }: {
  year: number; entity: string; division: string; activities: Activity[]; kpis: KPI[];
  rows: Record<string, Record<string, string>[]>; scopeKey: string; onOpenActivities: () => void;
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
  const unmapped = items.filter(item => !perspectives.some(p => p.id === item.suggestedPerspective));
  return <div className="ea-review-dashboard">
    <div className="ea-review-intro"><div><span className="ea-kicker">{entity ? 'Ringkasan divisi' : 'Ringkasan keseluruhan'} · {year}</span><h3>{entity ? division : 'Seluruh organisasi'}</h3><p>{entity ? 'Gambaran rencana yang sudah disimpan dalam draft.' : 'Gabungan rencana seluruh lingkup yang tersimpan dalam draft.'}</p></div>{entity && <button type="button" onClick={onOpenActivities}>Isi / edit Annual RKAT →</button>}</div>
    <div className="ea-review-metrics">{cards.map(card => <article key={card.title}><span>{card.title}</span><strong>{card.value}</strong><small>{card.note}</small></article>)}</div>
    <p className="ea-review-note">Total merupakan penjumlahan target dan anggaran per aktivitas, bukan realisasi. Periksa kemungkinan target yang saling tumpang tindih.</p>
    <div className="ea-review-heading"><div><span className="ea-kicker">Arah strategis</span><h3>Gambaran Balanced Scorecard</h3><p>Usulan berdasarkan perubahan yang dipilih saat mengisi aktivitas; bukan skor atau capaian aktual.</p></div></div>
    <div className="ea-review-perspectives">{perspectives.map(perspective => {
      const matched = items.filter(item => item.suggestedPerspective === perspective.id);
      return <article key={perspective.id} className={`ea-review-perspective ea-review-perspective--${perspective.color}`}><div className="ea-review-perspective-head"><div><h4>{perspective.name}</h4><small>{perspective.note}</small></div><strong>{matched.length}</strong></div>
        {matched.length ? matched.map(item => <div className="ea-review-activity" key={item.id}><strong>{item.name}</strong>{!entity && <small>{organizationUnits.find(unit => unit.id === item.entity)?.name ?? item.entity}</small>}<span>{item.outcomeMeasure || 'Ukuran keberhasilan belum diisi'}</span><small>{item.outcomeTarget ? `Target: ${item.outcomeTarget}${item.outcomeUnit ? ` ${item.outcomeUnit}` : ''}` : 'Target ukuran belum diisi'}{item.kpi && kpis.find(kpi => kpi.id === item.kpi) ? ` · ${kpis.find(kpi => kpi.id === item.kpi)?.name}` : ''}</small></div>) : <p>Belum ada aktivitas dalam usulan ini.</p>}</article>;
    })}</div>
    {unmapped.length > 0 && <p className="ea-review-note">{unmapped.length} aktivitas belum memiliki usulan perspektif. Pilih perubahan yang diharapkan pada aktivitas untuk melengkapinya.</p>}
    <div className="ea-review-records"><span>Legalitas · {['v9-permit', 'v9-doctors', 'v9-medical'].reduce((total, group) => total + rowCount(group), 0)} isian</span><span>Sumber daya · {rowCount('v9-resource-readiness')} isian</span></div>
    {rowCount('v9-budget-plan') > 0 && <p className="ea-review-note">Anggaran lama tetap tersimpan dan belum termasuk total aktivitas.</p>}
    <p className="ea-review-note">Data Annual RKAT dikelola di workspace EA.</p>
  </div>;
}
