export const dedicated = import.meta.env.VITE_NATIVE_TENANT === 'nitrasanata-dharma';
export const tenantSlug = 'nitrasanata-dharma';
export const tenantRoot = '/voice-api/api/nd/';
export const internal = dedicated && new URLSearchParams(location.search).get('scope') === 'internal';
export const tenantHeaders = {
  'X-Core-Organization': tenantSlug,
  'X-Core-Scope': internal ? 'internal' : 'member',
};
export const tenantUrl = '/?core_view=organization';
export const nativeUrl = '/?core_view=app';
export const loginUrl = '/?core_view=login&mode=manual';

export async function endInternalSession() {
  const csrf = document.cookie.split('; ').find(item => item.startsWith('core_csrf='))?.slice(10);
  const res = await fetch('/voice-api/api/auth/logout', {
    method: 'POST', credentials: 'same-origin', redirect: 'error',
    headers: {'X-CSRF-Token': decodeURIComponent(csrf || '')}
  });
  if (!res.ok && res.status !== 401) throw Error('UNAVAILABLE');
  localStorage.removeItem('core_authenticated_user');
  location.replace(loginUrl);
}
