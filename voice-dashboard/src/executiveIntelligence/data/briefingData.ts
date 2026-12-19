// Build flag controls availability only. Studio authorizes each request on the server.
export const briefingDataEnabled = () =>
  import.meta.env?.VITE_BRIEFING_DATA === 'enabled' ||
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
