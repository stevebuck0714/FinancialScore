import type { MonthlyDataRow } from '@/app/types';

export type BalanceSheetStatus = 'healthy' | 'moderate_risk' | 'high_risk';

export type BalanceSheetCheck = {
  id: 'current-ratio' | 'debt-to-equity' | 'equity-ratio' | 'integrity-gap';
  label: string;
  shortLabel: string;
  description: string;
  currentText: string;
  targetText: string;
  status: BalanceSheetStatus;
  scorePenalty: number;
  benchmarkValue: number;
  chartColor: string;
  series: Array<{ month: string; value: number }>;
  formatter: (v: number) => string;
};

const num = (value: unknown) => Number(value) || 0;

export function equityOf(m: Partial<MonthlyDataRow> | Record<string, unknown>): number {
  const row = m as Record<string, unknown>;
  const fromDetail =
    num(row.ownersCapital) +
    num(row.ownersDraw) +
    num(row.commonStock) +
    num(row.preferredStock) +
    num(row.retainedEarnings) +
    num(row.additionalPaidInCapital) +
    num(row.treasuryStock);
  return num(row.totalEquity) || fromDetail;
}

function positionOf(m: Partial<MonthlyDataRow> | Record<string, unknown>) {
  const row = m as Record<string, unknown>;
  return {
    month: String(row.month ?? ''),
    cash: num(row.cash),
    ar: num(row.ar),
    currentAssets: num(row.tca) || num(row.currentAssets),
    currentLiabilities: num(row.tcl) || num(row.currentLiabilities),
    totalAssets: num(row.totalAssets),
    totalLiabilities: num(row.totalLiab),
    totalEquity: equityOf(m),
  };
}

export const statusLabel = (status: BalanceSheetStatus) =>
  status === 'high_risk' ? 'High risk' : status === 'moderate_risk' ? 'Moderate risk' : 'Healthy';

export const statusColor = (status: BalanceSheetStatus) =>
  status === 'high_risk' ? '#dc2626' : status === 'moderate_risk' ? '#d97706' : '#059669';

/** Debt/equity is not meaningful when equity is zero or negative, so those months return null. */
const debtToEquityOf = (liabilities: number, equity: number) => (equity > 0 ? liabilities / equity : null);

