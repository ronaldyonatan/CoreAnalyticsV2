/** C1-G3: existing CoreAnalytics double-submit CSRF cookie. */
export function managementCsrfHeaders(): Record<string, string> {
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('core_csrf='));
  if (!value) return {};
  try {
    return { 'X-CSRF-Token': decodeURIComponent(value.substring('core_csrf='.length)) };
  } catch {
    return {};
  }
}
