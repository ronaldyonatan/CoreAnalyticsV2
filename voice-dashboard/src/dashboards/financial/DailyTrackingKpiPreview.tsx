import type { ComponentProps } from 'react';
import DailyMetricsGrid from '../../components/DailyMetricsGrid';

/** Keep the preview labels and ribbon inseparable from the example figures. */
export default function DailyTrackingKpiPreview(props: ComponentProps<typeof DailyMetricsGrid>) {
  return (
    <div className="relative z-0 flex-shrink-0 overflow-hidden rounded-xl">
      <DailyMetricsGrid {...props} />

      {/* Soft tint across the whole KPI group */}
      <div className="daily-comingsoon-global-tint pointer-events-none absolute inset-0 z-10 rounded-xl bg-amber-400/[0.018]" />

      {/* Wide diagonal ribbon - intentionally spans all KPI cards */}
      <div className="daily-comingsoon-global pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-xl">
        <div className="daily-comingsoon-global-ribbon absolute left-1/2 top-1/2 w-[112%] -translate-x-1/2 -translate-y-1/2 -rotate-[4deg] border-y py-2 backdrop-blur-[1px]">
          <div className="flex items-center justify-center gap-4 whitespace-nowrap px-4">
            <span className="daily-comingsoon-global-line daily-comingsoon-global-line--left hidden h-px flex-1 md:block" />

            <div className="flex items-center gap-2.5">
              <span className="daily-comingsoon-global-dot h-2 w-2 rounded-full" />
              <span className="daily-comingsoon-global-title text-[11px] font-black uppercase tracking-[0.30em] sm:text-[12px] lg:text-[13px]">
                Coming Soon
              </span>
              <span className="daily-comingsoon-global-divider">•</span>
              <span className="daily-comingsoon-global-subtitle text-[8px] font-bold uppercase tracking-[0.22em] sm:text-[9px]">
                All KPI Metrics
              </span>
            </div>

            <span className="daily-comingsoon-global-line daily-comingsoon-global-line--right hidden h-px flex-1 md:block" />
          </div>

          <div className="daily-comingsoon-global-footnote mt-1 text-center text-[6px] font-bold uppercase tracking-[0.20em] sm:text-[7px]">
            Live KPI integration in progress
          </div>
        </div>

        {/* Small repeated labels at both ends make the scope clearly global */}
        <div className="daily-kpi-preview-chip absolute left-2 top-2 rounded-md border px-2 py-0.5 text-[6px] font-bold uppercase tracking-[0.16em]">
          KPI Preview
        </div>
        <div className="daily-kpi-preview-chip absolute right-2 bottom-2 rounded-md border px-2 py-0.5 text-[6px] font-bold uppercase tracking-[0.16em]">
          Coming Soon
        </div>
      </div>
    </div>
  );
}
