import type { DailyMetric } from '../components/DailyMetricsGrid';

// Import-only conversion. The document stores the resulting editable HTML.
function escapeText(value:string) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

export function headerMarkup(title:string, slots: Record<string,string>) {
  return `<header class="daily-page-header" style="display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:11px 16px;border-radius:12px;border:1px solid var(--core-border-strong);background:var(--daily-header-bg);box-shadow:var(--daily-header-shadow)">
  <div style="display:flex;align-items:center;gap:14px;flex:1">
    <i class="daily-page-status-dot" style="width:11px;height:11px;border-radius:50%;background:#00f2fe;box-shadow:0 0 12px #00f2fe"></i>
    <strong class="daily-page-title" style="font-size:22px;font-weight:800;letter-spacing:0.1em;color:var(--daily-title-color);white-space:nowrap">${escapeText(title)}</strong>
  </div>
  ${slots.periode ? '<div data-slot="periode" style="width:184px"></div>' : ''}
  ${slots.healthcare ? '<div data-slot="healthcare" style="width:370px;max-width:100%"></div>' : ''}
</header>`;
}

const examples = {
  ADM:['29,267','38,038',77,'#00aeea'],
  CONSULT:['25,464','33,159',77,'#00aeea'],
  SURGERY:['1,422','2,075',69,'#ecc13d'],
  INJECT:['1,308','2,214',59,'#ff5874'],
  LASER:['453','',0,'#00aeea'],
};
export function metricsMarkup(metrics:DailyMetric[], slots:Record<string,string>) {
  const keys = Object.keys(slots);
  const tile = (metric: DailyMetric) => {
    const [actual,target,percent,tone] = examples[metric];
    const value = (v:string | number) => `<span data-when="healthcare">${v}</span>`;
    const detail = metric === 'LASER'
      ? `<div style="line-height:22px">Yag: ${value(223)} | Retina: ${value(188)}<br>Tridec: ${value(42)}</div>`
      : `<div>Actual:<br><b style="font-size:15px;color:white">${value(actual)}</b>
          <div style="color:#f45973;margin-top:5px">Target: ${target}</div>
        </div>`;
    return `  <article class="daily-themed-card" style="position:relative;padding:7px 10px;border-radius:16px;overflow:hidden;border:1px solid var(--core-border-strong);background:var(--core-control);text-align:center">
    <b style="color:#3ce1f6;font-size:10px;letter-spacing:2px"># OF ${metric}</b>
    <div style="display:flex;align-items:center;justify-content:space-evenly;font-size:8px;letter-spacing:.6px;font-weight:bold;color:#16c3e1;margin-top:8px">
      ${detail}
      <strong style="display:grid;place-items:center;border-radius:50%;width:48px;height:48px;color:white;font-size:12px;border:2px solid ${tone}">${metric === 'LASER' ? value(actual) : percent+'%'}</strong>
    </div>
    <small class="daily-comingsoon-badge" style="position:absolute;top:8px;right:8px;color:#ffd760;background:#302730;border:1px solid #826339;border-radius:12px;padding:2px 8px;font-size:7px;letter-spacing:1px">● COMING SOON</small>
  </article>`;
  };
  const ribbon = `  <div class="daily-comingsoon-global" style="position:absolute;inset:0;overflow:hidden;border-radius:12px">
    <div class="daily-comingsoon-global-ribbon" style="position:absolute;left:-5%;width:110%;top:50%;transform:translateY(-50%) rotate(-4deg);padding:8px;border-top:1px solid var(--core-primary);border-bottom:1px solid var(--core-primary);background:var(--core-bg);text-align:center">
      <strong class="daily-comingsoon-global-title" style="letter-spacing:4px;font-size:12px">● COMING SOON</strong>
      <b class="daily-comingsoon-global-subtitle" style="letter-spacing:2px;font-size:9px"> • ALL KPI METRICS</b>
      <div class="daily-comingsoon-global-footnote" style="font-size:7px;margin-top:4px;letter-spacing:1.5px">LIVE KPI INTEGRATION IN PROGRESS</div>
    </div>
    <small class="daily-kpi-preview-chip" style="position:absolute;top:8px;left:8px;font-size:6px;letter-spacing:1px;padding:3px 9px;border:1px solid var(--core-border);border-radius:9px">KPI PREVIEW</small>
  </div>`;
  return `<section${keys.length ? ' data-view="KPI legacy"' : ''} style="position:relative;display:grid;grid-template-columns:repeat(${metrics.length},minmax(0,1fr));gap:12px;height:100%;min-width:${metrics.length*166}px">
${metrics.map(tile).join('\n')}
${metrics.length>1 ? ribbon : ''}
</section>` + (keys.length ? `
<section data-view="KPI transaksi" style="display:grid;grid-template-columns:repeat(${keys.length},minmax(0,1fr));gap:12px;height:100%">
${keys.map(key => `  <div data-slot="${key}" style="min-height:0"></div>`).join('\n')}
</section>` : '');
}
