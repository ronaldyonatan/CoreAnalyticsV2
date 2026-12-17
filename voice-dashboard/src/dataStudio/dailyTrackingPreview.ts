import type { ChartConfig } from './visualization/chartTypes';

type Item = { id: string; y: number; h: number };
type FilterCard = Item & { chart: { config: ChartConfig } };
type Block = Item & { kind: string; text: string };

/** Identify the original template once, before editing. Split components must stay split. */
export function dailyTrackingHeader<C extends FilterCard>(name: string, cards: C[], blocks: Block[]) {
  if (name.trim() !== 'Daily Tracking · Perbandingan legacy') return null;
  const title = blocks.find(b => b.y === 0 && b.kind === 'text' && /^●\s*DAILY TRACKING$/i.test(b.text.trim()));
  const month = cards.find(({ y, chart: { config } }) => y === 0 && config.chart_type === 'filter_date'
    && config.properties?.dateMode === 'month' && config.dimension === 'TransactionDate');
  const clinic = cards.find(({ y, chart: { config } }) => y === 0 && config.chart_type === 'filter_dropdown'
    && config.dimension === 'HealthcareName');
  if (!title || !month || !clinic) return null;
  const height = Math.max(title.h, month.h, clinic.h);
  const ids = new Set([title.id, month.id, clinic.id]);
  if ([...cards, ...blocks].some(item => !ids.has(item.id) && item.y < height)) return null;
  return { month, clinic, ids, height };
}

const transactionKpis = ['Total nilai transaksi · Amount', 'Jumlah baris transaksi', 'Total kuantitas transaksi'];

/** Only migrate the intact transaction row and keep its source IDs. */
export function dailyTrackingKpiRow(
  start: number,
  cards: (FilterCard & { title: string; x: number; w: number })[],
  blocks: Item[],
  frames: Item[],
) {
  const height = 2;
  const inRow = (item: Item) => item.y < start + height && item.y + item.h > start;
  if (blocks.some(inRow) || frames.some(inRow)) return null;
  const row = cards.filter(inRow).sort((a, b) => a.x - b.x);
  if (row.length !== transactionKpis.length || !row.every((card, index) =>
    card.chart.config.chart_type === 'kpi' && card.title === transactionKpis[index]
    && card.x === index * 4 && card.w === 4 && card.y === start && card.h === height
  )) return null;
  return { ids: new Set(row.map(card => card.id)), height };
}
