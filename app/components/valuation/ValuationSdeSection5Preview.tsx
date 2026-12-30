'use client';

import dynamic from 'next/dynamic';
import type { MonthlyDataRow } from '@/app/types';
import type { SdeValuationPreviewModel } from '@/lib/sde-valuation-preview-model';
import type { SdeExecutiveSummary, SdeExecutiveFinancialSummary, SdeRecommendation } from '@/lib/sde-recommendations';
import ValuationBalanceSheetQualityPreview from './ValuationBalanceSheetQualityPreview';
import { balanceSheetSummary, buildBalanceSheetQuality } from '@/lib/sde/balance-sheet-quality';
import { formatMoneyCompact, getCurrencySymbol } from '@/lib/format/currency';
import type { QoeSummaryBucket } from '@/lib/sde/qoe-adjustment-summary';
import {
  CashFlowQualityFlagDetail,
  CashFlowQualityMetricDetail,
  CustomerQualityFlagDetail,
  CustomerQualityMetricDetail,
  RevenueQualityFlagDetail,
  RevenueQualityMetricDetail,
} from '@/app/components/valuation/QualityPrintDetails';
import CustomerQualityBenchmarkComparison from '@/app/components/valuation/CustomerQualityBenchmarkComparison';
import QoeAdjustmentSummary from './QoeAdjustmentSummary';
import { useEffect, useState } from 'react';
import { taxReturnConclusion } from '@/lib/cash-proof/tax-return';
import { fetchCashProof } from './cashProofClient';

const LineChart = dynamic(() => import('@/app/components/charts/Charts').then((mod) => mod.LineChart), { ssr: false });

type Selections = Record<string, boolean>;

type Props = {
  model: SdeValuationPreviewModel;
  monthly: MonthlyDataRow[];
  selections: Selections;
  companyName: string;
  latestFinancialSource: string | null;
  sdeExecutiveSummaryApi: SdeExecutiveSummary | null;
  sdeExecutiveFinancialSummaryApi: SdeExecutiveFinancialSummary | null;
  sdeRecommendationsApi: SdeRecommendation[];
  currency?: string | null;
  locale?: string | null;
  /** `qoe` renders the QoE Report summary: EBITDA metrics in place of SDE valuation. */
  variant?: 'sde' | 'qoe';
  /** Per-adjustment breakdown shown after the Quality of Earnings charts. */
  adjustmentSummary?: QoeSummaryBucket[];
  /** Adjusted income statements shown at the end of the Quality of Earnings section. */
  qualityOfEarningsStatements?: React.ReactNode;
  /** QoE only: Revenue Quality cites the Cash Proof tax return comparison for this company. */
  companyId?: string | null;
  /** Report header subtitle; defaults to the section name for the variant. */
  reportSubtitle?: string;
  /** Report header title for the valuation variant; names the consultant firm when the company has one. */
  reportTitle?: string;
  /** Leaves off the report title box, for pages placed inside another report's section. */
  hideReportHeader?: boolean;
  /** Content shown at the end of a page, keyed by its selection key (e.g. `sde_revenueQuality`). */
  categoryFooters?: Partial<Record<string, React.ReactNode>>;
  /** Starts each quality category after the first on a new page, under a larger title. */
  separateCategoryPages?: boolean;
};

/** The Cash Proof's tax return conclusion, or nothing when no returns are in the cash proof. */
function TaxReturnRevenueNote({ companyId }: { companyId: string }) {
  const [result, setResult] = useState<{ companyId: string; text: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchCashProof(companyId)
      .then((data) => {
        const years = data.taxReturns ?? [];
        const tolerance = data.revenueReconciliation?.tolerancePct ?? data.engagement?.revenueTolerancePct ?? 0;
        const text = years.some((y) => y.status !== 'NOT_PROVIDED') ? taxReturnConclusion(years, tolerance) : '';
        if (!cancelled) setResult({ companyId, text });
      })
      .catch(() => {
        if (!cancelled) setResult({ companyId, text: '' });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);
  if (!result || result.companyId !== companyId) return <div data-report-loading="true" />;
  if (!result.text) return null;
  return (
    <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.6, marginBottom: '10px' }}>
      <strong>Tax returns:</strong> {result.text}
    </p>
  );
}

