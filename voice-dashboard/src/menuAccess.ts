import type { StudioModuleId } from './dataStudio/modules';
import type { Workspace } from './enterpriseArchitecture/StrategyAtlas';

type Menu = { route_key?: string | null };
export const studioRoutes: Record<Exclude<StudioModuleId, 'overview'>, string> = {
  connections: 'studio_connections', datasets: 'studio_datasets', explorer: 'studio_datasets',
  pipelines: 'studio_pipelines', jobs: 'studio_pipelines', forensics: 'studio_forensics',
  charts: 'studio_charts', designer: 'studio_designer', presentations: 'studio_designer', scheduler: 'studio_scheduler',
};
export const eaRoutes: Partial<Record<Workspace, string>> = {
  renstra: 'ea_renstra', kpi: 'ea_kpi', annual: 'ea_annual',
  'project-management': 'ea_project_management', project: 'ea_project_management',
};

export function grantedRoutes(menus?: readonly Menu[] | null) {
  const routes = new Set((menus ?? []).flatMap(menu => menu?.route_key ? [menu.route_key] : []));
  // The original Connections entry uses data_studio. Derive entry to the
  // workspace after resolving that grant so a child never unlocks Connections.
  if (routes.has('data_studio')) routes.add(studioRoutes.connections);
  if (import.meta.env.VITE_STUDIO_PROVIDER !== 'postgres') {
    // The legacy provider has no individual workspace grants.
    routes.add('my_account');
    routes.add('dashboards');
    if (routes.has('data_studio')) Object.values(studioRoutes).forEach(route => routes.add(route));
    Object.values(eaRoutes).forEach(route => routes.add(route));
  }
  if (Object.values(studioRoutes).some(route => routes.has(route))) routes.add('data_studio');
  if (Object.values(eaRoutes).some(route => routes.has(route))) routes.add('enterprise_architecture');
  if (['dashboards','dashboard_designer','executive_briefing','company_performance','daily_tracking','iol_usage','revenue_composition']
    .some(route => routes.has(route))) routes.add('dashboard_folder');
  return routes;
}