export function buildBalanceSheetQuality(monthly: Array<Partial<MonthlyDataRow> | Record<string, unknown>>) {
  const recent = monthly.slice(-36).map(positionOf);
  const latest = positionOf(monthly[monthly.length - 1] || {});

  const currentRatio = latest.currentLiabilities > 0 ? latest.currentAssets / latest.currentLiabilities : 0;
  const debtToEquity = debtToEquityOf(latest.totalLiabilities, latest.totalEquity);
  const equityRatio = latest.totalAssets > 0 ? latest.totalEquity / latest.totalAssets : 0;
  const integrityGap =
    latest.totalAssets > 0 ? Math.abs(latest.totalAssets - (latest.totalLiabilities + latest.totalEquity)) / latest.totalAssets : 0;

  const ratio = (v: number) => `${v.toFixed(2)}x`;
  const pct1 = (v: number) => `${v.toFixed(1)}%`;
  const pct2 = (v: number) => `${v.toFixed(2)}%`;

  const checks: BalanceSheetCheck[] = [
    {
      id: 'current-ratio',
      label: 'Liquidity coverage (Current Ratio)',
      shortLabel: 'liquidity',
      description: 'Current assets divided by current liabilities. Measures near-term ability to cover obligations; higher is stronger.',
      currentText: ratio(currentRatio),
      targetText: '>= 1.20x',
      status: currentRatio >= 1.2 ? 'healthy' : currentRatio >= 1.0 ? 'moderate_risk' : 'high_risk',
      scorePenalty: currentRatio >= 1.2 ? 0 : currentRatio >= 1.0 ? 8 : 18,
      benchmarkValue: 1.2,
      chartColor: '#0ea5e9',
      series: recent.map((r) => ({ month: r.month, value: r.currentLiabilities > 0 ? r.currentAssets / r.currentLiabilities : 0 })),
      formatter: ratio,
    },
    {
      id: 'debt-to-equity',
      label: 'Leverage control (Debt / Equity)',
      shortLabel: 'leverage',
      description:
        'Total liabilities divided by total equity. Lower is better because high debt reduces debt capacity; not meaningful when equity is zero or negative.',
      currentText: debtToEquity === null ? (latest.totalEquity < 0 ? 'N/M (negative equity)' : 'N/M (no equity)') : ratio(debtToEquity),
      targetText: '<= 2.00x',
      status: debtToEquity === null ? 'high_risk' : debtToEquity <= 2.0 ? 'healthy' : debtToEquity <= 3.0 ? 'moderate_risk' : 'high_risk',
      scorePenalty: debtToEquity === null ? 20 : debtToEquity <= 2.0 ? 0 : debtToEquity <= 3.0 ? 10 : 20,
      benchmarkValue: 2.0,
      chartColor: '#ef4444',
      series: recent.flatMap((r) => {
        const value = debtToEquityOf(r.totalLiabilities, r.totalEquity);
        return value === null ? [] : [{ month: r.month, value }];
      }),
      formatter: ratio,
    },
    {
      id: 'equity-ratio',
      label: 'Equity cushion (Equity / Assets)',
      shortLabel: 'equity cushion',
      description: 'Total equity divided by total assets. Shows how much of the asset base is funded by owners rather than creditors.',
      currentText: pct1(equityRatio * 100),
      targetText: '>= 25.0%',
      status: equityRatio >= 0.25 ? 'healthy' : equityRatio >= 0.15 ? 'moderate_risk' : 'high_risk',
      scorePenalty: equityRatio >= 0.25 ? 0 : equityRatio >= 0.15 ? 10 : 20,
      benchmarkValue: 25,
      chartColor: '#22c55e',
      series: recent.map((r) => ({ month: r.month, value: r.totalAssets !== 0 ? (r.totalEquity / r.totalAssets) * 100 : 0 })),
      formatter: pct1,
    },
    {
      id: 'integrity-gap',
      label: 'Balance-sheet integrity check',
      shortLabel: 'balance-sheet integrity',
      description: 'Difference between total assets and liabilities plus equity, as a percentage of assets. A gap near zero means the balance sheet ties out.',
      currentText: `${pct2(integrityGap * 100)} gap`,
      targetText: '<= 1.00%',
      status: integrityGap <= 0.01 ? 'healthy' : integrityGap <= 0.03 ? 'moderate_risk' : 'high_risk',
      scorePenalty: integrityGap <= 0.01 ? 0 : integrityGap <= 0.03 ? 8 : 16,
      benchmarkValue: 1,
      chartColor: '#f59e0b',
      series: recent.map((r) =>
        ({ month: r.month, value: r.totalAssets > 0 ? (Math.abs(r.totalAssets - (r.totalLiabilities + r.totalEquity)) / r.totalAssets) * 100 : 0 }),
      ),
      formatter: pct2,
    },
  ];

  return { latest, currentRatio, debtToEquity, equityRatio, integrityGap, checks };
}

/** Client-facing summary for the printed Balance Sheet Quality section. */
export function balanceSheetSummary(bs: ReturnType<typeof buildBalanceSheetQuality>, fmt: (v: number) => string): string {
  const { latest, currentRatio, debtToEquity, integrityGap, checks } = bs;
  const parts: string[] = [];
  if (latest.currentLiabilities > 0) {
    parts.push(
      `Current assets of ${fmt(latest.currentAssets)} against current liabilities of ${fmt(latest.currentLiabilities)} give a ${currentRatio.toFixed(2)}x current ratio, ${
        currentRatio >= 1.2 ? 'meeting' : 'below'
      } the 1.20x target.`,
    );
  }
  if (latest.totalEquity < 0) {
    parts.push(
      `Total liabilities of ${fmt(latest.totalLiabilities)} exceed total assets of ${fmt(latest.totalAssets)}, leaving negative equity of ${fmt(
        latest.totalEquity,
      )}, so debt-to-equity is not meaningful.`,
    );
  } else {
    parts.push(
      `Total assets of ${fmt(latest.totalAssets)} are funded by ${fmt(latest.totalLiabilities)} of liabilities and ${fmt(latest.totalEquity)} of equity${
        debtToEquity !== null ? `, a ${debtToEquity.toFixed(2)}x debt-to-equity ratio` : ''
      }.`,
    );
  }
  parts.push(`Cash on hand is ${fmt(latest.cash)} and accounts receivable is ${fmt(latest.ar)}.`);
  parts.push(
    integrityGap <= 0.01
      ? 'Total assets equal liabilities plus equity, so the balance sheet ties out.'
      : `Total assets differ from liabilities plus equity by ${(integrityGap * 100).toFixed(2)}% of assets, which should be reconciled.`,
  );
  const failing = checks.filter((c) => c.status !== 'healthy');
  if (failing.length > 0) {
    const names = failing.map((c) => c.shortLabel);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const count = ['One', 'Two', 'Three', 'Four'][failing.length - 1];
    parts.push(`${count} of the four scorecard checks ${failing.length === 1 ? 'is' : 'are'} below target: ${list}.`);
  } else {
    parts.push('All scorecard checks are within target.');
  }
  return parts.join(' ');
}
