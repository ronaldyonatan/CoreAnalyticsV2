import type { CSSProperties } from 'react';

// Route transitions mount a second sky. Start every copy at the same document
// time so its stars and light fields remain aligned during the crossfade.
export function atmosphereClock(): CSSProperties {
  return { '--atmosphere-clock': `-${Math.max(0, typeof performance === 'undefined' ? 0 : performance.now())}ms` } as CSSProperties;
}