const sectionTitle = (title: string, large = false) => (
  <div
    data-word-heading="2"
    data-word-pt={large ? '18' : '14'}
    style={{ fontSize: large ? '20px' : '14px', fontWeight: 800, color: '#1e293b', margin: '16px 0 10px 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}
  >
    {title}
  </div>
);

/** Quality categories in report order, by selection key. */
const QUALITY_CATEGORY_KEYS = ['sde_revenueQuality', 'sde_customerQuality', 'sde_cashFlowQuality', 'sde_workingCapital', 'sde_balanceSheetQuality'];

function ExecutiveSummary({ children, hideTitle = false }: { children: React.ReactNode; hideTitle?: boolean }) {
  return (
    <div className="sde-executive-summary">
      {!hideTitle && <div className="sde-executive-summary-title">Executive Summary</div>}
      <p>{children}</p>
    </div>
  );
}

export function EbitdaMarginComboChart({
  data,
  currency,
  locale,
}: {
  data: Array<{ year: number; revenue: number; ebitdaMargin: number }>;
  currency?: string | null;
  locale?: string | null;
}) {
  const symbol = getCurrencySymbol(currency, locale);
  if (data.length === 0) {
    return <div style={{ fontSize: '12px', color: '#64748b', padding: '24px 0' }}>Not enough data to render chart.</div>;
  }
  return (
    <svg viewBox="0 0 760 320" style={{ width: '100%', height: 'auto' }}>
      {(() => {
        const width = 760;
        const height = 320;
        const pad = { top: 28, right: 56, bottom: 42, left: 56 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;
        const maxRevenue = Math.max(...data.map((d) => d.revenue), 1);
        const maxMargin = Math.max(...data.map((d) => d.ebitdaMargin), 1);
        const xStep = chartW / data.length;
        const barW = Math.min(56, xStep * 0.55);
        const linePoints = data
          .map((d, idx) => {
            const x = pad.left + xStep * idx + xStep / 2;
            const y = pad.top + chartH - (Math.max(0, d.ebitdaMargin) / maxMargin) * chartH;
            return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
          })
          .join(' ');

        return (
          <>
            <line x1={pad.left} y1={height - pad.bottom} x2={width - pad.right} y2={height - pad.bottom} stroke="#cbd5e1" strokeWidth="2" />
            <line x1={pad.left} y1={pad.top} x2={pad.left} y2={height - pad.bottom} stroke="#cbd5e1" strokeWidth="2" />
            <line x1={width - pad.right} y1={pad.top} x2={width - pad.right} y2={height - pad.bottom} stroke="#cbd5e1" strokeWidth="1" />
            {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
              const y = pad.top + chartH - chartH * pct;
              const leftVal = Math.round((maxRevenue * pct) / 1_000_000);
              const rightVal = (maxMargin * pct).toFixed(1);
              return (
                <g key={pct}>
                  <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                  <text x={pad.left - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b">
                    {symbol}{leftVal}M
                  </text>
                  <text x={width - pad.right + 8} y={y + 4} textAnchor="start" fontSize="10" fill="#64748b">
                    {rightVal}%
                  </text>
                </g>
              );
            })}
            {data.map((d, idx) => {
              const centerX = pad.left + xStep * idx + xStep / 2;
              const barH = (d.revenue / maxRevenue) * chartH;
              const barY = pad.top + chartH - barH;
              const marginY = pad.top + chartH - (Math.max(0, d.ebitdaMargin) / maxMargin) * chartH;
              return (
                <g key={d.year}>
                  <rect x={centerX - barW / 2} y={barY} width={barW} height={barH} fill="#1d76c3" rx="3" />
                  <text x={centerX} y={barY + 16} textAnchor="middle" fontSize="10" fill="white" fontWeight="700">
                    {symbol}{Math.round(d.revenue / 1_000_000)}
                  </text>
                  <circle cx={centerX} cy={marginY} r="4" fill="#5fbcd3" stroke="white" strokeWidth="1.5" />
                  <text x={centerX} y={marginY - 8} textAnchor="middle" fontSize="10" fill="#0f766e" fontWeight="700">
                    {d.ebitdaMargin.toFixed(1)}%
                  </text>
                  <text x={centerX} y={height - pad.bottom + 16} textAnchor="middle" fontSize="10" fill="#475569">
                    {d.year}
                  </text>
                </g>
              );
            })}
            <path d={linePoints} fill="none" stroke="#5fbcd3" strokeWidth="2.5" />
          </>
        );
      })()}
    </svg>
  );
}

function QoeWaterfallChart({
  ttmEbitdaAnalysis,
  qoeOwnerSalaryAdjustment,
  qoePersonalAutoLease,
  qoeOneTimeExpenses,
  qoeOneTimeRevenue,
  qualityOfEarnings,
  currency,
  locale,
}: {
  ttmEbitdaAnalysis: number;
  qoeOwnerSalaryAdjustment: number;
  qoePersonalAutoLease: number;
  qoeOneTimeExpenses: number;
  qoeOneTimeRevenue: number;
  qualityOfEarnings: number;
  currency?: string | null;
  locale?: string | null;
}) {
  const compact = (value: number) => formatMoneyCompact(value, { currency, locale });
  const steps = [
    { label: 'EBITDA', type: 'base' as const, value: ttmEbitdaAnalysis },
    { label: 'Compensation adj.', type: 'delta' as const, value: qoeOwnerSalaryAdjustment },
    { label: 'Personal exp.', type: 'delta' as const, value: qoePersonalAutoLease },
    { label: 'Non-Recurring', type: 'delta' as const, value: qoeOneTimeExpenses },
    { label: 'One-time rev', type: 'delta' as const, value: qoeOneTimeRevenue },
    { label: 'Quality of Earnings', type: 'total' as const, value: qualityOfEarnings },
  ];

  let running = 0;
  const bars = steps.map((step) => {
    if (step.type === 'base') {
      running = step.value;
      return { ...step, start: 0, end: step.value };
    }
    if (step.type === 'delta') {
      const start = running;
      running = running + step.value;
      return { ...step, start, end: running };
    }
    return { ...step, start: 0, end: step.value };
  });

  const extentValues = [0, ...bars.flatMap((b) => [b.start, b.end])];
  const minY = Math.min(...extentValues);
  const maxY = Math.max(...extentValues);
  const range = Math.max(1, maxY - minY);

  return (
    <svg viewBox="0 0 760 320" style={{ width: '100%', height: 'auto' }}>
      {(() => {
        const width = 760;
        const height = 320;
        const pad = { top: 24, right: 20, bottom: 58, left: 70 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;
        const yOf = (v: number) => pad.top + chartH - ((v - minY) / range) * chartH;
        const zeroY = yOf(0);
        const xStep = chartW / bars.length;
        const barW = Math.min(80, xStep * 0.62);

        return (
          <>
            {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
              const val = minY + range * pct;
              const y = yOf(val);
              return (
                <g key={pct}>
                  <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                  <text x={pad.left - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b">
                    {compact(val)}
                  </text>
                </g>
              );
            })}
            <line x1={pad.left} y1={zeroY} x2={width - pad.right} y2={zeroY} stroke="#94a3b8" strokeWidth="1.5" />
            <line x1={pad.left} y1={pad.top} x2={pad.left} y2={height - pad.bottom} stroke="#cbd5e1" strokeWidth="2" />

            {bars.map((bar, idx) => {
              const cx = pad.left + xStep * idx + xStep / 2;
              const yTop = yOf(Math.max(bar.start, bar.end));
              const yBottom = yOf(Math.min(bar.start, bar.end));
              const isIncrease = bar.end >= bar.start;
              const fill =
                bar.type === 'base' || bar.type === 'total' ? '#1d76c3' : isIncrease ? '#10b981' : '#ef4444';
              const delta = bar.end - bar.start;
              return (
                <g key={bar.label}>
                  <rect x={cx - barW / 2} y={yTop} width={barW} height={Math.max(2, yBottom - yTop)} fill={fill} rx="3" />
                  <text x={cx} y={yTop - 6} textAnchor="middle" fontSize="10" fill="#334155" fontWeight="700">
                    {bar.type === 'delta'
                      ? `${delta >= 0 ? '+' : '-'}${compact(Math.abs(delta))}`
                      : compact(bar.end)}
                  </text>
                  <text x={cx} y={height - pad.bottom + 14} textAnchor="middle" fontSize="9" fill="#475569">
                    {bar.label}
                  </text>
                  {idx < bars.length - 1 && (
                    <line
                      x1={cx + barW / 2}
                      y1={yOf(bar.end)}
                      x2={pad.left + xStep * (idx + 1) + xStep / 2 - barW / 2}
                      y2={yOf(bar.end)}
                      stroke="#94a3b8"
                      strokeWidth="1.5"
                      strokeDasharray="4,3"
                    />
                  )}
                </g>
              );
            })}
          </>
        );
      })()}
    </svg>
  );
}

export default function ValuationSdeSection5Preview(props: Props) {
  const { model, monthly, selections, companyName, latestFinancialSource, sdeExecutiveFinancialSummaryApi, sdeRecommendationsApi, currency, locale, variant = 'sde', adjustmentSummary, qualityOfEarningsStatements, companyId, reportSubtitle, reportTitle = 'Corelytics Valuation Report', hideReportHeader = false, categoryFooters, separateCategoryPages = false } = props;
  const firstCategory = QUALITY_CATEGORY_KEYS.find((key) => selections[key]);
  const categoryClass = (key: string) =>
    separateCategoryPages && key !== firstCategory ? 'valuation-print-category valuation-section-print-page' : 'valuation-print-category';
  const categoryTitle = (title: string) => sectionTitle(title, separateCategoryPages);
  const isQoe = variant === 'qoe';
  const fmt = model.formatDollars;
  const compact = (value: number) => formatMoneyCompact(value, { currency, locale });
  const materialAdjustments = [
    { category: 'owner compensation', adjustment: model.qoeOwnerSalaryAdjustment },
    { category: 'personal / discretionary expenses', adjustment: model.qoePersonalAutoLease },
    { category: 'non-recurring expenses', adjustment: model.qoeOneTimeExpenses },
    { category: 'one-time revenue', adjustment: model.qoeOneTimeRevenue },
  ].filter(({ adjustment }) => Math.abs(adjustment) >= 0.5);
  const ttmRevenue = monthly.slice(-12).reduce((total, row) => total + (Number(row?.revenue) || 0), 0);
  const ebitdaMarginPct = ttmRevenue !== 0 ? (model.ttmEbitdaAnalysis / ttmRevenue) * 100 : null;
  const adjustedEbitdaMarginPct = ttmRevenue !== 0 ? (model.qualityOfEarnings / ttmRevenue) * 100 : null;
  const adjustmentPctOfEbitda =
    Math.abs(model.ttmEbitdaAnalysis) >= 0.5 ? (model.qoeTotalAdjustments / Math.abs(model.ttmEbitdaAnalysis)) * 100 : null;
  const signedMoney = (value: number) => `${value >= 0 ? '+' : '−'}${fmt(Math.abs(value))}`;
  const joinWithAnd = (items: string[]) =>
    items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  const qoeExecutiveSummary = (() => {
    const reported = model.ttmEbitdaAnalysis;
    const adjusted = model.qualityOfEarnings;
    const net = model.qoeTotalAdjustments;
    const adjustmentItems = (() => {
      const bucketPrefix: Record<QoeSummaryBucket['bucket'], string> = {
        OWNER_COMP: '',
        PERSONAL: 'personal',
        NON_RECURRING: 'non-recurring',
        ONE_TIME_REVENUE: 'one-time',
      };
      const otherLabel: Record<QoeSummaryBucket['bucket'], string> = {
        OWNER_COMP: 'other owner compensation',
        PERSONAL: 'other personal / discretionary expenses',
        NON_RECURRING: 'other non-recurring expenses',
        ONE_TIME_REVENUE: 'other one-time revenue',
      };
      const lineItems = (adjustmentSummary || []).flatMap((bucket) =>
        bucket.lines.map((line) => {
          const label = line.label.toLowerCase();
          const prefix = bucketPrefix[bucket.bucket];
          return {
            label:
              label === 'other' ? otherLabel[bucket.bucket] : prefix && !label.includes(prefix) ? `${prefix} ${label}` : label,
            impact: line.effect === 'deduct' ? -Math.abs(line.total) : line.total,
          };
        }),
      ).filter(({ impact }) => Math.abs(impact) >= 0.5);
      const lineItemNet = lineItems.reduce((total, item) => total + item.impact, 0);
      if (lineItems.length > 0 && Math.abs(lineItemNet - net) < 1) return lineItems;
      return materialAdjustments.map(({ category, adjustment }) => ({ label: category, impact: adjustment }));
    })().sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
    const scheduleShown = Boolean(adjustmentSummary?.length) && selections.sde_ebitdaAdjustments;
    const scheduleReference = `the Adjustment Summary in the ${isQoe ? 'Quality of Earnings' : 'Recasted EBITDA'} section`;

    const parts: string[] = [];
    if (adjustmentItems.length === 0) {
      parts.push(
        `Reported trailing 12-month EBITDA is ${fmt(reported)}. No normalization adjustments were made, so Adjusted EBITDA equals reported EBITDA.`,
      );
    } else {
      parts.push(
        `Adjusted EBITDA for the trailing 12 months is ${fmt(adjusted)}, compared with reported EBITDA of ${fmt(reported)}, a net ${
          net >= 0 ? 'increase' : 'decrease'
        } of ${fmt(Math.abs(net))}${adjustmentPctOfEbitda !== null ? ` (${Math.abs(adjustmentPctOfEbitda).toFixed(1)}%)` : ''}.`,
      );
      const describe = (item: { label: string; impact: number }) => `${item.label} (${signedMoney(item.impact)})`;
      if (adjustmentItems.length <= 2) {
        parts.push(
          adjustmentItems.length === 1
            ? `The change reflects a single adjustment for ${describe(adjustmentItems[0])}.`
            : `The change reflects two adjustments: ${joinWithAnd(adjustmentItems.map(describe))}.`,
        );
      } else {
        const gross = adjustmentItems.reduce((total, item) => total + Math.abs(item.impact), 0);
        const drivers = adjustmentItems.filter((item, idx) => idx === 0 || (idx < 2 && Math.abs(item.impact) / gross >= 0.15));
        const remaining = adjustmentItems.slice(drivers.length);
        const remainingNet = remaining.reduce((total, item) => total + item.impact, 0);
        parts.push(
          `Across ${adjustmentItems.length} adjustments, the change is driven primarily by ${joinWithAnd(drivers.map(describe))}; the remaining ${
            remaining.length
          } ${remaining.length === 1 ? 'adjustment nets' : 'adjustments net'} to ${signedMoney(remainingNet)}.`,
        );
      }
    }
    if (ebitdaMarginPct !== null && adjustedEbitdaMarginPct !== null) {
      const marginDelta = adjustedEbitdaMarginPct - ebitdaMarginPct;
      parts.push(
        Math.abs(marginDelta) < 0.05
          ? `On trailing 12-month revenue of ${fmt(ttmRevenue)}, the EBITDA margin is ${ebitdaMarginPct.toFixed(1)}%.`
          : `On trailing 12-month revenue of ${fmt(ttmRevenue)}, the EBITDA margin ${marginDelta > 0 ? 'improves' : 'declines'} from ${ebitdaMarginPct.toFixed(
              1,
            )}% reported to ${adjustedEbitdaMarginPct.toFixed(1)}% adjusted.`,
      );
    }
    if (adjustmentItems.length > 0) {
      if (adjustmentPctOfEbitda !== null && Math.abs(adjustmentPctOfEbitda) >= 20) {
        parts.push(
          `Because net adjustments exceed 20% of reported EBITDA, Adjusted EBITDA depends materially on them${
            scheduleShown ? `; the basis for each adjustment is set out in ${scheduleReference}` : ''
          }.`,
        );
      } else if (scheduleShown) {
        parts.push(`The basis for each adjustment is set out in ${scheduleReference}.`);
      }
    }
    return parts.join(' ');
  })();
  const qoeSectionSummary = (() => {
    if (materialAdjustments.length === 0) {
      return `No normalization adjustments were made, so Adjusted EBITDA equals trailing 12-month EBITDA of ${fmt(model.ttmEbitdaAnalysis)}.`;
    }
    const byCategory = [...materialAdjustments]
      .sort((a, b) => Math.abs(b.adjustment) - Math.abs(a.adjustment))
      .map(({ category, adjustment }) => `${category} ${signedMoney(adjustment)}`);
    return `Adjusted EBITDA of ${fmt(model.qualityOfEarnings)} reflects net adjustments of ${signedMoney(model.qoeTotalAdjustments)} to trailing 12-month EBITDA of ${fmt(
      model.ttmEbitdaAnalysis,
    )}. ${byCategory.length === 1 ? 'All adjustments fall under' : 'By category:'} ${joinWithAnd(byCategory)}. The EBITDA Normalization schedule below bridges reported EBITDA to Adjusted EBITDA${
      adjustmentSummary?.length ? ', and the Adjustment Summary shows each adjustment and the accounts it comes from' : ''
    }.`;
  })();
  const cashFlowSummary = (() => {
    const cf = model.cashFlowQualityInsights;
    const conversionWarn = model.sdeSectorBenchmarks.cashFlow.cashConversionWarn;
    const freeCashAfterMaintenance = cf.ttmOperatingCashFlow - cf.maintenanceCapexEstimate;
    const parts = [
      `Over the trailing 12 months, operating cash flow was ${fmt(cf.ttmOperatingCashFlow)}, or ${cf.cashConversionPct.toFixed(1)}% of EBITDA of ${fmt(cf.ttmEbitda)}, ${
        cf.cashConversionPct < conversionWarn ? 'below' : 'at or above'
      } the ${conversionWarn.toFixed(0)}% sector threshold for cash conversion.`,
      `After an estimated ${fmt(cf.maintenanceCapexEstimate)} of maintenance CapEx, based on depreciation, free cash flow was ${fmt(freeCashAfterMaintenance)}, or ${cf.fcfDurabilityPct.toFixed(1)}% of EBITDA.`,
      cf.capexGap > 0.5
        ? `Reported CapEx of ${fmt(cf.ttmReportedCapex)} was ${fmt(cf.capexGap)} below the maintenance estimate, which may indicate deferred reinvestment.`
        : `Reported CapEx of ${fmt(cf.ttmReportedCapex)} covered the maintenance estimate.`,
    ];
    return parts.join(' ');
  })();
  const sdeSectionSummary = (() => {
    const multiple = `${model.sdeMultiplier.toFixed(1)}x`;
    if (materialAdjustments.length === 0) {
      return `No normalization adjustments were made, so trailing 12-month SDE equals EBITDA of ${fmt(model.ttmEbitdaAnalysis)} and there is no valuation impact from adjustments.`;
    }
    const byCategory = [...materialAdjustments]
      .sort((a, b) => Math.abs(b.adjustment) - Math.abs(a.adjustment))
      .map(({ category, adjustment }) => `${category} ${signedMoney(adjustment)} (${signedMoney(adjustment * model.sdeMultiplier)} of value)`);
    return `Trailing 12-month SDE of ${fmt(model.ttmSDE)} reflects net adjustments of ${signedMoney(model.qoeTotalAdjustments)} to EBITDA of ${fmt(
      model.ttmEbitdaAnalysis,
    )}; at the ${multiple} SDE multiple, these adjustments change indicated value by ${signedMoney(model.qoeTotalAdjustments * model.sdeMultiplier)}. ${
      byCategory.length === 1 ? 'All adjustments fall under' : 'By category:'
    } ${joinWithAnd(byCategory)}. The SDE Analysis schedule below bridges EBITDA to SDE${
      adjustmentSummary?.length ? ', and the Adjustment Summary shows each adjustment and the accounts it comes from' : ''
    }.`;
  })();
  const sectorMultipleRange = model.sdeSectorBenchmarks.sdeMultipleRange;
  const sectorMultipleMidpoint = (sectorMultipleRange.low + sectorMultipleRange.high) / 2;
  const sectorMultiplePosition =
    model.sdeMultiplier < sectorMultipleRange.low
      ? 'below'
      : model.sdeMultiplier > sectorMultipleRange.high
        ? 'above'
        : model.sdeMultiplier <= sectorMultipleMidpoint
          ? 'within the lower half of'
          : 'within the upper half of';

  // The wrapper keeps the badge inline so Word shades only the label, not the whole table cell.
  const flagBadge = (triggered: boolean, severity: string) => (
    <div style={{ flexShrink: 0 }}>
    <span
      style={{
        display: 'inline-block',
        fontSize: '12px',
        fontWeight: 700,
        color: triggered ? 'white' : '#334155',
        background: triggered ? (severity === 'high' ? '#ef4444' : severity === 'low' ? '#94a3b8' : '#f59e0b') : '#e2e8f0',
        borderRadius: '999px',
        padding: '5px 10px',
        minWidth: '72px',
        textAlign: 'center',
      }}
    >
      {triggered ? `Flagged (${severity})` : 'Normal'}
    </span>
    </div>
  );

  return (
    <div className="valuation-sde-print-root" style={{ border: '1px solid #e2e8f0', borderRadius: '10px', overflow: 'hidden', background: '#fff' }}>
      <style>{`
        /* Screen: each category (a–g) is its own “page” in the preview — scroll one viewport per block */
        @media screen {
          .valuation-sde-print-root .valuation-print-category {
            min-height: min(88vh / var(--app-scale, 1), 960px);
            box-sizing: border-box;
            padding-bottom: 32px;
            margin-bottom: 0;
            border-bottom: 1px solid #e2e8f0;
          }
          .valuation-sde-print-root .valuation-print-category:last-child {
            border-bottom: none;
          }
        }
        @media print {
          @page {
            size: letter portrait;
            margin: 0 0.3in 0.3in;
          }
          html,
          body {
            width: auto !important;
            min-height: 11in !important;
            background: #fff !important;
          }
          .valuation-sde-print-root {
            border: none !important;
            border-radius: 0 !important;
            width: 7.9in !important;
            max-width: 100% !important;
          }
          .valuation-sde-print-root > .sde-report-header {
            display: block !important;
            padding: 0.5in 0 8px !important;
            border-bottom: 1px solid #e2e8f0 !important;
          }
          .valuation-sde-print-root > div:last-child {
            padding: 0 !important;
            display: block !important;
          }
          .valuation-sde-print-root .valuation-print-category {
            box-sizing: border-box !important;
            min-height: 10.7in !important;
            padding: 0.5in 0 0 !important;
            border-bottom: none !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .valuation-sde-print-root .valuation-print-category + .valuation-print-category {
            break-before: page;
            page-break-before: always;
          }
          .valuation-sde-print-root > div:last-child > .valuation-print-category:first-child {
            min-height: auto !important;
            padding-top: 6px !important;
            break-before: auto !important;
            page-break-before: auto !important;
          }
          .valuation-sde-print-root .valuation-print-category > div:first-child {
            margin-top: 7px !important;
          }
          .valuation-sde-print-root .sde-executive-summary {
            margin: 0 0 6px !important;
            padding: 6px 8px !important;
            border: 1px solid #bfdbfe !important;
            border-radius: 5px !important;
            background: #eff6ff !important;
            color: #334155 !important;
          }
          .valuation-sde-print-root .sde-executive-summary-title {
            margin-bottom: 2px !important;
            color: #1e3a8a !important;
            font-weight: 800 !important;
          }
          .valuation-sde-print-root .sde-executive-summary p {
            margin: 0 !important;
          }
          .valuation-sde-print-root div[style*="padding: 12px"] {
            padding: 7px !important;
          }
          .valuation-sde-print-root div[style*="padding: 10px"] {
            padding: 6px !important;
          }
          .valuation-sde-print-root div[style*="margin-bottom: 10px"] {
            margin-bottom: 5px !important;
          }
          .valuation-sde-print-root div[style*="margin-top: 12px"] {
            margin-top: 6px !important;
          }
          .valuation-sde-print-root svg,
          .valuation-sde-print-root .recharts-wrapper {
            max-height: 1.65in !important;
          }
          .valuation-sde-print-root svg {
            width: 100% !important;
            height: auto !important;
          }
          .valuation-sde-print-root table,
          .valuation-sde-print-root svg,
          .valuation-sde-print-root .recharts-wrapper {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-grid {
            grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
            gap: 4px !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card {
            min-width: 0 !important;
            padding: 4px !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div:first-child {
            margin-bottom: 3px !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div:not(:first-child) {
            padding-top: 0 !important;
            padding-bottom: 1px !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div[style*="display: flex"] {
            align-items: flex-start !important;
            gap: 2px !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div[style*="display: flex"] > span:first-child {
            min-width: 0 !important;
            overflow-wrap: anywhere !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div[style*="display: flex"] > span:last-child {
            flex-shrink: 0 !important;
            white-space: nowrap !important;
          }
          .valuation-sde-print-root .sde-ebitda-adjustment-card > div[style*="margin-top: 8px"] {
            margin-top: 2px !important;
            padding-top: 2px !important;
          }
          .valuation-sde-print-root .sde-ebitda-charts {
            gap: 4px !important;
            margin-top: 5px !important;
          }
          .valuation-sde-print-root .sde-ebitda-charts svg {
            max-height: 1.35in !important;
          }
          .valuation-sde-print-root .sde-revenue-quality-chart-row {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
      {!hideReportHeader && (
        <div className="sde-report-header" style={{ padding: '18px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
          <div style={{ fontSize: '20px', color: '#0f172a', fontWeight: 800, letterSpacing: '-0.02em' }}>{isQoe ? 'Corelytics QoE Report' : reportTitle}</div>
          <div style={{ fontSize: '18px', color: '#1e293b', fontWeight: 800, marginTop: '6px' }}>{reportSubtitle || (isQoe ? 'QoE Summary' : 'SDE Valuation')}</div>
          <div style={{ fontSize: '16px', color: '#475569', marginTop: '4px', lineHeight: 1.45 }}>
            Prepared for: <strong>{companyName || 'Selected Company'}</strong> | Generated: {new Date().toLocaleDateString('en-US')}
          </div>
        </div>
      )}

      <div style={{ padding: '16px 18px', display: 'grid', gap: 0 }}>
        {selections.sde_executiveSummary && (
          <div className="valuation-print-category">
            {sectionTitle('Executive Summary')}
            <ExecutiveSummary hideTitle>
              {isQoe
                ? qoeExecutiveSummary
                : `Trailing 12-month SDE is ${fmt(model.ttmSDE)}. The valuation range is ${fmt(model.sdeLowValuation)} at ${model.sdeLowMultiplier.toFixed(1)}x to ${fmt(model.sdeHighValuation)} at ${model.sdeHighMultiplier.toFixed(1)}x, with a desired price of ${fmt(model.sdeValuation)} at a ${model.sdeMultiplier.toFixed(1)}x SDE multiple. The desired-price multiple is ${sectorMultiplePosition} the ${model.sdeSectorBenchmarks.sectorLabel} sector range of ${sectorMultipleRange.low.toFixed(1)}x–${sectorMultipleRange.high.toFixed(1)}x.`}
            </ExecutiveSummary>
            <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '12px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b', marginBottom: '10px' }}>
                {isQoe ? 'Quality of Earnings (Trailing 12 Months)' : <>Seller&apos;s Discretionary Earnings (SDE) Method</>}
              </div>
              {isQoe ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', marginBottom: '12px' }}>
                  <div style={{ background: '#f0fdf4', borderRadius: '8px', padding: '12px' }}>
                    <div style={{ fontSize: '14px', color: '#64748b', marginBottom: '4px' }}>EBITDA</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: '#10b981' }}>{fmt(model.ttmEbitdaAnalysis)}</div>
                    {ebitdaMarginPct !== null && <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{ebitdaMarginPct.toFixed(1)}% margin</div>}
                  </div>
                  <div style={{ background: '#ffffff', borderRadius: '8px', padding: '12px', border: '1px solid #e2e8f0' }}>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b', marginBottom: '4px' }}>Total Adjustments</div>
                    <div style={{ fontSize: '24px', fontWeight: 700, color: model.qoeTotalAdjustments < 0 ? '#ef4444' : '#10b981' }}>
                      {model.qoeTotalAdjustments >= 0 ? '+' : '−'}{fmt(Math.abs(model.qoeTotalAdjustments))}
                    </div>
                    {adjustmentPctOfEbitda !== null && <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{adjustmentPctOfEbitda >= 0 ? '+' : ''}{adjustmentPctOfEbitda.toFixed(1)}% of EBITDA</div>}
                  </div>
                  <div style={{ background: '#ecfdf5', borderRadius: '8px', padding: '12px', border: '1px solid #86efac' }}>
                    <div style={{ fontSize: '13px', fontWeight: 700, color: '#14532d' }}>Adjusted EBITDA</div>
                    <div style={{ fontSize: '22px', fontWeight: 800, color: '#14532d' }}>{fmt(model.qualityOfEarnings)}</div>
                    {adjustedEbitdaMarginPct !== null && <div style={{ fontSize: '12px', color: '#166534', marginTop: '2px' }}>{adjustedEbitdaMarginPct.toFixed(1)}% margin</div>}
                  </div>
                </div>
              ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px', marginBottom: '12px' }}>
                <div style={{ background: '#f0fdf4', borderRadius: '8px', padding: '12px' }}>
                  <div style={{ fontSize: '14px', color: '#64748b', marginBottom: '4px' }}>Trailing 12 Months SDE</div>
                  <div style={{ fontSize: '24px', fontWeight: 700, color: '#10b981' }}>${Math.round(model.ttmSDE).toLocaleString()}</div>
                </div>
                <div style={{ background: '#ffffff', borderRadius: '8px', padding: '12px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b', marginBottom: '4px' }}>Low Valuation</div>
                  <div style={{ fontSize: '24px', fontWeight: 700, color: '#10b981' }}>{fmt(model.sdeLowValuation)}</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>{model.sdeLowMultiplier.toFixed(1)}x SDE</div>
                </div>
                <div style={{ background: '#ecfdf5', borderRadius: '8px', padding: '12px', border: '1px solid #86efac' }}>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#14532d', marginBottom: '4px' }}>Desired Price</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: '#14532d' }}>{fmt(model.sdeValuation)}</div>
                  <div style={{ fontSize: '12px', color: '#166534', marginTop: '4px' }}>{model.sdeMultiplier.toFixed(1)}x SDE</div>
                </div>
                <div style={{ background: '#ffffff', borderRadius: '8px', padding: '12px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b', marginBottom: '4px' }}>High Valuation</div>
                  <div style={{ fontSize: '24px', fontWeight: 700, color: '#10b981' }}>{fmt(model.sdeHighValuation)}</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>{model.sdeHighMultiplier.toFixed(1)}x SDE</div>
                </div>
              </div>
              )}
              {sdeExecutiveFinancialSummaryApi?.scorecard && sdeExecutiveFinancialSummaryApi.scorecard.length > 0 && (
                <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: '8px' }}>
                  {sdeExecutiveFinancialSummaryApi.scorecard.map((row) => (
                    <div key={row.area} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#fff' }}>
                      <div style={{ fontSize: '11px', color: '#64748b', textTransform: 'capitalize' }}>{row.area.replace(/_/g, ' ')}</div>
                      <div style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>{row.headlineMetric}</div>
                      <div style={{ fontSize: '12px', color: '#475569' }}>{row.value}</div>
                      <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>{row.impactValue}</div>
                    </div>
                  ))}
                </div>
              )}
              {sdeRecommendationsApi.length > 0 && (
                <div style={{ marginTop: '12px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Recommendations</div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    {sdeRecommendationsApi.slice(0, 12).map((rec) => (
                      <div key={rec.id} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#fff' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>{rec.title}</span>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>
                            {rec.priority} · {rec.module}
                          </span>
                        </div>
                        <div style={{ fontSize: '12px', color: '#475569', marginTop: '4px', lineHeight: 1.5 }}>{rec.rationale}</div>
                        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                          EBITDA impact (range): ${Math.round(rec.impactRange.low).toLocaleString()} – ${Math.round(rec.impactRange.high).toLocaleString()} · {rec.horizon}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {selections.sde_ebitdaAdjustments && (
          <div className="valuation-print-category">
            {sectionTitle(isQoe ? 'Quality of Earnings' : 'Recasted EBITDA')}
            <ExecutiveSummary>{isQoe ? qoeSectionSummary : sdeSectionSummary}</ExecutiveSummary>
            <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '8px' }}>{isQoe ? 'EBITDA Normalization' : 'SDE Analysis'}</div>
            <div className="sde-ebitda-adjustment-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '8px' }}>EBITDA, Trailing 12 Months</div>
                {[
                  ['Net Income', fmt(model.ttmNetIncomeAfterTax)],
                  ['Interest', fmt(model.ttmInterest)],
                  ['Taxes', fmt(model.ttmTaxesAnalysis)],
                  ['Depreciation', fmt(model.ttmDepreciationOnly)],
                  ['Amortization', fmt(model.ttmAmortizationOnly)],
                  ['EBITDA', fmt(model.ttmEbitdaAnalysis)],
                ].map(([label, value]) => (
                  <div key={String(label)} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: label === 'EBITDA' ? 700 : 400 }}>
                    <span>{label}</span>
                    <span style={{ fontWeight: label === 'EBITDA' ? 700 : 600 }}>{value}</span>
                  </div>
                ))}
              </div>

              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '8px' }}>1. Owner Compensation Adjustment</div>
                <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '8px' }}>Replace owner pay with market salary.</div>
                {model.ownerCompRows.map((row) => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: row.label === 'Adjustment' ? 700 : 400 }}>
                    <span>{row.label}</span>
                    <span>{fmt(row.value)}</span>
                  </div>
                ))}
              </div>

              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>2. Personal / Discretionary Expenses</div>
                {model.personalRows.map((row) => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0' }}>
                    <span>{row.label}</span>
                    <span>{fmt(row.value)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: 700 }}>
                  <span>Adjustment</span>
                  <span>{fmt(model.personalDiscretionaryAdj)}</span>
                </div>
              </div>

              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '8px' }}>QoE Adjustments</div>
                {[
                  ['1. Owner Compensation Adjustment', fmt(model.qoeOwnerSalaryAdjustment)],
                  ['2. Personal / Discretionary Expenses', fmt(model.qoePersonalAutoLease)],
                  ['3. Non-Recurring Expenses', fmt(model.qoeOneTimeExpenses)],
                  ['4. One-Time Revenue', fmt(model.qoeOneTimeRevenue)],
                  ['Total adjustments', fmt(model.qoeTotalAdjustments)],
                ].map(([label, value]) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: label === 'Total adjustments' ? 700 : 400 }}>
                    <span>{label}</span>
                    <span>{value}</span>
                  </div>
                ))}
                <div style={{ borderTop: '1px solid #e2e8f0', marginTop: '8px', paddingTop: '8px', display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#334155' }}>Quality of Earnings</span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#10b981' }}>{fmt(model.qualityOfEarnings)}</span>
                </div>
              </div>

              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>3. Non-Recurring Expenses</div>
                {model.nonRecurringRows.map((row) => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0' }}>
                    <span>{row.label}</span>
                    <span>{fmt(row.value)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: 700 }}>
                  <span>Adjustment</span>
                  <span>{fmt(model.nonRecurringExpenseAdj)}</span>
                </div>
              </div>

              <div className="sde-ebitda-adjustment-card" style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>4. One-Time Revenue</div>
                {model.oneTimeRevenueRows.map((row) => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0' }}>
                    <span>{row.label}</span>
                    <span>{fmt(row.value)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#475569', padding: '3px 0', fontWeight: 700 }}>
                  <span>Adjustment</span>
                  <span>{fmt(model.oneTimeRevenueAdj)}</span>
                </div>
              </div>
            </div>

            <div className="sde-ebitda-charts" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '12px' }}>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', background: '#f8fafc' }}>
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#334155', marginBottom: '10px' }}>EBITDA Margin and Total Revenue</div>
                <EbitdaMarginComboChart data={model.annualRevenueEbitdaData} currency={currency} locale={locale} />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', background: '#f8fafc' }}>
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#334155', marginBottom: '10px' }}>QoE Waterfall Bridge</div>
                <QoeWaterfallChart
                  ttmEbitdaAnalysis={model.ttmEbitdaAnalysis}
                  qoeOwnerSalaryAdjustment={model.qoeOwnerSalaryAdjustment}
                  qoePersonalAutoLease={model.qoePersonalAutoLease}
                  qoeOneTimeExpenses={model.qoeOneTimeExpenses}
                  qoeOneTimeRevenue={model.qoeOneTimeRevenue}
                  qualityOfEarnings={model.qualityOfEarnings}
                  currency={currency}
                  locale={locale}
                />
              </div>
            </div>
            {adjustmentSummary && (
              <div style={{ marginTop: '12px' }}>
                <QoeAdjustmentSummary buckets={adjustmentSummary} fmt={fmt} />
              </div>
            )}
            {qualityOfEarningsStatements && <div style={{ marginTop: '16px' }}>{qualityOfEarningsStatements}</div>}
          </div>
        )}

        {selections.sde_revenueQuality && (
          <div className={categoryClass('sde_revenueQuality')}>
            {categoryTitle('Revenue Quality')}
            <ExecutiveSummary>
              Revenue quality is assessed through cash conversion, collection trends, concentration proxy, and receivables growth. The latest DSO is {model.revenueQualityInsights.currentDso.toFixed(1)} days and the average 12-month revenue-to-cash gap is {model.revenueQualityInsights.avgGap12.toFixed(1)}%, highlighting principal reliability signals.
            </ExecutiveSummary>
            <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.6, marginBottom: '10px' }}>
              {isQoe ? 'Buyer-focused revenue reliability checks.' : 'Buyer-focused revenue reliability checks (same signals as SDE module).'}
            </p>
            {isQoe && companyId && <TaxReturnRevenueNote companyId={companyId} />}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '10px', marginBottom: '10px' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Top Revenue Bucket % (proxy)</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: '#1e293b' }}>
                  {model.revenueQualityInsights.topBucketSharePct !== null ? `${model.revenueQualityInsights.topBucketSharePct.toFixed(1)}%` : 'N/A'}
                </div>
                <RevenueQualityMetricDetail metric="topBucket" />
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Revenue-to-Cash Gap (avg 12M)</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: Math.abs(model.revenueQualityInsights.avgGap12) > 8 ? '#ef4444' : '#1e293b' }}>
                  {model.revenueQualityInsights.avgGap12 >= 0 ? '+' : ''}
                  {model.revenueQualityInsights.avgGap12.toFixed(1)}%
                </div>
                <RevenueQualityMetricDetail metric="cashGap" />
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>DSO Trend (12M)</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: model.revenueQualityInsights.dsoTrend12 > model.sdeSectorBenchmarks.dso.trendWarn ? '#ef4444' : '#1e293b' }}>
                  {model.revenueQualityInsights.dsoTrend12 >= 0 ? '+' : ''}
                  {model.revenueQualityInsights.dsoTrend12.toFixed(1)} days
                </div>
                <RevenueQualityMetricDetail metric="dsoTrend" />
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>AR vs Revenue Growth Spread</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: model.revenueQualityInsights.arRevenueSpread > model.sdeSectorBenchmarks.dso.spreadWarn ? '#ef4444' : '#1e293b' }}>
                  {model.revenueQualityInsights.arRevenueSpread >= 0 ? '+' : ''}
                  {model.revenueQualityInsights.arRevenueSpread.toFixed(1)} pts
                </div>
                <RevenueQualityMetricDetail metric="arSpread" />
              </div>
            </div>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Revenue Quality Flags</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
              {model.revenueQualityInsights.flags.map((flag) => (
                <div key={flag.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>{flag.title}</div>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>{flag.detail}</div>
                    <RevenueQualityFlagDetail flagId={flag.id} />
                  </div>
                  {flagBadge(flag.triggered, flag.severity)}
                </div>
              ))}
            </div>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Revenue Quality Graphs</div>
            <div style={{ display: 'grid', gap: '10px', marginBottom: '10px' }}>
              <div className="sde-revenue-quality-chart-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <LineChart
                    title="Revenue-to-Cash Gap (Last 12 Months)"
                    data={model.revenueQualityInsights.revenueToCashGapSeries}
                    color="#ef4444"
                    compact
                    formatter={(v) => `${v.toFixed(1)}%`}
                    showTrendLine
                  />
                </div>
                <div>
                  <LineChart
                    title="DSO Trend (Last 12 Months)"
                    data={model.revenueQualityInsights.dsoMiniSeries}
                    color="#0ea5e9"
                    compact
                    formatter={(v) => `${v.toFixed(1)} days`}
                    benchmarkValue={model.sdeSectorBenchmarks.benchmarkTargets.dso}
                    showTrendLine
                  />
                </div>
              </div>
              <div className="sde-revenue-quality-chart-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <LineChart
                    title="AR Growth vs Revenue Growth Spread"
                    data={model.revenueQualityInsights.arRevenueSpreadSeries.filter((row) => row.hasData)}
                    color="#f59e0b"
                    compact
                    formatter={(v) => `${v.toFixed(1)} pts`}
                    showTrendLine
                  />
                </div>
                <div>
                  <LineChart
                    title="Revenue Volatility (12M Coefficient of Variation)"
                    data={model.revenueQualityInsights.volatilitySeries.filter((row) => row.hasData)}
                    color="#8b5cf6"
                    compact
                    formatter={(v) => v.toFixed(2)}
                    benchmarkValue={model.sdeSectorBenchmarks.dso.volatilityWarn}
                    showTrendLine
                  />
                </div>
              </div>
            </div>
            <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                    <th style={{ textAlign: 'left', padding: '8px 10px', color: '#334155' }}>Metric</th>
                    <th style={{ textAlign: 'right', padding: '8px 10px', color: '#334155' }}>Company</th>
                    <th style={{ textAlign: 'right', padding: '8px 10px', color: '#334155' }}>Sector</th>
                    <th style={{ textAlign: 'right', padding: '8px 10px', color: '#334155' }}>Variance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '8px 10px', color: '#475569' }}>DSO (days)</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#1e293b' }}>{model.revenueQualityInsights.currentDso.toFixed(1)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', color: '#475569' }}>{model.sdeSectorBenchmarks.benchmarkTargets.dso.toFixed(1)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: (model.revenueQualityInsights.currentDso - model.sdeSectorBenchmarks.benchmarkTargets.dso) > 0 ? '#ef4444' : '#10b981' }}>
                      {(model.revenueQualityInsights.currentDso - model.sdeSectorBenchmarks.benchmarkTargets.dso) >= 0 ? '+' : ''}
                      {(model.revenueQualityInsights.currentDso - model.sdeSectorBenchmarks.benchmarkTargets.dso).toFixed(1)}
                    </td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '8px 10px', color: '#475569' }}>CCC (days)</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#1e293b' }}>{model.workingCapitalInsights.currentCcc.toFixed(1)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', color: '#475569' }}>{model.sdeSectorBenchmarks.benchmarkTargets.ccc.toFixed(1)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: (model.workingCapitalInsights.currentCcc - model.sdeSectorBenchmarks.benchmarkTargets.ccc) > 0 ? '#ef4444' : '#10b981' }}>
                      {(model.workingCapitalInsights.currentCcc - model.sdeSectorBenchmarks.benchmarkTargets.ccc) >= 0 ? '+' : ''}
                      {(model.workingCapitalInsights.currentCcc - model.sdeSectorBenchmarks.benchmarkTargets.ccc).toFixed(1)}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ padding: '8px 10px', color: '#475569' }}>Inventory days (DIO)</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#1e293b' }}>
                      {(model.workingCapitalSeries.length > 0 ? model.workingCapitalSeries[model.workingCapitalSeries.length - 1].dio : 0).toFixed(1)}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', color: '#475569' }}>{model.sdeSectorBenchmarks.benchmarkTargets.inventoryDays.toFixed(1)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#1e293b' }}>—</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {categoryFooters?.sde_revenueQuality}
          </div>
        )}

        {selections.sde_customerQuality && (
          <div className={categoryClass('sde_customerQuality')}>
            {categoryTitle('Customer Quality')}
            <ExecutiveSummary>
              {model.customerQualityInsights.hasData
                ? `Customer concentration is measured across ${model.customerQualityInsights.customerCount.toLocaleString()} customers, with the top customer representing ${model.customerQualityInsights.top1Pct.toFixed(1)}% of trailing-12-month revenue. Review the concentration flags and trend charts to identify customer-retention risk.`
                : 'Customer-level sales data is not available for this report. Load or generate customer sales records before using this section to assess concentration and retention risk.'}
            </ExecutiveSummary>
            {!model.customerQualityInsights.hasData && (
              <div style={{ border: '1px solid #fbbf24', borderRadius: '8px', padding: '10px', background: '#fffbeb', color: '#92400e', fontSize: '13px', lineHeight: 1.5, marginBottom: '10px' }}>
                Customer-level monthly sales records are not available for this report yet. Open the Customer Quality tab or generate/load customer sales data to populate this section.
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: '10px', marginBottom: '10px' }}>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#f8fafc' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Top 1 %</div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e293b' }}>{model.customerQualityInsights.hasData ? `${model.customerQualityInsights.top1Pct.toFixed(1)}%` : 'N/A'}</div>
                <CustomerQualityMetricDetail metric="top1" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#f8fafc' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Top 5 %</div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e293b' }}>{model.customerQualityInsights.hasData ? `${model.customerQualityInsights.top5Pct.toFixed(1)}%` : 'N/A'}</div>
                <CustomerQualityMetricDetail metric="top5" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#f8fafc' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>HHI</div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e293b' }}>{model.customerQualityInsights.hasData ? Math.round(model.customerQualityInsights.hhi).toLocaleString() : 'N/A'}</div>
                <CustomerQualityMetricDetail metric="hhi" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#f8fafc' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Customers</div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e293b' }}>{model.customerQualityInsights.hasData ? model.customerQualityInsights.customerCount.toLocaleString() : 'N/A'}</div>
                <CustomerQualityMetricDetail metric="customerCount" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', background: '#f8fafc' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>TTM Customer Revenue</div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e293b' }}>{model.customerQualityInsights.hasData ? fmt(model.customerQualityInsights.totalTtmRevenue) : 'N/A'}</div>
                <CustomerQualityMetricDetail metric="ttmRevenue" />
              </div>
            </div>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Customer Quality Flags</div>
            <div style={{ display: 'grid', gridTemplateColumns: model.customerQualityInsights.hasData ? '1fr 1fr' : '1fr', gap: '8px', alignItems: 'start', marginBottom: '10px' }}>
              <div style={{ display: 'grid', gap: '8px' }}>
                {model.customerQualityInsights.flags.map((flag) => (
                  <div key={flag.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', breakInside: 'avoid' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>{flag.title}</div>
                      <div style={{ fontSize: '12px', color: '#64748b' }}>{flag.detail}</div>
                      <CustomerQualityFlagDetail flagId={flag.id} />
                    </div>
                    {flagBadge(flag.triggered, flag.severity)}
                  </div>
                ))}
              </div>
              {model.customerQualityInsights.hasData && (
                <CustomerQualityBenchmarkComparison
                  insights={model.customerQualityInsights}
                  sectorLabel={model.sdeSectorBenchmarks.sectorLabel}
                  bench={model.sdeSectorBenchmarks.customerQuality}
                />
              )}
            </div>
            {model.customerQualityInsights.hasData && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <LineChart title="Top 1 Customer % (Last 36 Months)" data={model.customerQualityInsights.top1Series} color="#f59e0b" compact formatter={(v) => `${v.toFixed(1)}%`} />
                <LineChart title="Top 5 Customers % (Last 36 Months)" data={model.customerQualityInsights.top5Series} color="#ef4444" compact formatter={(v) => `${v.toFixed(1)}%`} />
                <LineChart title="Customer Concentration HHI (Last 36 Months)" data={model.customerQualityInsights.hhiSeries} color="#8b5cf6" compact formatter={(v) => Math.round(v).toLocaleString()} />
                <LineChart title="Customer Count (Last 36 Months)" data={model.customerQualityInsights.customerCountSeries} color="#0ea5e9" compact formatter={(v) => Math.round(v).toLocaleString()} />
              </div>
            )}
            {categoryFooters?.sde_customerQuality}
          </div>
        )}

        {selections.sde_cashFlowQuality && (
          <div className={categoryClass('sde_cashFlowQuality')}>
            {categoryTitle('Cash Flow Quality')}
            <ExecutiveSummary>{cashFlowSummary}</ExecutiveSummary>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: '10px', marginBottom: '10px' }}>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Cash conversion % (TTM)</div>
                <div style={{ fontSize: '18px', fontWeight: 700 }}>{model.cashFlowQualityInsights.cashConversionPct.toFixed(1)}%</div>
                <CashFlowQualityMetricDetail metric="cashConversion" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>FCF durability % of EBITDA</div>
                <div style={{ fontSize: '18px', fontWeight: 700 }}>{model.cashFlowQualityInsights.fcfDurabilityPct.toFixed(1)}%</div>
                <CashFlowQualityMetricDetail metric="fcfDurability" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Maintenance CapEx estimate</div>
                <div style={{ fontSize: '18px', fontWeight: 700 }}>{fmt(model.cashFlowQualityInsights.maintenanceCapexEstimate)}</div>
                <CashFlowQualityMetricDetail metric="maintenanceCapex" />
              </div>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>CapEx gap</div>
                <div style={{ fontSize: '18px', fontWeight: 700 }}>{fmt(model.cashFlowQualityInsights.capexGap)}</div>
                <CashFlowQualityMetricDetail metric="capexGap" />
              </div>
            </div>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Cash Flow Quality Flags</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
              {model.cashFlowQualityInsights.flags.map((flag) => (
                <div key={flag.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', breakInside: 'avoid' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>{flag.title}</div>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>{flag.detail}</div>
                    <CashFlowQualityFlagDetail flagId={flag.id} />
                  </div>
                  {flagBadge(flag.triggered, flag.severity)}
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <LineChart
                title="Cash Conversion % (Last 36 Months)"
                data={model.cashFlowQualitySeries.slice(-36).map((r) => ({ month: r.month, value: r.cashConversionPct }))}
                color="#0ea5e9"
                compact
                formatter={(v) => `${v.toFixed(1)}%`}
              />
              <LineChart
                title="Free Cash Flow (Last 36 Months)"
                data={model.cashFlowQualitySeries.slice(-36).map((r) => ({ month: r.month, value: r.freeCashFlow }))}
                color="#f59e0b"
                compact
                formatter={(v) => compact(v)}
              />
            </div>
            <div style={{ marginTop: '12px', overflowX: 'auto' }}>
              <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Cash Flow Metrics</div>
              <table style={{ width: '100%', minWidth: '900px', borderCollapse: 'collapse', fontSize: '11px' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ textAlign: 'left', padding: '7px 8px', color: '#475569', minWidth: '170px' }}>Metric</th>
                    {model.cashFlowMetricSeries.map((row) => (
                      <th key={row.month} style={{ textAlign: 'right', padding: '7px 8px', color: '#475569', minWidth: '70px' }}>{row.month}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    { label: 'Cash Flow Margin (%)', value: (row: typeof model.cashFlowMetricSeries[number]) => `${row.cashFlowMargin.toFixed(1)}%` },
                    { label: 'Days Cash on Hand', value: (row: typeof model.cashFlowMetricSeries[number]) => `${row.daysCashOnHand.toFixed(0)} days` },
                    { label: 'Cash Conversion Rate', value: (row: typeof model.cashFlowMetricSeries[number]) => row.cashConversionRate === null ? 'N/A' : `${row.cashConversionRate.toFixed(0)}%` },
                    { label: 'DIO (Days Inventory Outstanding)', value: (row: typeof model.cashFlowMetricSeries[number]) => row.dio === null ? 'N/A days' : `${row.dio.toFixed(0)} days` },
                    { label: 'DSO (Days Sales Outstanding)', value: (row: typeof model.cashFlowMetricSeries[number]) => row.dso === null ? 'N/A days' : `${row.dso.toFixed(0)} days` },
                    { label: 'DPO (Days Payables Outstanding)', value: (row: typeof model.cashFlowMetricSeries[number]) => row.dpo === null ? 'N/A days' : `${row.dpo.toFixed(0)} days` },
                    { label: 'Cash Conversion Cycle (CCC)', value: (row: typeof model.cashFlowMetricSeries[number]) => row.ccc === null ? 'N/A days' : `${row.ccc.toFixed(0)} days` },
                  ].map((metric) => (
                    <tr key={metric.label} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '6px 8px', color: '#475569', fontWeight: metric.label.includes('CCC') ? 700 : 400 }}>{metric.label}</td>
                      {model.cashFlowMetricSeries.map((row) => (
                        <td key={row.month} style={{ padding: '6px 8px', textAlign: 'right', color: '#1e293b' }}>{metric.value(row)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: '12px' }}>
              <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Cash Flow Insights</div>
              <div style={{ display: 'grid', gap: '8px' }}>
                {[
                  {
                    positive: model.cashFlowMetricInsights.totalOperatingCashFlow > 0,
                    positiveTitle: '✓ Positive Operating Cash Flow',
                    negativeTitle: '⚠️ Negative Operating Cash Flow',
                    positiveText: `The company generated ${compact(model.cashFlowMetricInsights.totalOperatingCashFlow)} in cash from operations over the last 12 months, indicating healthy operational performance.`,
                    negativeText: `The company consumed ${compact(Math.abs(model.cashFlowMetricInsights.totalOperatingCashFlow))} in cash from operations over the last 12 months, which may indicate operational challenges.`,
                  },
                  {
                    positive: model.cashFlowMetricInsights.totalFreeCashFlow > 0,
                    positiveTitle: '✓ Positive Free Cash Flow',
                    negativeTitle: '⚠️ Negative Free Cash Flow',
                    positiveText: `After capital expenditures, the company has ${compact(model.cashFlowMetricInsights.totalFreeCashFlow)} in free cash flow available for growth, debt reduction, or distributions.`,
                    negativeText: `Capital expenditures exceed operating cash flow by ${compact(Math.abs(model.cashFlowMetricInsights.totalFreeCashFlow))}, requiring external financing.`,
                  },
                  {
                    positive: model.cashFlowMetricInsights.averageCashFlowMargin > 15,
                    positiveTitle: '✓ Strong Cash Flow Margin',
                    negativeTitle: model.cashFlowMetricInsights.averageCashFlowMargin > 0 ? '⚠️ Moderate Cash Flow Margin' : '⚠️ Negative Cash Flow Margin',
                    positiveText: `At ${model.cashFlowMetricInsights.averageCashFlowMargin.toFixed(1)}%, the company is effectively converting revenue to operating cash flow, demonstrating strong operational efficiency.`,
                    negativeText: model.cashFlowMetricInsights.averageCashFlowMargin > 0
                      ? `The cash flow margin of ${model.cashFlowMetricInsights.averageCashFlowMargin.toFixed(1)}% suggests room for improvement in converting revenue to cash. Focus on working capital management and expense control.`
                      : 'The negative cash flow margin indicates the business is consuming cash faster than generating it from revenue. Immediate attention to cash management is required.',
                  },
                ].map((insight) => (
                  <div key={insight.positiveTitle} style={{ padding: '10px', borderRadius: '8px', background: insight.positive ? '#f0fdf4' : '#fef2f2', border: `1px solid ${insight.positive ? '#86efac' : '#fca5a5'}` }}>
                    <div style={{ fontSize: '13px', fontWeight: 700, color: insight.positive ? '#065f46' : '#991b1b', marginBottom: '2px' }}>{insight.positive ? insight.positiveTitle : insight.negativeTitle}</div>
                    <div style={{ fontSize: '12px', color: insight.positive ? '#047857' : '#dc2626' }}>{insight.positive ? insight.positiveText : insight.negativeText}</div>
                  </div>
                ))}
              </div>
            </div>
            {categoryFooters?.sde_cashFlowQuality}
          </div>
        )}

        {selections.sde_workingCapital && (() => {
          const wc = model.workingCapitalInsights;
          const latestWc = model.workingCapitalSeries[model.workingCapitalSeries.length - 1];
          const priorYearWc = model.workingCapitalSeries.length >= 13
            ? model.workingCapitalSeries[model.workingCapitalSeries.length - 13]
            : null;
          const latestBalance = model.workingCapitalBalanceSeries[model.workingCapitalBalanceSeries.length - 1];
          const currentRatio = latestBalance?.currentLiabilities
            ? latestBalance.currentAssets / latestBalance.currentLiabilities
            : null;
          const operatingWcChange = priorYearWc ? wc.currentWc - priorYearWc.operatingWc : null;
          const subheading = (text: string) => (
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>{text}</div>
          );
          const statCard = (label: string, value: string, color = '#1e293b') => (
            <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
              <div style={{ fontSize: '12px', color: '#64748b' }}>{label}</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color }}>{value}</div>
            </div>
          );
          return (
            <div className={categoryClass('sde_workingCapital')}>
              {categoryTitle('Working Capital')}
              <ExecutiveSummary>
                Current operating working capital is {fmt(wc.currentWc)}, comprising {fmt(latestWc?.ar || 0)} of accounts receivable, {fmt(latestWc?.inventory || 0)} of inventory, less {fmt(Math.abs(latestWc?.ap || 0))} of accounts payable and {fmt(Math.abs(latestWc?.accruedOpLiabilities || 0))} of other current liabilities. It averages {wc.avgWcIntensity12.toFixed(1)}% of revenue over the last 12 months{operatingWcChange !== null ? ` and is ${fmt(Math.abs(operatingWcChange))} ${operatingWcChange >= 0 ? 'higher' : 'lower'} than one year ago` : ''}. {latestBalance ? `Total current assets are ${fmt(latestBalance.currentAssets)} against ${fmt(latestBalance.currentLiabilities)} of current liabilities${currentRatio !== null ? `, a ${currentRatio.toFixed(2)}x current ratio` : ''}. ` : ''}The latest cash conversion cycle is {wc.currentCcc.toFixed(1)} days, made up of {latestWc?.dso.toFixed(1) || '0.0'} days sales outstanding, {latestWc?.dio.toFixed(1) || '0.0'} days inventory outstanding, and {latestWc?.dpo.toFixed(1) || '0.0'} days payables outstanding. This is {Math.abs(wc.cccTrend12).toFixed(1)} days {wc.cccTrend12 >= 0 ? 'slower' : 'faster'} than a year ago; the accompanying cash, balance-sheet, and inventory trends show whether that change is funded by liquidity, receivables, inventory, or supplier terms.
              </ExecutiveSummary>
              {subheading('Working Capital Position')}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0,1fr))', gap: '10px', marginBottom: '10px' }}>
                {statCard('Latest AR', fmt(latestWc?.ar || 0))}
                {statCard('Latest Inventory', fmt(latestWc?.inventory || 0))}
                {statCard('Latest AP', fmt(latestWc?.ap || 0))}
                {statCard('Latest Other Current Liabilities', fmt(Math.abs(latestWc?.accruedOpLiabilities || 0)))}
                {statCard('Current operating WC', fmt(wc.currentWc))}
              </div>
              {subheading('Cash Conversion')}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: '10px', marginBottom: '10px' }}>
                {statCard('Current CCC', `${wc.currentCcc.toFixed(1)} days`)}
                {statCard('Prior 12M CCC', `${wc.priorCcc.toFixed(1)} days`)}
                {statCard('CCC trend (12M)', `${wc.cccTrend12 >= 0 ? '+' : ''}${wc.cccTrend12.toFixed(1)} days`, wc.cccTrend12 > 0 ? '#ef4444' : '#1e293b')}
                {statCard('Avg WC intensity (12M)', `${wc.avgWcIntensity12.toFixed(1)}%`)}
              </div>
              <p style={{ fontSize: '12px', color: '#475569', lineHeight: 1.55, marginBottom: '10px' }}>{wc.cccInterpretation}</p>
              {subheading('Working Capital Flags')}
              <div style={{ display: 'grid', gap: '8px', marginBottom: '10px' }}>
                {wc.flags.map((flag) => (
                  <div key={flag.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px' }}>
                    <div>
                      <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>{flag.title}</div>
                      <div style={{ fontSize: '12px', color: '#64748b' }}>{flag.detail}</div>
                    </div>
                    {flagBadge(flag.triggered, flag.severity)}
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <LineChart
                  title="Operating Working Capital Trend (Last 24 Months)"
                  data={model.workingCapitalSeries.slice(-24).map((r) => ({ month: r.month, value: r.operatingWc }))}
                  color="#1d76c3"
                  compact
                  formatter={(v) => compact(v)}
                />
                <LineChart title="Cash Conversion Cycle Trend (Last 12 Months)" data={wc.cccMiniSeries} color="#0ea5e9" compact formatter={(v) => `${v.toFixed(1)} days`} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '10px' }}>
                <LineChart
                  title="Cash Trend (Last 36 Months)"
                  data={model.workingCapitalBalanceSeries.map((row) => ({ month: row.month, value: row.cash }))}
                  color="#10b981"
                  compact
                  formatter={fmt}
                />
                <LineChart
                  title="Current Assets vs Liabilities (Last 36 Months)"
                  data={model.workingCapitalBalanceSeries.map((row) => ({ month: row.month, value: row.currentAssets }))}
                  color="#2563eb"
                  compact
                  formatter={fmt}
                  goalLineData={model.workingCapitalBalanceSeries.map((row) => row.currentLiabilities)}
                  comparisonLabel="Liabilities"
                />
                <LineChart
                  title="Inventory Trend (Last 36 Months)"
                  data={model.workingCapitalBalanceSeries.map((row) => ({ month: row.month, value: row.inventory }))}
                  color="#f59e0b"
                  compact
                  formatter={fmt}
                />
              </div>
              {categoryFooters?.sde_workingCapital}
            </div>
          );
        })()}

        {selections.sde_balanceSheetQuality && (
          <ValuationBalanceSheetQualityPreview
            monthly={monthly}
            className={categoryClass('sde_balanceSheetQuality')}
            largeTitle={separateCategoryPages}
            executiveSummary={balanceSheetSummary(buildBalanceSheetQuality(monthly), fmt)}
          >
            {categoryFooters?.sde_balanceSheetQuality}
          </ValuationBalanceSheetQualityPreview>
        )}
      </div>
    </div>
  );
}
