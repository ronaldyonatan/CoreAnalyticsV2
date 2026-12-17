import type { ChartConfig, ChartFilter } from './visualization/chartTypes';

/** Interaction configuration belongs to a dashboard card instance, not a saved chart. */
export type FieldMapping = { targetCardId: string; targetColumn: string };
export type Interaction = { sourceCardId: string; mappings: FieldMapping[] };
export type Selection = { sourceCardId: string; value: string } | { sourceCardId: string; from?: string; to?: string };
export type DrillStep = { column: string; value: string };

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
      if (!columns.has(mapping.targetColumn)) throw new Error('INVALID_TARGET_COLUMN');
      if ('value' in selection) filters.push({ column: mapping.targetColumn, operator: 'eq', value: selection.value });
      else {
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
  return { ...config, ...(panel ? {panel} : {}), dimension: drillPath[drillSteps.length] ?? config.dimension, filters };
}
