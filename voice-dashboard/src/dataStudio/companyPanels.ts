import type { PersistedCard } from './dashboardPersistence';
import { emptyConfig, type SavedChart } from './visualization/chartTypes';

// BEAM returns complete financial reports, not aggregated Chart Library series.
// Only the report key and layout are persisted. No endpoint, token or data is saved.
export const reports = {
  healthcare: ['Healthcare', 'healthcare'],
  quarterly: ['Quarterly Revenue', 'TrenPendapatan'],
  revenue: ['Revenue Summary', 'exumrev', 'revsentra'],
  material: ['Material Summary', 'exummaterial'],
  doctor: ['Doctor Fee Summary', 'exumdoctor'],
  pnl: ['Detail P&L', 'pnl', 'disclaimerPNL'],
} as const;
export type Report = keyof typeof reports;
export type CompanyCard = Omit<PersistedCard,'chart_id'> & {report:Report};
export type CompanyMode = Exclude<(typeof reports)[Report][number], (typeof reports)[Report][0]>;
export const companySource='BEAM · Company Performance';
export function companyDefinition(report:Report){
  if(!Object.hasOwn(reports,report))throw Error('DASHBOARD_REPORT_INVALID');
  const chart:SavedChart={
    name:reports[report][0], chart_id:'company:'+report, version:1,
    config:{...emptyConfig(),dimension:'HealthcareID',dataset_id:companySource,
      chart_type:report==='healthcare'?'filter_dropdown':'table'}
  };
  return {chart,columns:[{name:'HealthcareID',type:'text'}]};
}
