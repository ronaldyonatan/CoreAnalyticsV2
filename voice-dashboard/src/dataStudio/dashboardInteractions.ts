import type { CalculatedColumn, ChartConfig, ChartFilter } from './visualization/chartTypes';

/** Interaction configuration belongs to a dashboard card instance, not a saved chart. */
export type FieldMapping = { targetCardId: string; targetColumn: string; calculation?:CalculatedColumn };
export type Interaction = { sourceCardId: string; mappings: FieldMapping[] };
export type CrossFilterMode = 'auto' | 'dataset' | 'manual';
// A chart point may represent a whole category (e.g. true and 1) or a period.
// Keep its human-readable label separate from the predicate sent to the reader.
export type ChartPoint = {
  column: string;
  value: string;
  predicate?: Pick<ChartFilter, 'operator' | 'value'>;
  period?: {from:string; to:string};
};
export type PointFilter = { preview?:(point?:ChartPoint)=>void; dimension:string; pick:(point:ChartPoint)=>void; active?:ChartPoint };

/** Calendar charts use one-based days and fixed seven-day windows within each month. */
export function calendarPoint(column:string, month:string, grain:'day'|'week'|'month', index:number):ChartPoint|undefined {
  const [year,m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year,m,0)).getUTCDate();
  const start = grain === 'day' ? index+1 : grain === 'week' ? index*7+1 : 1;
  if (index < 0 || start > days || !Number.isFinite(days)) return;
  const end = grain === 'month' ? days : Math.min(days,start+(grain==='week' ? 6 : 0));
  const date = (day:number)=>new Date(Date.UTC(year,m-1,day)).toISOString().slice(0,10);
  return {column, value:grain==='month' ? month : grain==='week' ? date(start)+' – '+date(end) : date(start),
    period:{from:date(start),to:date(end+1)}};
}
export type Selection = { sourceCardId: string; value: string; point?: ChartPoint } | { sourceCardId: string; from?: string; to?: string };
export type DrillStep = { column: string; value: string };

type LinkCard = {
  id:string; chart:{config:ChartConfig}; columns:{name:string;type:string}[];
  report?:string; mappings:FieldMapping[];
};
const canonical = (name:string) => name.trim().toLowerCase();
function family(type:string) {
  const name = canonical(type).split('(')[0].trim();
  if (/^(string|text|u?tf8|n?varchar|n?char|character varying|large_string)$/.test(name)) return 'text';
  if (/^(u?(tiny|small|big|huge)?int(eger)?(8|16|32|64)?|number|decimal|double( precision)?|float(32|64)?|numeric|real|long|short|byte)$/.test(name)) return 'numeric';
  if (/^(boolean|bool|bit)$/.test(name)) return 'boolean';
  if (/^(date|datetime|datetime2|timestamp)\b/.test(name)) return 'date';
  return name;
}

/** Resolve links only against columns already available to this dashboard viewer. */
export function chartTargets(source:LinkCard, column:string, cards:readonly LinkCard[], mode:CrossFilterMode):FieldMapping[] {
  if (source.report || !column || source.chart.config.chart_type.startsWith('filter_')) return [];
  // An author may intentionally have restricted this source to a few targets.
  if (source.mappings.length) return source.mappings.filter(m => m.targetCardId && m.targetColumn);
  if (mode === 'manual') return [];
  const field = source.columns.find(c => c.name === column);
  if (!field) return [];
  const config = source.chart.config;
  const calculated = config.custom_columns?.find(c=>c.name===column);
  return cards.flatMap<FieldMapping>(target => {
    const dest = target.chart.config;
    if (target.id === source.id || target.report || dest.chart_type.startsWith('filter_')) return [];
    const same = config.dataset_id === dest.dataset_id && config.dataset_kind === dest.dataset_kind;
    if (!same && mode === 'dataset') return [];
    const matches = target.columns.filter(c => canonical(c.name) === canonical(column));
    // Channel and similar dimensions are often defined on just one chart.
    // Share its existing definition only within the identical dataset, at query time.
    if (!matches.length && same && calculated && dest.dataset_kind !== 'DIRECT' && (dest.custom_columns?.length ?? 0) < 8)
      return [{targetCardId:target.id, targetColumn:column, calculation:calculated}];
    const hit = matches.find(c => c.name === column) ?? (matches.length === 1 ? matches[0] : undefined);
    if (!hit || family(hit.type) !== family(field.type) || (!same && !field.type.trim())) return [];
    // Calculated aliases are local to each chart. Never assume an alias is a physical column.
    const targetCalc = dest.custom_columns?.find(c=>c.name===hit.name);
    if (calculated?.sql !== targetCalc?.sql || calculated?.type !== targetCalc?.type) return [];
    if (config.panel?.type === 'profile_mix' && dest.dataset_kind === 'DIRECT') return [];
    return [{targetCardId:target.id, targetColumn:hit.name}];
  });
}

export function togglePoint(previous:Selection[], id:string, point:ChartPoint, cards:readonly LinkCard[], mode:CrossFilterMode) {
  if (!point.value || point.value === '(NULL)' || point.value.length > 256) return previous;
  const card = cards.find(c => c.id === id);
  if (!card) return previous;
  const targets = chartTargets(card,point.column,cards,mode);
  const old = previous.find(s => s.sourceCardId === id);
  const remove = old && 'value' in old && old.value === point.value && old.point?.column === point.column;
  const next = previous.filter(s => {
    if (s.sourceCardId === id) return false;
    if (!('value' in s) || !s.point || remove) return true;
    const field = s.point.column;
    return !targets.some(m => m.targetCardId === s.sourceCardId && m.targetColumn === field);
  });
  if (!remove) next.push({sourceCardId:id,value:point.value,point});
  return next;
}

