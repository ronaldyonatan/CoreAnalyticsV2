import { useEffect, useState } from 'react';

const entrySelector = 'script[type="module"][src]';

/** A long-lived tab can receive a newer dashboard document than its renderer. */
export default function DashboardBuildNotice({ active, dirty }: { active:string|null; dirty:boolean }) {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    const current = document.querySelector<HTMLScriptElement>(entrySelector)?.src;
    if (!current || !/\/assets\/index-[\w-]+\.js$/.test(current)) return;
    const controller = new AbortController();
    let pending = false;
    async function check() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch(new URL('index.html', document.baseURI), {
          cache: 'no-store', signal: controller.signal, mode: 'same-origin',
        });
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
        const html = new DOMParser().parseFromString(await response.text(), 'text/html');
        const src = html.querySelector(entrySelector)?.getAttribute('src');
        if (src && !controller.signal.aborted) {
          const entry = new URL(src, response.url);
          if (entry.origin === location.origin && /\/assets\/index-[\w-]+\.js$/.test(entry.pathname)) {
            setOutdated(entry.href !== current);
          }
        }
      } catch {
        // A failed version check must not interrupt editing.
      } finally {
        pending = false;
      }
    }
    void check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [active]);
  if (!outdated) return null;
  return <div className="dd-build-notice" role="status">
    <span>Versi baru Dashboard Designer tersedia. {dirty
      ? 'Simpan perubahan di semua draf sebelum memuat ulang.'
      : 'Muat ulang aplikasi untuk menampilkan grafik dan template terbaru.'}</span>
    {!dirty && <button type="button" className="datasets-action" onClick={() => window.location.reload()}>Muat ulang aplikasi</button>}
  </div>;
}
