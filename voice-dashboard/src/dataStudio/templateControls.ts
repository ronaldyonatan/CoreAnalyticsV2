import type { SavedChart } from './visualization/chartTypes';
import type { FilterControl } from './dashboardPersistence';
import type { Selection } from './dashboardInteractions';
import { monthRange } from './monthFilter';

export function validControl(chart:SavedChart, control?:string): FilterControl | undefined {
  if (control === 'healthcare' && chart.config?.chart_type === 'filter_dropdown') return control;
  if ((control === 'month' || control === 'year') && chart.config?.chart_type === 'filter_date') return control;
}

export function draggedControl(data:DataTransfer) {
  const value=data.getData('text/x-core-control');
  if (value === 'year'||value === 'month'||value === 'healthcare') return value;
}

export function periodSelection(id:string, period:string, yearOnly=false):Selection|null {
  if (!period) return null;
  const year = period.slice(0,4);
  const range = yearOnly ? {from:year+'-01-01',to:year+'-12-31'} : monthRange(period);
  return range ? {sourceCardId:id, ...range} : null;
}
