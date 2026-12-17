import DailyFilterHealthcare from '../../components/PanelFilterHealthcare';

type Props = {
  title?: string;
  showMonth?: boolean;
  showClinic?: boolean;
  healthcareList: { healthcareID: string; healthcareName: string }[];
  selectedId: string;
  selectedDate: string;
  showFilters: boolean;
  onToggleFilters: () => void;
  onMonthChange: (month: string) => void;
  onHealthcareChange: (id: string) => void;
};

export default function DailyTrackingHeader({
  title = "DAILY TRACKING", showMonth = true, showClinic = true,
  healthcareList, selectedId, selectedDate, showFilters,
  onToggleFilters, onMonthChange, onHealthcareChange,
}: Props) {
  return (
    <div
      className="daily-page-header relative z-[200] flex flex-shrink-0 flex-col gap-2 overflow-visible rounded-xl border px-3 py-3 backdrop-blur-md sm:px-4 lg:flex-row lg:items-center lg:justify-between lg:gap-4 lg:py-2.5"
      style={{
        borderColor: 'var(--core-border-strong)',
        background: 'var(--daily-header-bg)',
        boxShadow: 'var(--daily-header-shadow)',
      }}
    >
      {/* Title row */}
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center space-x-3">
          <div className="relative flex h-3 w-3 flex-shrink-0 items-center justify-center">
            <span className="daily-page-status-dot absolute inline-flex h-full w-full animate-ping rounded-full bg-[#00f2fe] opacity-75" />
            <span className="daily-page-status-dot relative inline-flex h-2.5 w-2.5 rounded-full bg-[#00f2fe] shadow-[0_0_12px_#00f2fe]" />
          </div>

          <span
            className="daily-page-title min-w-0 text-lg font-extrabold uppercase tracking-[0.16em] sm:text-xl sm:tracking-widest"
            style={{
              color: 'var(--daily-title-color)',
              backgroundClip: 'var(--daily-title-clip)',
              backgroundImage: 'var(--daily-title-image)',
              textShadow: 'var(--daily-title-shadow)',
              WebkitTextFillColor: 'var(--daily-title-fill)',
              filter: 'var(--daily-title-filter)',
              animation: 'var(--daily-title-animation)',
            }}
          >
            {title}
          </span>
        </div>

        {/* Mobile filter toggle */}
        {(showMonth || showClinic) && <button
          type="button"
          onClick={onToggleFilters}
          className="relative flex h-9 flex-shrink-0 items-center gap-2 rounded-lg border px-3 text-[9px] font-black uppercase tracking-[0.14em] transition-all lg:hidden"
          style={{
            borderColor: showFilters
              ? 'var(--core-border-strong)'
              : 'var(--core-border)',
            background: showFilters
              ? 'color-mix(in srgb, var(--core-primary) 14%, transparent)'
              : 'var(--core-control)',
            color: showFilters
              ? 'var(--core-text)'
              : 'var(--core-primary)',
            boxShadow: showFilters ? '0 0 14px var(--core-glow)' : 'none',
          }}
          aria-expanded={showFilters}
          title={showFilters ? 'Hide Filters' : 'Show Filters'}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M4 5h16M7 12h10M10 19h4" />
          </svg>
          <span>Filter</span>

          {(selectedId || selectedDate) && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_7px_rgba(110,231,183,.9)]" />
          )}

          <svg
            className={`h-3.5 w-3.5 transition-transform duration-300 ${
              showFilters ? 'rotate-180' : ''
            }`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>}
      </div>

      {/* Compact filter summary - visible only while filters are hidden on mobile */}
      {!showFilters && (showMonth || showClinic) && (
        <div className="flex min-w-0 items-center gap-2 overflow-hidden lg:hidden">
          {showMonth && <span className="daily-tracking-summary-chip flex-shrink-0 rounded-md border px-2 py-1 text-[7px] font-bold uppercase tracking-[0.12em]">
            {selectedDate || 'NO PERIOD'}
          </span>}
          {showClinic && <span className="daily-tracking-summary-chip min-w-0 truncate rounded-md border px-2 py-1 text-[7px] font-bold uppercase tracking-[0.12em]">
            {selectedId
              ? healthcareList.find((item) => item.healthcareID === selectedId)?.healthcareName ||
                'HEALTHCARE SELECTED'
              : 'ALL HEALTHCARE'}
          </span>}
        </div>
      )}

      {/* Filters:
          - mobile: hidden by default, opened by FILTER button
          - desktop: always visible
          New filters can be added here later without permanently consuming mobile height. */}
      {(showMonth || showClinic) && <div
        style={showMonth && showClinic ? undefined : {gridTemplateColumns: "minmax(0,1fr)", minWidth: 0}}
        className={`w-full min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,0.42fr)_minmax(0,0.58fr)] lg:w-auto lg:min-w-[520px] lg:grid lg:grid-cols-[auto_minmax(280px,1fr)] lg:items-center lg:gap-3 ${
          showFilters ? 'grid animate-filter-panel-in' : 'hidden'
        }`}
      >
        {showMonth && <div
          className="daily-period-control flex min-w-0 items-center rounded-lg border px-2.5 py-2 transition-all sm:py-1"
          style={{
            borderColor: 'var(--core-border-strong)',
            background: 'var(--core-control)',
            boxShadow: '0 0 8px var(--core-glow)',
          }}
        >
          <input
            type="month"
            value={selectedDate}
            aria-label="Bulan"
            onChange={(e) => onMonthChange(e.target.value)}
            className="w-full min-w-0 cursor-pointer bg-transparent text-xs font-bold tracking-wide focus:outline-none"
            style={{
              color: 'var(--daily-period-text)',
              colorScheme: 'inherit',
            }}
          />
        </div>}

        {showClinic && <div
          data-tour="healthcare-selector"
          className="daily-healthcare-filter-wrap relative z-[250] min-w-0 w-full"
        >
          <DailyFilterHealthcare
            healthcareList={healthcareList}
            selectedId={selectedId}
            onSelect={onHealthcareChange}
          />
        </div>}
      </div>}
    </div>
  );
}
