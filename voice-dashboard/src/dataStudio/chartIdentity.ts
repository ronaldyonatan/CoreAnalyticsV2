import { parts } from './executiveModel'
import { CHART_KINDS, type ChartConfig } from './visualization/chartTypes'

export function visualName(config: ChartConfig) {
  const sections = config.properties?.intelligence?.layout.sections
  if (sections?.length) return sections.length === 1 ? parts[sections[0].kind] : 'Executive Summary'
  return CHART_KINDS.find(kind => kind.value === config.chart_type)?.name || config.chart_type
}
