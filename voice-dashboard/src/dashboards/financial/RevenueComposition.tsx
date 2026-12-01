import { useEffect, useRef, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { containsVoicePhrase, normalizeVoiceTranscript } from '../../voiceCommand/voiceCommandRegistry';
import { formatIdrCompact } from '../../executiveIntelligence/utils/formatters';
import './revenue-composition.css';

const API_BASE = import.meta.env.VITE_VOICE_API_URL || '/voice-api';
const categories = [
  { key: 'PP', name: 'Paying Patient', color: 'var(--chart-series-1)' },
  { key: 'B2B', name: 'Business to Business', color: 'var(--chart-series-2)' },
  { key: 'BPJS', name: 'BPJS', color: 'var(--chart-series-4)' },
] as const;

type Category = typeof categories[number]['key'];
type Year = {
  total: string;
  values: Record<Category, string>;
  contributions: Record<Category, string | null>;
};
type RevenueData = {
  period: string;
  years: number[];
  scope: string[];
  rows: { id: string; name: string; years: Year[] }[];
  total: Year[] | null;
};
type DisplayMode = 'both' | 'value' | 'share';
type SortKey = 'healthcare' | `${number}-${Category | 'total'}`;
const healthcareCollation = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const amount = (value: string) => formatIdrCompact(Number(value) / 1e9, 2);
const percent = (value: string | null) => value === null ? '—' : `${Number(value).toFixed(2)}%`;
const matrixAmount = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fullAmount = new Intl.NumberFormat('en-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 2 });
const jakartaMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit' });
const voiceMonths = [
  ['january', 'januari'], ['february', 'februari'], ['march', 'maret'], ['april'],
  ['may', 'mei'], ['june', 'juni'], ['july', 'juli'], ['august', 'agustus'],
  ['september'], ['october', 'oktober'], ['november'], ['december', 'desember'],
];
const humanMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short', year: 'numeric' });

type ChartRow = { label: string; year: Year };
function RevenueChart({ rows, share }: { rows: ChartRow[]; share?: boolean }) {
  const plottable = rows.filter(({ year }) => {
    const values = categories.map(({ key }) => Number(year.values[key]));
    const total = Number(year.total);
    return total > 0 && values.every(value => value >= 0)
      && Math.abs(values.reduce((sum, value) => sum + value, 0) - total) <= Math.max(0.01, total * 1e-10);
  });
  const fallback = rows.filter(row => !plottable.includes(row));
  const data = plottable.map(row => ({
    ...row,
    ...Object.fromEntries(categories.map(({ key }) => [
      key, share ? Number(row.year.values[key]) / Number(row.year.total) * 100 : Number(row.year.values[key]) / 1e9,
    ])),
  }));
  return <>
    {data.length > 0 && <div className="rc-chart-scroll">
      <ResponsiveContainer width="100%" height={Math.max(106, data.length * 27 + 31)}>
        <BarChart layout="vertical" data={data} margin={{ top: 3, left: 0, right: 16, bottom: 0 }}>
          <XAxis type="number" domain={share ? [0, 100] : [0, 'auto']} tickCount={5}
            tickFormatter={value => share ? `${value}%` : `${value} B`} tick={{ fill: 'var(--core-text-secondary)', fontSize: 10 }} />
          <YAxis type="category" dataKey="label" width={99} tickLine={false}
            tick={{ fill: 'var(--core-text)', fontSize: 10 }}
            tickFormatter={label => label.length > 17 ? `${label.slice(0, 16)}…` : label} />
          <Tooltip cursor={{ fill: 'var(--core-control-hover)' }} content={({ active, payload }) => {
            const row: ChartRow | undefined = payload?.[0]?.payload;
            if (!active || !row) return null;
            return <div className="rc-tooltip"><strong>{row.label}</strong>{categories.map(({ key, name, color }) => (
              <div key={key}><i style={{ background: color }} />{name}: {fullAmount.format(Number(row.year.values[key]))} · {percent(row.year.contributions[key])}</div>
            ))}</div>;
          }} />
          {categories.map(({ key, color }) => <Bar key={key} dataKey={key} stackId="revenue" fill={color} barSize={12} isAnimationActive={false} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>}
    {fallback.length > 0 && <div className="rc-fallback">
      <p>Rows unsuitable for stacking are shown as figures.</p>
      {fallback.map(({ label, year }) => <div key={label}><strong>{label}</strong>
        {categories.map(({ key }) => <span key={key}>{key} {amount(year.values[key])} · {percent(year.contributions[key])}</span>)}
      </div>)}
    </div>}
  </>;
}

export default function RevenueComposition({ revenueVoiceRequest }: {
  revenueVoiceRequest?: { transcript: string };
}) {
  const latest = jakartaMonth.format(new Date());
  const [period, setPeriod] = useState(latest);
  const [refresh, setRefresh] = useState(0);
  const [mode, setMode] = useState<DisplayMode>('both');
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>();
  const [data, setData] = useState<RevenueData>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const root = useRef<HTMLElement>(null);
  const [presenting, setPresenting] = useState(false);

  useEffect(() => {
    const sync = () => setPresenting(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const handledVoiceRequest = useRef<typeof revenueVoiceRequest>(undefined);
  const [focusedCategory, setFocusedCategory] = useState<Category>();

  useEffect(() => {
    if (!revenueVoiceRequest || revenueVoiceRequest === handledVoiceRequest.current || !data || loading) return;
    handledVoiceRequest.current = revenueVoiceRequest;
    const utterance = normalizeVoiceTranscript(revenueVoiceRequest.transcript);
    const year = utterance.match(/\b[1-9][0-9]{3}\b/)?.[0];
    const month = voiceMonths.findIndex(aliases => aliases.some(alias => containsVoicePhrase(utterance, alias)));
    if (year && month >= 0) {
      const requestedPeriod = `${year}-${String(month + 1).padStart(2, '0')}`;
      if (requestedPeriod <= latest) setPeriod(requestedPeriod);
    }

    if (containsVoicePhrase(utterance, 'kontribusi')) {
      const category = categories.find(({ key, name }) => containsVoicePhrase(utterance, key) || containsVoicePhrase(utterance, name));
      setFocusedCategory(category?.key ?? (containsVoicePhrase(utterance, 'pasien pribadi') ? 'PP' : undefined));
    }
  }, [revenueVoiceRequest, data, latest, loading]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period });
    setLoading(true);
    setError('');
    setData(undefined);
    void (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/dashboards/revenue-composition?${params}`, {
          credentials: 'include', signal: controller.signal, cache: 'no-store',
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.message || 'Revenue data could not be loaded.');
        if (result.period !== period || result.years?.length !== 3 || !Array.isArray(result.scope) || !Array.isArray(result.rows)) {
          throw Error('Revenue data has an unexpected format.');
        }
        if (controller.signal.aborted) return;
        setData(result);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof SyntaxError
          ? 'The revenue service returned an invalid response.'
          : cause instanceof Error ? cause.message : 'Revenue data could not be loaded.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [period, refresh]);

  const ytd = data ? humanMonth.format(new Date(`${data.period}-01T00:00:00Z`)) : '';
  const yearLabels = data?.years.map((year, i) => i === 2 ? `YTD ${ytd}` : `FY ${year}`) ?? [];
  const latestTotal = data?.total?.[2];
  const sortDirection = (key: SortKey) => sort?.key === key
    ? sort.descending ? 'descending' : 'ascending'
    : undefined;
  const sortButton = (key: SortKey, label: string, accessibleLabel = label) => (
    <button type="button" className="rc-sort" aria-label={`Sort by ${accessibleLabel}`}
      onClick={() => setSort(previous => ({
        key,
        descending: previous?.key === key ? !previous.descending : key !== 'healthcare',
      }))}>
      {label}
    </button>
  );
  const rows = data?.rows ?? [];
  const orderedRows = sort ? [...rows].sort((a, b) => {
    const direction = sort.descending ? -1 : 1;
    if (sort.key === 'healthcare') return healthcareCollation.compare(a.name, b.name) * direction;

    const [index, metric] = sort.key.split('-') as [string, Category | 'total'];
    const metricValue = (row: RevenueData['rows'][number]) => {
      const year = row.years[Number(index)];
      if (metric === 'total') return year.total;
      return mode === 'share' ? year.contributions[metric] : year.values[metric];
    };
    const left = metricValue(a);
    const right = metricValue(b);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return (Number(left) - Number(right)) * direction;
  }) : rows;
  const cells = (years: Year[]) => years.flatMap((year, index) => categories.map(({ key, color }) => (
    <td key={`${index}-${key}`} title={fullAmount.format(Number(year.values[key]))}>
      {mode !== 'share' && <strong>{matrixAmount.format(Number(year.values[key]) / 1e9)}</strong>}
      {mode !== 'value' && <span style={{ color }}>{percent(year.contributions[key])}</span>}
    </td>
  )));

  return <section ref={root} className="revenue-composition" aria-label="Revenue Composition">
    <header className="rc-header">
      <div>
        <h1>Revenue Composition</h1>
        <p>Three-year revenue mix by guarantor</p>
      </div>
      <div className="rc-controls">
        <label>As of
          <input type="month" aria-label="Revenue period" value={period} max={latest}
            onChange={event => {
              const next = event.target.value;
              if (/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(next) && next <= latest) setPeriod(next);
            }} />
        </label>
        <button type="button" onClick={() => setRefresh(value => value + 1)} disabled={loading}>Refresh</button>
        {document.fullscreenEnabled && <button type="button" className="rc-present" aria-pressed={presenting} onClick={() => {
          const fullscreen = document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen();
          void fullscreen?.catch(() => setError('Fullscreen is unavailable.'));
        }}>{presenting ? 'Exit presentation' : 'Present'}</button>}
      </div>
    </header>
    {loading && <p className="rc-message" role="status">Loading revenue data…</p>}
    {error && <p className="rc-message" role="alert">{error}</p>}
    {!loading && data && !latestTotal && <p className="rc-message">No revenue data is available for this period.</p>}
    {data && latestTotal && data.total && <>
      <section className="rc-summary" aria-label={`Revenue summary, ${ytd}`}>
        <div className="rc-total">
          <span className="rc-period">{yearLabels[2]}</span>
          <h2>Total revenue</h2>
          <strong>{amount(latestTotal.total)}</strong>
          <span className="rc-meta">{data.rows.length} of {data.scope.length} authorized sites reported</span>
        </div>
        <div className="rc-composition">
          <h2>Guarantor mix</h2>
          {Number(latestTotal.total) > 0 && categories.every(({ key }) => {
            const share = latestTotal.contributions[key];
            return share !== null && Number(share) >= 0 && Number(share) <= 100;
          }) && <div className="rc-mix-bar" aria-hidden="true">
            {categories.map(({ key, color }) => <span key={key}
              style={{ flexGrow: Number(latestTotal.contributions[key]), background: color }} />)}
          </div>}
          <dl className="rc-mix-values">
            {categories.map(({ key, name, color }) => <div key={key}
              className={focusedCategory === key ? 'rc-focused' : undefined}>
              <dt><i style={{ background: color }} />{name}</dt>
              <dd><strong>{amount(latestTotal.values[key])}</strong><span>{percent(latestTotal.contributions[key])}</span></dd>
            </div>)}
          </dl>
        </div>
      </section>
      <div className="rc-charts">
        <section className="rc-panel"><div className="rc-panel-header"><h2>Revenue Mix Trend</h2><p>Share of revenue</p></div>

          <RevenueChart rows={data.total.map((year, index) => ({ year, label: yearLabels[index] }))} share />
        </section>
        <section className="rc-panel"><div className="rc-panel-header"><h2>Healthcare Revenue Mix</h2><p>{yearLabels[2]} · Rp B</p></div>
          <RevenueChart rows={[...data.rows].sort((a, b) => Number(b.years[2].total) - Number(a.years[2].total))
            .map(row => ({ year: row.years[2], label: row.name }))} />
        </section>
      </div>
      <section className="rc-panel">
        <div className="rc-panel-header">
          <div className="rc-matrix-title">
            <h2>Healthcare Revenue Matrix</h2>
            <span>{mode === 'share' ? '%' : 'Rp miliar'}</span>
          </div>
          <select aria-label="Matrix display" value={mode} onChange={event => setMode(event.target.value as DisplayMode)}>
            <option value="both">Value + Contribution</option><option value="value">Value Only</option><option value="share">Contribution Only</option>
          </select>
        </div>
        <div className="rc-table-scroll" role="region" aria-label="Healthcare revenue table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col" rowSpan={2} aria-sort={sortDirection('healthcare')}>
                  {sortButton('healthcare', 'Healthcare')}
                </th>
                {yearLabels.map((label, index) => (
                  <th scope="colgroup" colSpan={3} key={label} aria-sort={sortDirection(`${index}-total`)}>
                    {sortButton(`${index}-total`, label, `${label} total revenue`)}
                  </th>
                ))}
              </tr>
              <tr>
                {yearLabels.flatMap((label, index) => categories.map(({ key, name, color }) => (
                  <th key={`${label}-${key}`} scope="col" style={{ color }} aria-sort={sortDirection(`${index}-${key}`)}>
                    {sortButton(`${index}-${key}`, key, `${label} ${name} ${mode === 'share' ? 'contribution' : 'revenue in billions of rupiah'}`)}
                  </th>
                )))}
              </tr>
            </thead>
            <tbody>{orderedRows.map(row => <tr key={row.id}><th scope="row">{row.name}</th>{cells(row.years)}</tr>)}</tbody>
            <tfoot><tr><th scope="row">Total across authorized sites</th>{cells(data.total)}</tr></tfoot>
          </table>
        </div>
      </section>
    </>}
  </section>;
}
