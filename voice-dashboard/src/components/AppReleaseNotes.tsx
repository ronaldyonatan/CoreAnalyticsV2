import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { APP_RELEASE, RELEASE_HISTORY, RELEASE_HISTORY_NOTE, formatReleaseDate } from '../release/release-notes';
import { ENGLISH_RELEASES } from '../release/release-notes-en';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';

const VERSION_PAGE_SIZE = 10;
// Pin the running version, then show archives newest first (1.0.10 > 1.0.9).
const ORDERED_RELEASES = [
  APP_RELEASE,
  ...RELEASE_HISTORY.filter(item => item.version !== APP_RELEASE.version)
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })),
];

export default function AppReleaseNotes({ workspace = false }: { workspace?: boolean } = {}) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const t = (id: string, english: string) => en ? english : id;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const summaryId = useId();
  const pickerId = useId();
  const historyId = useId();
  const [selectedVersion, setSelectedVersion] = useState(APP_RELEASE.version);
  const release = RELEASE_HISTORY.find(item => item.version === selectedVersion) ?? APP_RELEASE;
  const current = release.version === APP_RELEASE.version;
  const content = en && ENGLISH_RELEASES[release.version] ? ENGLISH_RELEASES[release.version] : release;
  const historyNote = en ? 'The v1.0.2 release notes are reconstructed from development history; a dedicated dashboard source snapshot was not available for verification.' : RELEASE_HISTORY_NOTE;
  const [visibleCount, setVisibleCount] = useState(VERSION_PAGE_SIZE);
  const visibleReleases = ORDERED_RELEASES.slice(0, visibleCount);
  const hasMore = visibleReleases.length < ORDERED_RELEASES.length;
  const loadEarlier = () => setVisibleCount(count => Math.min(count + VERSION_PAGE_SIZE, ORDERED_RELEASES.length));
  const historyStatus = t(`Menampilkan ${visibleReleases.length} dari ${ORDERED_RELEASES.length} versi`, `Showing ${visibleReleases.length} of ${ORDERED_RELEASES.length} versions`);

  return <>
    <button
      type="button"
      className={`ds-release-badge${workspace ? ' ds-release-badge--workspace' : ''}`}
      aria-label={t(`Versi aplikasi ${APP_RELEASE.version}, lihat riwayat pembaruan`, `Application version ${APP_RELEASE.version}, view release history`)}
      title={t('Lihat catatan rilis', 'View release notes')}
      aria-haspopup="dialog"
      onClick={() => { setSelectedVersion(APP_RELEASE.version); setVisibleCount(VERSION_PAGE_SIZE); dialog.current?.showModal(); }}
    >
      {APP_RELEASE.version}
    </button>
    {createPortal(<dialog
      ref={dialog}
      className="ds-release-dialog"
      aria-labelledby={titleId}
      aria-describedby={summaryId}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.currentTarget.close();
      }}
    >
      <div className="ds-release-header">
        <div className="ds-release-heading">
          <span className="ds-release-mark" aria-hidden="true">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8M5.6 18.4l2.8-2.8m7.2-7.2 2.8-2.8" /><circle cx="12" cy="12" r="3.5" /></svg>
          </span>
          <div>
            <p className="ds-release-eyebrow">COREANALYTICS</p>
            <h2 id={titleId}>{t('Catatan rilis', 'Release notes')}</h2>
            <p id={summaryId} className="ds-release-intro">{t('Temukan fitur baru, peningkatan, dan perbaikan di setiap versi.', 'Discover new features, improvements, and fixes in each release.')}</p>
          </div>
        </div>
        <button type="button" className="ds-release-close" aria-label={t('Tutup catatan perubahan', 'Close release notes')} onClick={() => dialog.current?.close()} autoFocus>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </div>
      <div className="ds-release-layout">
        <aside className="ds-release-sidebar" aria-label={t('Riwayat versi aplikasi', 'Application version history')}>
          <p className="ds-release-nav-label">{t('RIWAYAT VERSI', 'VERSION HISTORY')}</p>
          <nav id={historyId} className="ds-release-version-list" aria-label={t('Pilih versi', 'Choose version')}>
            {visibleReleases.map(item => <button
              type="button"
              key={item.version}
              className={`ds-release-version-item ${release.version === item.version ? 'ds-release-version-item--selected' : ''}`}
              data-release-version={item.version}
              aria-label={t(`Versi ${item.version}`, `Version ${item.version}`)}
              aria-pressed={release.version === item.version}
              onClick={() => setSelectedVersion(item.version)}
            >
              <span className="ds-release-version-row"><strong>{item.version}</strong>{item.version === APP_RELEASE.version && <span className="ds-release-current-tag">{t('Saat ini', 'Current')}</span>}</span>
              <span className="ds-release-version-date">{formatReleaseDate(item.date, language)}</span>
            </button>)}
          </nav>
          {ORDERED_RELEASES.length > VERSION_PAGE_SIZE && <div className="ds-release-history-footer">
            <p className="ds-release-history-count" role="status">{historyStatus}</p>
            {hasMore && <button type="button" className="ds-release-load-more" aria-controls={historyId} onClick={loadEarlier}>{t('Muat versi sebelumnya', 'Load earlier versions')}</button>}
          </div>}
          <p className="ds-release-archive-hint">{t('Tanggal arsip mengikuti pencatatan Git, bukan waktu upload image.', 'Archive dates follow Git records, not image upload times.')}</p>
        </aside>
        <div className="ds-release-mobile-picker">
          <label htmlFor={pickerId}>{t('Pilih versi', 'Choose version')}</label>
          <select id={pickerId} aria-label={t('Pilih versi rilis', 'Choose release version')} value={release.version} onChange={event => setSelectedVersion(event.target.value)}>
            {visibleReleases.map(item => <option key={item.version} value={item.version}>{item.version}{item.version === APP_RELEASE.version ? t(' · Saat ini', ' · Current') : t(' · Arsip', ' · Archive')}</option>)}
          </select>
          {ORDERED_RELEASES.length > VERSION_PAGE_SIZE && <div className="ds-release-history-footer">
            <p className="ds-release-history-count" role="status">{historyStatus}</p>
            {hasMore && <button type="button" className="ds-release-load-more" aria-controls={pickerId} onClick={loadEarlier}>{t('Muat versi sebelumnya', 'Load earlier versions')}</button>}
          </div>}
        </div>
        <article key={release.version} className="ds-release-content" data-release-active={release.version} tabIndex={0} aria-label={t(`Pembaruan versi ${release.version}`, `Version ${release.version} updates`)}>
          <div className="ds-release-meta">
            <span className={`ds-release-status ${current ? 'ds-release-status--current' : ''}`}>{current ? t('VERSI APLIKASI', 'APPLICATION VERSION') : t('ARSIP GIT', 'GIT ARCHIVE')}</span>
            <time dateTime={release.date}>{formatReleaseDate(release.date, language)}</time>
          </div>
          <p className="ds-release-version-number" aria-live="polite">{t('Versi', 'Version')} {release.version}</p>
          <h3 className="ds-release-title">{content.title}</h3>
          <p className="ds-release-summary">{content.summary}</p>
          {content.sections.map((section, index) => <section key={section.title} className="ds-release-section">
            <h3><span className="ds-release-section-marker" aria-hidden="true">{index === 0 ? '+' : index === 1 ? '↗' : '✓'}</span>{section.title}<span className="ds-release-count">{section.items.length}</span></h3>
            <ul>{section.items.map(item => <li key={item}>{item}</li>)}</ul>
          </section>)}
          <details className="ds-release-evidence">
            <summary>{t('Dasar catatan versi', 'Release note sources')}</summary>
            <p><strong>{content.evidence.label}</strong></p>
            <p>{content.evidence.description}</p>
            <div className="ds-release-references">{content.evidence.references.map(reference => <code key={reference}>{reference}</code>)}</div>
            <p>{historyNote}</p>
          </details>
        </article>
      </div>
    </dialog>, document.body)}
  </>;
}
