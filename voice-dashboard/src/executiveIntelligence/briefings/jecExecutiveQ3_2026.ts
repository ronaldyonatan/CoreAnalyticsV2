import type {
  ExecutiveBriefing,
  ExecutiveBriefingNarrationSegment,
  ExecutiveBriefingScene,
  JecPublicSnapshot,
} from "../types";
import {
  formatIdrLong,
  formatPct,
  formatSpeechPct,
  metricGrowth,
  trendOf,
} from "../utils/formatters";
import type { SpotlightLanguage } from '../../onboarding/spotlightLanguage';

function directionSpeech(value: number): "tumbuh" | "turun" | "relatif stabil" {
  if (value > 0.05) return "tumbuh";
  if (value < -0.05) return "turun";
  return "relatif stabil";
}

function narrationOf(segments: ExecutiveBriefingNarrationSegment[]): string {
  return segments.map((segment) => segment.text.trim()).filter(Boolean).join(" ");
}

export function createJecExecutiveBriefing(
  snapshot: JecPublicSnapshot,
  language: SpotlightLanguage = 'id',
): ExecutiveBriefing {
  const revenueGrowth = metricGrowth(snapshot.financial.revenue);
  const grossProfitGrowth = metricGrowth(snapshot.financial.grossProfit);
  const operatingProfitGrowth = metricGrowth(snapshot.financial.operatingProfit);
  const netProfitGrowth = metricGrowth(snapshot.financial.netProfitParent);

  const surgeryGrowth = metricGrowth(snapshot.services.surgery);
  const polyclinicGrowth = metricGrowth(snapshot.services.polyclinic);
  const lasikGrowth = metricGrowth(snapshot.services.lasik);
  const pharmacyGrowth = metricGrowth(snapshot.services.pharmacy);
  const opticalGrowth = metricGrowth(snapshot.services.optical);

  const liabilitiesChange = metricGrowth(snapshot.balanceSheet.liabilities);
  const equityChange = metricGrowth(snapshot.balanceSheet.equity);

  const overviewSegments: ExecutiveBriefingNarrationSegment[] =
    revenueGrowth > 0 && netProfitGrowth < 0
      ? [
          {
            text: "Selama sembilan bulan pertama 2026, JEC mencatat pendapatan lebih tinggi dari periode yang sama tahun lalu.",
            highlightKeys: ["revenue"],
          },
          {
            text: "Namun, dari setiap seratus rupiah pendapatan, laba untuk pemilik induk menyusut dari sekitar sembilan menjadi lima rupiah. Mari kita lihat di mana perubahannya terjadi.",
            highlightKeys: ["net-profit"],
          },
        ]
      : [
          {
            text: "Berikut rangkuman kondisi JEC sampai dengan kuartal ketiga 2026 berdasarkan laporan keuangan publik.",
            highlightKeys: ["revenue", "net-profit"],
          },
        ];

  const revenueSegments: ExecutiveBriefingNarrationSegment[] = [
    {
      text: `Pendapatan mencapai sekitar ${formatIdrLong(
        snapshot.financial.revenue.current
      )}.`,
      highlightKeys: ["revenue-value"],
    },
    {
      text: `Pendapatan ${directionSpeech(revenueGrowth)} ${formatSpeechPct(
        revenueGrowth
      )} dibanding periode yang sama tahun lalu.`,
      highlightKeys: ["revenue-chart"],
    },
  ];

  const serviceSegments: ExecutiveBriefingNarrationSegment[] = [
    {
      text: `Bedah masih menjadi sumber pendapatan terbesar dan tumbuh sekitar ${formatSpeechPct(surgeryGrowth)}.`,
      highlightKeys: ["surgery"],
    },
    {
      text: `Poliklinik memberi tambahan pendapatan terbesar dalam rupiah, dengan pertumbuhan sekitar ${formatSpeechPct(polyclinicGrowth)}.`,
      highlightKeys: ["polyclinic"],
    },
    {
      text: `Farmasi tumbuh sekitar ${formatSpeechPct(pharmacyGrowth)}.`,
      highlightKeys: ["pharmacy"],
    },
    {
      text: `Optik tumbuh sekitar ${formatSpeechPct(opticalGrowth)}.`,
      highlightKeys: ["optical"],
    },
    {
      text: `Sementara itu, pendapatan LASIK turun sekitar ${formatSpeechPct(
        lasikGrowth
      )}. Penurunan ini hampir mengimbangi seluruh tambahan pendapatan poliklinik.`,
      highlightKeys: ["lasik"],
    },
  ];

  const profitabilitySegments: ExecutiveBriefingNarrationSegment[] = [
    {
      text: `Pendapatan masih tumbuh sekitar ${formatSpeechPct(revenueGrowth)}.`,
      highlightKeys: ["revenue"],
    },
    {
      text: `Laba kotor juga tumbuh sekitar ${formatSpeechPct(grossProfitGrowth)}.`,
      highlightKeys: ["gross-profit"],
    },
    {
      text: `Namun laba operasi turun sekitar ${formatSpeechPct(
        operatingProfitGrowth
      )}. Beban umum dan administrasi naik hampir 31 miliar rupiah, lebih besar dari tambahan laba kotor sekitar 12 miliar.`,
      highlightKeys: ["operating-profit"],
    },
    {
      text: `Beban keuangan juga meningkat. Pada akhirnya, laba bersih pemilik induk turun sekitar ${formatSpeechPct(
        netProfitGrowth
      )}.`,
      highlightKeys: ["net-profit"],
    },
  ];

  const balanceSegments: ExecutiveBriefingNarrationSegment[] = [
    {
      text: "Di neraca, gambarannya berbeda. Dibandingkan akhir 2025, kewajiban jangka pendek berkurang, terutama pinjaman bank yang jatuh tempo dalam setahun.",
      highlightKeys: ["balance-copy"],
    },
    {
      text: `Total liabilitas turun menjadi sekitar ${formatIdrLong(
        snapshot.balanceSheet.liabilities.current
      )} dari ${formatIdrLong(snapshot.balanceSheet.liabilities.previous)}.`,
      highlightKeys: ["liabilities"],
    },
    {
      text: `Sementara ekuitas meningkat menjadi sekitar ${formatIdrLong(
        snapshot.balanceSheet.equity.current
      )}.`,
      highlightKeys: ["equity"],
    },
  ];

  const summarySegments: ExecutiveBriefingNarrationSegment[] = [
    {
      text: `Secara keseluruhan, pendapatan JEC masih tumbuh ${formatSpeechPct(
        revenueGrowth
      )}.`,
      highlightKeys: ["revenue-growth"],
    },
    {
      text: `Posisi neraca lebih kuat dengan ekuitas sekitar ${formatIdrLong(
        snapshot.balanceSheet.equity.current
      )}.`,
      highlightKeys: ["equity"],
    },
    {
      text: `Area utama yang perlu menjadi perhatian adalah laba bersih yang turun sekitar ${formatSpeechPct(
        netProfitGrowth
      )}.`,
      highlightKeys: ["net-profit"],
    },
    {
      text: `Performa LASIK juga perlu diperhatikan karena turun sekitar ${formatSpeechPct(
        lasikGrowth
      )}. Penurunan ini hampir mengimbangi seluruh tambahan pendapatan poliklinik.`,
      highlightKeys: ["lasik"],
    },
  ];

  const moneyEn = (billions: number) => Math.abs(billions) >= 1000
    ? `${(billions / 1000).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2})} trillion rupiah`
    : `${billions.toLocaleString('en-US', {maximumFractionDigits:0})} billion rupiah`;
  const pctEn = (value: number) => `${Math.abs(value).toLocaleString('en-US', {minimumFractionDigits:1, maximumFractionDigits:1})} percent`;
  const changeEn = (value: number) => value > 0.05 ? 'increased' : value < -0.05 ? 'decreased' : 'changed';
  const segment = (text:string, ...highlightKeys:string[]): ExecutiveBriefingNarrationSegment => ({text, highlightKeys});
  const english: Record<string, ExecutiveBriefingNarrationSegment[]> = {
    overall: revenueGrowth > 0 && netProfitGrowth < 0 ? [
      segment('Overall, JEC continued to grow through the third quarter of 2026.', 'revenue'),
      segment('Yet for every hundred rupiah of revenue, profit for the parent fell from about nine rupiah to five. Let’s look at where that change occurred.', 'net-profit'),
    ] : [segment('Here is a summary of JEC through the third quarter of 2026, based on public financial reports.', 'revenue', 'net-profit')],
    revenue: [
      segment(`Revenue reached approximately ${moneyEn(snapshot.financial.revenue.current)}.`, 'revenue-value'),
      segment(`Revenue ${changeEn(revenueGrowth)} by approximately ${pctEn(revenueGrowth)} compared with the same period last year.`, 'revenue-chart'),
    ],
    services: [
      segment(`Surgery revenue ${changeEn(surgeryGrowth)} by approximately ${pctEn(surgeryGrowth)}.`, 'surgery'),
      segment(`Polyclinic revenue ${changeEn(polyclinicGrowth)} by approximately ${pctEn(polyclinicGrowth)}.`, 'polyclinic'),
      segment(`Pharmacy revenue ${changeEn(pharmacyGrowth)} by approximately ${pctEn(pharmacyGrowth)}.`, 'pharmacy'),
      segment(`Optical revenue ${changeEn(opticalGrowth)} by approximately ${pctEn(opticalGrowth)}.`, 'optical'),
      segment(`LASIK revenue ${changeEn(lasikGrowth)} by approximately ${pctEn(lasikGrowth)}.`, 'lasik'),
    ],
    profitability: [
      segment(`Revenue ${changeEn(revenueGrowth)} by approximately ${pctEn(revenueGrowth)}.`, 'revenue'),
      segment(`Gross profit ${changeEn(grossProfitGrowth)} by approximately ${pctEn(grossProfitGrowth)}.`, 'gross-profit'),
      segment(`Operating profit ${changeEn(operatingProfitGrowth)} by approximately ${pctEn(operatingProfitGrowth)}. General and administrative costs rose by nearly 31 billion rupiah, outweighing the 12 billion increase in gross profit.`, 'operating-profit'),
      segment(`Net profit attributable to owners of the parent ${changeEn(netProfitGrowth)} by approximately ${pctEn(netProfitGrowth)}.`, 'net-profit'),
    ],
    'balance-sheet': [
      segment('The balance sheet position appears stronger.', 'balance-copy'),
      segment(`Total liabilities ${changeEn(liabilitiesChange)} to approximately ${moneyEn(snapshot.balanceSheet.liabilities.current)}, from ${moneyEn(snapshot.balanceSheet.liabilities.previous)}.`, 'liabilities'),
      segment(`Equity ${changeEn(equityChange)} to approximately ${moneyEn(snapshot.balanceSheet.equity.current)}.`, 'equity'),
    ],
    summary: [
      segment(`Overall, JEC revenue ${changeEn(revenueGrowth)} by ${pctEn(revenueGrowth)}.`, 'revenue-growth'),
      segment(`The balance sheet is stronger, with equity of approximately ${moneyEn(snapshot.balanceSheet.equity.current)}.`, 'equity'),
      segment(`A key area to monitor is net profit, which ${changeEn(netProfitGrowth)} by approximately ${pctEn(netProfitGrowth)}.`, 'net-profit'),
      segment(`LASIK performance also warrants attention: revenue ${changeEn(lasikGrowth)} by approximately ${pctEn(lasikGrowth)}.`, 'lasik'),
    ],
  };

  const scenes: ExecutiveBriefingScene[] = [
    {
      id: "overall",
      type: "overview",
      eyebrow: "EXECUTIVE BRIEFING",
      title: "JEC Performance",
      narration: narrationOf(overviewSegments),
      narrationSegments: overviewSegments,
      minimumVisualMs: 2400,
      payload: {
        revenueTrend: trendOf(revenueGrowth),
        profitabilityTrend: trendOf(netProfitGrowth),
        revenueGrowth,
        netProfitGrowth,
      },
    },

    {
      id: "revenue",
      type: "revenue",
      eyebrow: "GROWTH",
      title: "Revenue",
      narration: narrationOf(revenueSegments),
      narrationSegments: revenueSegments,
      minimumVisualMs: 2600,
      payload: {
        current: snapshot.financial.revenue.current,
        previous: snapshot.financial.revenue.previous,
        growth: revenueGrowth,
        currentLabel: "9M 2026",
        previousLabel: "9M 2025",
      },
    },

    {
      id: "services",
      type: "services",
      eyebrow: "SERVICE PERFORMANCE",
      title: "Revenue by Service",
      narration: narrationOf(serviceSegments),
      narrationSegments: serviceSegments,
      minimumVisualMs: 3400,
      payload: {
        services: [
          {
            key: "surgery",
            label: "Surgery",
            value: snapshot.services.surgery.current,
            growth: surgeryGrowth,
          },
          {
            key: "polyclinic",
            label: "Polyclinic",
            value: snapshot.services.polyclinic.current,
            growth: polyclinicGrowth,
          },
          {
            key: "pharmacy",
            label: "Pharmacy",
            value: snapshot.services.pharmacy.current,
            growth: pharmacyGrowth,
          },
          {
            key: "optical",
            label: "Optical",
            value: snapshot.services.optical.current,
            growth: opticalGrowth,
          },
          {
            key: "lasik",
            label: "LASIK",
            value: snapshot.services.lasik.current,
            growth: lasikGrowth,
            emphasis: true,
          },
        ],
      },
    },

    {
      id: "profitability",
      type: "profitability",
      eyebrow: "ATTENTION",
      title: "Profitability",
      narration: narrationOf(profitabilitySegments),
      narrationSegments: profitabilitySegments,
      minimumVisualMs: 3600,
      payload: {
        metrics: [
          {
            key: "revenue",
            label: "Revenue",
            value: snapshot.financial.revenue.current,
            growth: revenueGrowth,
          },
          {
            key: "gross-profit",
            label: "Gross Profit",
            value: snapshot.financial.grossProfit.current,
            growth: grossProfitGrowth,
          },
          {
            key: "operating-profit",
            label: "Operating Profit",
            value: snapshot.financial.operatingProfit.current,
            growth: operatingProfitGrowth,
          },
          {
            key: "net-profit",
            label: "Net Profit",
            value: snapshot.financial.netProfitParent.current,
            growth: netProfitGrowth,
            emphasis: true,
          },
        ],
      },
    },

    {
      id: "balance-sheet",
      type: "balance-sheet",
      eyebrow: "FINANCIAL POSITION",
      title: "Stronger Balance Sheet",
      narration: narrationOf(balanceSegments),
      narrationSegments: balanceSegments,
      minimumVisualMs: 3400,
      payload: {
        assets: {
          current: snapshot.balanceSheet.assets.current,
          previous: snapshot.balanceSheet.assets.previous,
          growth: metricGrowth(snapshot.balanceSheet.assets),
        },
        liabilities: {
          current: snapshot.balanceSheet.liabilities.current,
          previous: snapshot.balanceSheet.liabilities.previous,
          growth: liabilitiesChange,
        },
        equity: {
          current: snapshot.balanceSheet.equity.current,
          previous: snapshot.balanceSheet.equity.previous,
          growth: equityChange,
        },
      },
    },

    {
      id: "summary",
      type: "summary",
      eyebrow: "EXECUTIVE SUMMARY",
      title: "JEC at a Glance",
      narration: narrationOf(summarySegments),
      narrationSegments: summarySegments,
      minimumVisualMs: 3200,
      payload: {
        highlights: [
          {
            key: "revenue-growth",
            label: "Revenue Growth",
            value: formatPct(revenueGrowth),
            trend: trendOf(revenueGrowth),
          },
          {
            key: "equity",
            label: "Equity",
            value: formatIdrLong(snapshot.balanceSheet.equity.current),
            trend: trendOf(equityChange),
          },
          {
            key: "net-profit",
            label: "Net Profit",
            value: formatPct(netProfitGrowth),
            trend: trendOf(netProfitGrowth),
          },
          {
            key: "lasik",
            label: "LASIK",
            value: formatPct(lasikGrowth),
            trend: trendOf(lasikGrowth),
          },
        ],
        disclaimer:
          "Public data only · 9M 2026 · Unaudited · No internal root-cause analysis",
      },
    },
  ];

  return {
    id: "jec-executive-q3-2026",
    title: "JEC Executive Briefing",
    subtitle: "Cora · Public Financial Intelligence",
    periodLabel: snapshot.period.label,
    sourceLabel: snapshot.period.audited
      ? "Public Financial Report"
      : "Public Financial Report · Unaudited",
    scenes: language === 'en' ? scenes.map(scene => ({...scene, narrationSegments:english[scene.id], narration:narrationOf(english[scene.id])})) : scenes,
  };
}
