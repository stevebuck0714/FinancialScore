'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import type { MonthlyDataRow } from '@/app/types';
import { buildBalanceSheetQuality } from '@/lib/sde/balance-sheet-quality';
import BalanceSheetScorecardTable from './BalanceSheetScorecardTable';

const LineChart = dynamic(() => import('@/app/components/charts/Charts').then((mod) => mod.LineChart), { ssr: false });

const sectionTitle = (title: string, large = false) => (
  <div
    data-word-heading="2"
    data-word-pt={large ? '18' : '14'}
    style={{ fontSize: large ? '20px' : '14px', fontWeight: 800, color: '#1e293b', margin: '16px 0 10px 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}
  >
    {title}
  </div>
);

type Props = {
  monthly: MonthlyDataRow[];
  className?: string;
  /** Shown under the section title */
  description?: string;
  /** Short decision-focused summary for the report printout. */
  executiveSummary?: string;
  /** Shown after the charts. */
  children?: ReactNode;
  /** Larger section title, for reports that give each quality category its own page. */
  largeTitle?: boolean;
};

export default function ValuationBalanceSheetQualityPreview({ monthly, className, description, executiveSummary, children, largeTitle = false }: Props) {
  const { checks } = buildBalanceSheetQuality(monthly);
  const [currentRatio, debtToEquity, equityRatio, integrityGap] = checks;

  const desc =
    description ??
    'Liquidity, leverage, equity cushion, and balance-sheet integrity at the latest month-end, with 36-month trends. Debt / Equity months with zero or negative equity are omitted from the chart.';

  return (
    <div className={className}>
      {sectionTitle('Balance Sheet Quality', largeTitle)}
      {executiveSummary && (
        <div className="sde-executive-summary">
          <div className="sde-executive-summary-title">Executive Summary</div>
          <p>{executiveSummary}</p>
        </div>
      )}
      <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.6, marginBottom: '10px' }}>{desc}</p>
      <BalanceSheetScorecardTable checks={checks} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <LineChart title="Current Ratio (Last 36 Months)" data={currentRatio.series} color={currentRatio.chartColor} compact formatter={currentRatio.formatter} />
        {debtToEquity.series.length > 0 ? (
          <LineChart title="Debt / Equity (Last 36 Months)" data={debtToEquity.series} color={debtToEquity.chartColor} compact formatter={debtToEquity.formatter} />
        ) : (
          <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px', fontSize: '12px', color: '#475569', lineHeight: 1.6 }}>
            <div style={{ fontWeight: 700, color: '#1e293b', marginBottom: '4px' }}>Debt / Equity (Last 36 Months)</div>
            Not charted: equity was zero or negative in every month of the period, so debt-to-equity is not meaningful. See Equity / Assets for the trend.
          </div>
        )}
        <LineChart title="Equity / Assets % (Last 36 Months)" data={equityRatio.series} color={equityRatio.chartColor} compact formatter={equityRatio.formatter} />
        <LineChart title="Balance-Sheet Integrity Gap (Last 36 Months)" data={integrityGap.series} color={integrityGap.chartColor} compact formatter={integrityGap.formatter} />
        <LineChart
          title="Cash Trend (Last 36 Months)"
          data={monthly.slice(-36).map((m) => ({ month: m.month, value: Number(m.cash) || 0 }))}
          color="#16a34a"
          compact
          formatter={(v) => `$${Math.round(v).toLocaleString()}`}
        />
        <LineChart
          title="Accounts Receivable Trend (Last 36 Months)"
          data={monthly.slice(-36).map((m) => ({ month: m.month, value: Number(m.ar) || 0 }))}
          color="#2563eb"
          compact
          formatter={(v) => `$${Math.round(v).toLocaleString()}`}
        />
      </div>
      {children}
    </div>
  );
}
