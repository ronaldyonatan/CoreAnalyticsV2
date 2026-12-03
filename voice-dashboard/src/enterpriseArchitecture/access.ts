export const ARCHITECTURE_ROUTE = 'enterprise_architecture';
const RONALD = '397ebb69-2aab-4bb0-89b6-731c1b95ab13';

export function canOpenArchitectureTrial(hostname: string, userId: unknown, access: unknown, enabled: boolean) {
  if (!enabled || !['localhost', '127.0.0.1', '[::1]'].includes(hostname) || userId !== RONALD) return false;
  const menus = (access as { menus?: unknown } | null)?.menus;
  return Array.isArray(menus) && menus.some(menu =>
    menu?.route_key === 'user_management' && menu?.menu_code === 'USER_MANAGEMENT');
}