/** Only a single mapped, complete month can be temporarily replaced in fullscreen. */
export function mappedMonth(cardId:string, interactions:readonly Interaction[], selections:readonly Selection[]) {
  const dates=selections.filter(s=>!('value' in s) && interactions.some(i=>
    i.sourceCardId===s.sourceCardId && i.mappings.some(m=>m.targetCardId===cardId)));
  const selection=dates[0];
  if (dates.length!==1 || !selection || 'value' in selection || !selection.from?.endsWith('-01') || !selection.to) return;
  const month=selection.from.slice(0,7);
  if (selection.to.slice(0,7)!==month || new Date(Date.parse(selection.to+'T00:00:00Z')+86400000).getUTCDate()!==1) return;
  return {month,source:selection.sourceCardId};
}

/** Build a query without changing the reusable Chart Library definition. */
export function dashboardQuery(
  config: ChartConfig,
  cardId: string,
  availableColumns: readonly string[],
  interactions: readonly Interaction[],
  selections: readonly Selection[],
  drillPath: readonly string[],
  drillSteps: readonly DrillStep[],
): ChartConfig {
  const columns = new Set(availableColumns);
  const calculations = [...(config.custom_columns ?? [])];
  let panel = config.panel;
  const filters: ChartFilter[] = config.filters.map(filter => ({ ...filter }));
  const selectionMap = new Map<string, Selection>();
  for (const selection of selections) {
    if (selectionMap.has(selection.sourceCardId)) throw new Error('DUPLICATE_SELECTION');
    // Existing chart queries format SQL NULL as this string, so it is not a safe identity.
    if ('value' in selection && (selection.value === '(NULL)' || selection.value.length > 256)) throw new Error('AMBIGUOUS_SELECTION');
    selectionMap.set(selection.sourceCardId, selection);
  }
  for (const interaction of interactions) {
    const selection = selectionMap.get(interaction.sourceCardId);
    if (!selection || interaction.sourceCardId === cardId) continue;
    for (const mapping of interaction.mappings) {
      if (mapping.targetCardId !== cardId) continue;
      if (mapping.calculation && mapping.calculation.name === mapping.targetColumn && !columns.has(mapping.targetColumn)) {
        if (calculations.length >= 8) throw new Error('TOO_MANY_CALCULATIONS');
        calculations.push(mapping.calculation);
        columns.add(mapping.targetColumn);
      }
      if (!columns.has(mapping.targetColumn)) throw new Error('INVALID_TARGET_COLUMN');
      if ('value' in selection) {
        const period = selection.point?.period;
        if (period) {
          filters.push({column:mapping.targetColumn,operator:'gte',value:period.from},
            {column:mapping.targetColumn,operator:'lt',value:period.to});
          if (panel?.type === 'calendar_combo' && config.dimension === mapping.targetColumn)
            panel = {...panel,period:period.from.slice(0,7)};
        } else {
          filters.push({column:mapping.targetColumn,...(selection.point?.predicate ?? {operator:'eq',value:selection.value})});
        }
      }
      else {
        // A month clicked on a year chart temporarily replaces the period control.
        // Its original selection returns unchanged when the point is cleared.
        if (interactions.some(other => {
          const picked = selectionMap.get(other.sourceCardId);
          return picked && 'value' in picked && picked.point?.period &&
            other.mappings.some(m => m.targetCardId === cardId && m.targetColumn === mapping.targetColumn);
        })) continue;
        if (selection.from && selection.to && selection.from > selection.to) throw new Error('INVALID_DATE_RANGE');
        for (const value of [selection.from, selection.to]) {
          if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)) throw new Error('INVALID_DATE_RANGE');
        }
        // A calendar panel needs the whole YTD for its summary. Only consume a
        // full dashboard month here. Saved chart filters always remain in effect.
        if (panel?.type === 'calendar_combo' && config.dimension === mapping.targetColumn &&
            selection.from?.endsWith('-01') && selection.to &&
            new Date(Date.parse(selection.to+'T00:00:00Z')+86400000).getUTCDate() === 1 &&
            selection.from.slice(0,7) === selection.to.slice(0,7)) {
          panel = {...panel, period: selection.from.slice(0,7)};
          continue;
        }
        if (selection.from) filters.push({ column: mapping.targetColumn, operator: 'gte', value: selection.from });
        if (selection.to) {
          if (selection.to === '9999-12-31') throw new Error('INVALID_DATE_RANGE');
          const next = new Date(`${selection.to}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
          filters.push({ column: mapping.targetColumn, operator: 'lt', value: next.toISOString().slice(0, 10) });
        }
      }
    }
  }
  if (drillSteps.length > drillPath.length || drillSteps.length && drillSteps.length === drillPath.length) {
    throw new Error('INVALID_DRILL_PATH');
  }
  for (let i = 0; i < drillPath.length; i++) {
    if (!columns.has(drillPath[i]) || drillPath.indexOf(drillPath[i]) !== i) throw new Error('INVALID_DRILL_PATH');
  }
  for (let i = 0; i < drillSteps.length; i++) {
    const step = drillSteps[i];
    if (step.column !== drillPath[i] || step.value === '(NULL)' || step.value.length > 256) throw new Error('INVALID_DRILL_STEP');
    filters.push({ column: step.column, operator: 'eq', value: step.value });
  }
  if (filters.length > 8) throw new Error('TOO_MANY_FILTERS');
  return { ...config, ...(calculations.length ? {custom_columns:calculations} : {}), ...(panel ? {panel} : {}), dimension: drillPath[drillSteps.length] ?? config.dimension, filters };
}
