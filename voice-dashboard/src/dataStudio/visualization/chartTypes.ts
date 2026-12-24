/** Shared Chart Library contract. Existing dashboards can migrate via adapters. */
export type ChartKind = 'calendar_combo' | 'profile_mix' | 'filter_dropdown' | 'filter_date' | 'column' | 'bar' | 'line' | 'area' | 'stacked' | 'grouped' | 'pie' | 'donut' | 'kpi' | 'table' | 'composed' | 'treemap' | 'radial' | 'lollipop' | 'waterfall' | 'waffle' | 'funnel' | 'bullet' | 'stacked100' | 'area100' | 'heatmap' | 'radar' | 'pareto' | 'step' | 'cumulative_line' | 'cumulative_bar' | 'variance' | 'slope' | 'combo' | 'progress';
export type ChartAggregation = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type ChartFilterOperator = 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'profile_in' | 'profile_rest' | 'profile_band' | 'profile_set' | 'profile_exclude';
export type ChartFilter = { column: string; operator: ChartFilterOperator; value: string };
export type ChartProperties = {
  intelligence?: import('../executiveModel').Rules;
  calendarGrain?: 'day' | 'week' | 'month';
  columnStyle?: 'standard' | 'compact';
  pie3dStyle?: 'bars' | 'pie';
  columnColor?: string;
  dateMode?: 'range' | 'month';
  showXAxis: boolean; showYAxis: boolean; showGrid: boolean; showLegend: boolean;
  showTooltip: boolean; showDataLabels: boolean; showTitle: boolean;
  xAxisLabel: string; yAxisLabel: string; legendPosition: 'top' | 'bottom' | 'left' | 'right';
  numberFormat: 'standard' | 'compact' | 'million' | 'billion' | 'currency' | 'percent';
  tableTextAlign: 'left' | 'center' | 'right';
  currencySymbol: string; decimals: number; divideBy: number;
  negativeParentheses: boolean; fontSize: number; chartHeight: number;
  gaugeTarget: number; noDataMessage: string; colorDirection: 'normal' | 'reverse';
  fullscreen3d: boolean;
  showFullscreenMonth?: boolean;
  showFullscreenYtd?: boolean;
  followDashboardPeriod?: boolean;
  fullscreenDateColumn?: string;
  orientation: 'vertical' | 'horizontal';
  trendStyle: 'linear' | 'smooth' | 'step';
  trendMarkers: boolean;
  varianceMode: 'absolute' | 'percent';
  comboLineSeries: string;
  slopeStart: string; slopeEnd: string;
};
export const defaultChartProperties = (): ChartProperties => ({
  showXAxis:true,showYAxis:true,showGrid:true,showLegend:true,
  showTooltip:true,showDataLabels:false,showTitle:true,
  xAxisLabel:'',yAxisLabel:'',legendPosition:'bottom',
  numberFormat:'standard',tableTextAlign:'left',currencySymbol:'Rp',decimals:2,divideBy:1,
  negativeParentheses:false,fontSize:11,chartHeight:410,
  gaugeTarget:0,noDataMessage:'Belum ada hasil query.',colorDirection:'normal',
  fullscreen3d:true,
  orientation:'vertical',trendStyle:'linear',trendMarkers:false,
  varianceMode:'absolute',comboLineSeries:'',slopeStart:'',slopeEnd:'',
});
export type CalculatedColumn = { name: string; sql: string; type: 'text' | 'number' };
export type ChartConfig = {
  panel?: import('./panelConfig').PanelConfig;
  custom_columns?: CalculatedColumn[];
  properties?: ChartProperties;
  dataset_id: string;
  dataset_kind: 'DIRECT' | 'PARQUET' | 'STORED';
  dimension: string;
  measure: string;
  series: string;
  aggregation: ChartAggregation;
  chart_type: ChartKind;
  filters: ChartFilter[];
  sort: 'value_desc' | 'value_asc' | 'dimension_asc' | 'dimension_desc';
  limit: number;
};
export function chartColumns(config: ChartConfig, source: { name: string; type: string }[]) {
  return [...source, ...(config.custom_columns ?? []).map(column => ({
    name: column.name,
    type: column.type === 'number' ? 'double' : 'varchar',
  }))];
}

