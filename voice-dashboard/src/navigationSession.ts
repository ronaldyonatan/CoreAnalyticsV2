/** Navigation hints are tab-local and never grant access or contain form data. */
export function readNavigation<T>(key: string, userId?: string): T | null {
  if (!userId) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(`coreanalytics:navigation:${key}`) || 'null');
    return value?.userId === userId && value.state && typeof value.state === 'object' ? value.state as T : null;
  } catch { return null; }
}
export function writeNavigation<T>(key: string, userId: string | undefined, state: T) {
  if (!userId) return;
  try { sessionStorage.setItem(`coreanalytics:navigation:${key}`, JSON.stringify({ userId, state })); } catch { /* Storage is optional. */ }
}
