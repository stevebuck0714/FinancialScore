import type { RatioTrendPoint } from './ratio-trend-data';

export type KpiRatioDefinition = {
  name: string;
  valueKey: keyof RatioTrendPoint & string;
  /** Industry benchmark `metricName`. */
  metricName: string;
  formatValue: (v: number) => string;
  formatBenchmark?: (v: number) => string;
  worseIf: 'lower' | 'higher';
  /** Company values are decimals (0.12) while the benchmark is a whole percent (12). */
  companyIsDecimalPercent?: boolean;
};

export type KpiRatioGroup = {
  title: string;
  last?: boolean;
  rows: KpiRatioDefinition[];
};

const formatOneDecimal = (v: number) => v.toFixed(1);
const formatZeroDecimal = (v: number) => v.toFixed(0);
const formatTwoDecimal = (v: number) => v.toFixed(2);
const formatPercentFromDecimal = (v: number) => `${(v * 100).toFixed(1)}%`;
const formatPercentFromWhole = (v: number) => `${v.toFixed(1)}%`;

export const KPI_RATIO_GROUPS: KpiRatioGroup[] = [
  {
    title: 'Liquidity Ratios',
    rows: [
      { name: 'Current Ratio', valueKey: 'currentRatio', metricName: 'Current Ratio', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Quick Ratio', valueKey: 'quickRatio', metricName: 'Quick Ratio', formatValue: formatOneDecimal, worseIf: 'lower' },
    ],
  },
  {
    title: 'Activity Ratios',
    rows: [
      { name: 'Inventory Turnover', valueKey: 'invTurnover', metricName: 'Inventory Turnover', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Receivables Turnover', valueKey: 'arTurnover', metricName: 'Receivables Turnover', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Payables Turnover', valueKey: 'apTurnover', metricName: 'Payables Turnover', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Days Inventory', valueKey: 'daysInv', metricName: 'Days Inventory', formatValue: formatZeroDecimal, worseIf: 'higher' },
      { name: 'Days Receivables', valueKey: 'daysAR', metricName: 'Days Receivables', formatValue: formatZeroDecimal, worseIf: 'higher' },
      { name: 'Days Payables', valueKey: 'daysAP', metricName: 'Days Payables', formatValue: formatZeroDecimal, worseIf: 'higher' },
      { name: 'Sales/Working Capital', valueKey: 'salesWC', metricName: 'Sales/Working Capital', formatValue: formatOneDecimal, worseIf: 'lower' },
    ],
  },
  {
    title: 'Coverage Ratios',
    rows: [
      { name: 'Interest Coverage', valueKey: 'interestCov', metricName: 'Interest Coverage', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Debt Service Coverage', valueKey: 'debtSvcCov', metricName: 'Debt Service Coverage', formatValue: formatOneDecimal, worseIf: 'lower' },
      { name: 'Cash Flow to Debt', valueKey: 'cfToDebt', metricName: 'Cash Flow to Debt', formatValue: formatTwoDecimal, worseIf: 'lower' },
    ],
  },
  {
    title: 'Leverage Ratios',
    rows: [
      { name: 'Debt/Net Worth', valueKey: 'debtToNW', metricName: 'Debt/Net Worth', formatValue: formatOneDecimal, worseIf: 'higher' },
      { name: 'Fixed Assets/Net Worth', valueKey: 'fixedToNW', metricName: 'Fixed Assets/Net Worth', formatValue: formatOneDecimal, worseIf: 'higher' },
      { name: 'Leverage Ratio', valueKey: 'leverage', metricName: 'Leverage Ratio', formatValue: formatOneDecimal, worseIf: 'higher' },
    ],
  },
  {
    title: 'Operating Ratios',
    last: true,
    rows: [
      { name: 'Total Asset Turnover', valueKey: 'totalAssetTO', metricName: 'Total Asset Turnover', formatValue: formatTwoDecimal, worseIf: 'lower' },
      { name: 'ROE', valueKey: 'roe', metricName: 'ROE', formatValue: formatPercentFromDecimal, formatBenchmark: formatPercentFromWhole, worseIf: 'lower', companyIsDecimalPercent: true },
      { name: 'ROA', valueKey: 'roa', metricName: 'ROA', formatValue: formatPercentFromDecimal, formatBenchmark: formatPercentFromWhole, worseIf: 'lower', companyIsDecimalPercent: true },
      { name: 'EBITDA Margin', valueKey: 'ebitdaMargin', metricName: 'EBITDA/Revenue', formatValue: formatPercentFromDecimal, formatBenchmark: formatPercentFromWhole, worseIf: 'lower', companyIsDecimalPercent: true },
      { name: 'EBIT Margin', valueKey: 'ebitMargin', metricName: 'EBIT/Revenue', formatValue: formatPercentFromDecimal, formatBenchmark: formatPercentFromWhole, worseIf: 'lower', companyIsDecimalPercent: true },
    ],
  },
];

/**
 * `tolerance` is the fraction of the benchmark a value may miss by before it
 * counts as worse (0.2 = more than 20% worse; 0 = any amount worse).
 */
export function isWorseThanBenchmark(
  companyValue: unknown,
  benchmarkValue: unknown,
  worseIf: 'lower' | 'higher',
  companyIsDecimalPercent = false,
  tolerance = 0.2
): boolean {
  const company = Number(companyValue);
  const benchmark = Number(benchmarkValue);
  if (companyValue == null || !Number.isFinite(company) || !Number.isFinite(benchmark) || benchmark === 0) return false;
  const companyComparable = companyIsDecimalPercent ? company * 100 : company;
  const ratioToBenchmark = companyComparable / benchmark;
  if (worseIf === 'lower') return ratioToBenchmark < 1 - tolerance;
  return ratioToBenchmark > 1 + tolerance;
}