export type ChartResultRow = { dimension: string; series: string | null; value: number | null };
export type ChartResult = {
  rows: ChartResultRow[];
  columns: Array<{ name: string; type: string }>;
  source_kind: 'DIRECT' | 'PARQUET';
  truncated: boolean;
  is_sample: boolean;
};
export type SavedChart = {
  provider?: 'native' | 'legacy';
  chart_id: string;
  name: string;
  version: number;
  created_at?: string;
  updated_at?: string;
  config: ChartConfig;
};
export const CHART_GROUPS: Array<{ name: string; kinds: ChartKind[] }> = [
  { name: 'Filter Cards', kinds: ['filter_dropdown', 'filter_date'] },
  { name: 'Grafik gabungan', kinds: ['calendar_combo', 'profile_mix'] },
  { name: 'Besaran & Peringkat', kinds: ['column', 'bar', 'grouped', 'lollipop', 'pareto'] },
  { name: 'Perjalanan Nilai', kinds: ['line', 'step', 'area', 'cumulative_line', 'cumulative_bar', 'variance', 'waterfall'] },
  { name: 'Profil & Perbandingan', kinds: ['radar', 'slope', 'combo', 'composed'] },
  { name: 'Bagian & Komposisi', kinds: ['stacked', 'pie', 'donut', 'stacked100', 'area100', 'treemap', 'waffle', 'funnel'] },
  { name: 'Intensitas & Detail', kinds: ['heatmap', 'table'] },
  { name: 'Indikator & Target', kinds: ['kpi', 'radial', 'bullet', 'progress'] },
];

export const CHART_KINDS: Array<{ value: ChartKind; name: string }> = [
  { value: 'filter_dropdown', name: 'Filter · Dropdown' }, { value: 'filter_date', name: 'Filter · Tanggal' },
  { value:'calendar_combo', name:'Daily Combo · Harian / mingguan / bulanan' },
  { value:'profile_mix', name:'Profile Mix · Donut + distribusi' },
  { value: 'column', name: 'Column' }, { value: 'bar', name: 'Horizontal Bar' },
  { value: 'line', name: 'Line' }, { value: 'area', name: 'Area' },
  { value: 'grouped', name: 'Grouped Bar' }, { value: 'stacked', name: 'Stacked Bar' },
  { value: 'composed', name: 'Composed (Bar + Line)' }, { value: 'treemap', name: 'Treemap' },
  { value: 'radial', name: 'Radial Gauge' }, { value: 'lollipop', name: 'Lollipop' },
  { value: 'pie', name: 'Pie' }, { value: 'donut', name: 'Donut' },
  { value: 'waterfall', name: 'Waterfall' }, { value: 'waffle', name: 'Waffle' },
  { value: 'funnel', name: 'Funnel' }, { value: 'bullet', name: 'Bullet Gauge' },
  { value: 'stacked100', name: '100% Stacked Bar' }, { value: 'area100', name: '100% Stacked Area' },
  { value: 'heatmap', name: 'Heatmap' }, { value: 'radar', name: 'Radar' },
  { value: 'pareto', name: 'Pareto' }, { value: 'step', name: 'Step Line' },
  { value: 'cumulative_line', name: 'Akumulasi · Garis' },
  { value: 'cumulative_bar', name: 'Akumulasi · Batang' },
  { value: 'variance', name: 'Perubahan antar kategori' },
  { value: 'slope', name: 'Perbandingan ujung (Slope)' },
  { value: 'combo', name: 'Batang + Garis' },
  { value: 'progress', name: 'Pencapaian Target' },
  { value: 'kpi', name: 'KPI' }, { value: 'table', name: 'Table' },
];
export const emptyConfig = (): ChartConfig => ({
  dataset_id: '', dataset_kind: 'DIRECT', dimension: '', measure: '', series: '',
  aggregation: 'count', chart_type: 'column', filters: [], sort: 'value_desc', limit: 30, properties: defaultChartProperties(),
});

// Include only properties that affect validation or aggregation in the query cache key.
export function chartQuerySpec(config:ChartConfig) {
  const {properties,...query}=config;
  if (config.chart_type==='progress') return {...query,properties:{gaugeTarget:properties?.gaugeTarget ?? 0}};
  if (config.panel?.type==='calendar_combo' && properties?.calendarGrain==='month') {
    return {...query,properties:{calendarGrain:'month'}};
  }
  return query;
}

export const hasPanelHeader = (config: ChartConfig) =>
  !!config.panel || (config.chart_type === 'column' && config.properties?.columnStyle === 'compact');
