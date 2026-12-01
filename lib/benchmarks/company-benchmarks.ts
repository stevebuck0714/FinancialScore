import prisma from '@/lib/prisma';
import {
  ALL_ASSET_SIZES,
  BENCHMARK_GROUPS,
  BENCHMARK_METRICS,
  assetSizeBand,
  industryCodeCandidates,
  industryTableValue,
  type IndustryTable,
} from '@/lib/business-valuation/benchmarking';
import {
  INCOME_STATEMENT_FIELDS,
  summarizeFiscalPeriod,
  trailingTwelveMonthPeriod,
  type FiscalPeriodSummary,
  type MonthlyFinancialValues,
} from '@/lib/business-valuation/fiscal-years';

/** Used when the latest month has no total assets, matching the Benchmarks page. */
export const DEFAULT_SIZE_BAND = '1m-5m';

type BenchmarkGroup = (typeof BENCHMARK_GROUPS)[number]['key'];
export type BenchmarkUnit = 'PCT' | 'RATIO' | 'DAYS';

export type CompanyBenchmarkSummary = FiscalPeriodSummary & {
  extra: { benefits: number; marketing: number; netIncome: number };
};

export type CompanyBenchmarkMetric = {
  key: string;
  label: string;
  group: BenchmarkGroup;
  unit: BenchmarkUnit;
  /** Industry benchmark table line(s); several are summed. */
  tableMetrics: string[];
  higherIsBetter: boolean | null;
  compute: (summary: CompanyBenchmarkSummary) => number | null;
};

const ratio = (numerator: number, denominator: number) => (denominator > 0 ? numerator / denominator : null);
const pctOf = (numerator: number, denominator: number) => (denominator > 0 ? (numerator / denominator) * 100 : null);
const balance = (s: CompanyBenchmarkSummary, pick: (b: NonNullable<FiscalPeriodSummary['balanceSheet']>) => number | null) =>
  s.balanceSheet ? pick(s.balanceSheet) : null;

const EXTRA_METRICS: CompanyBenchmarkMetric[] = [
  { key: 'cogs', label: 'Cost of goods', group: 'INCOME', unit: 'PCT', tableMetrics: ['Cost of goods'], higherIsBetter: false, compute: (s) => pctOf(s.income.cogsTotal, s.income.revenue) },
  { key: 'benefits', label: 'Employee benefits', group: 'INCOME', unit: 'PCT', tableMetrics: ['Employee benefit programs'], higherIsBetter: null, compute: (s) => pctOf(s.extra.benefits, s.income.revenue) },
  { key: 'advertising', label: 'Advertising', group: 'INCOME', unit: 'PCT', tableMetrics: ['Advertising'], higherIsBetter: null, compute: (s) => pctOf(s.extra.marketing, s.income.revenue) },
  { key: 'netIncome', label: 'Net income', group: 'INCOME', unit: 'PCT', tableMetrics: ['Net Income'], higherIsBetter: true, compute: (s) => pctOf(s.extra.netIncome, s.income.revenue) },
  { key: 'otherCurrentAssets', label: 'Other current assets', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Other current assets'], higherIsBetter: null, compute: (s) => balance(s, (b) => pctOf(b.otherCA, b.totalAssets)) },
  { key: 'otherAssets', label: 'Other assets', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Other assets'], higherIsBetter: null, compute: (s) => balance(s, (b) => pctOf(b.otherAssets, b.totalAssets)) },
  { key: 'shortTermDebt', label: 'Short-term debt', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Mort, notes, and bonds under 1 yr'], higherIsBetter: false, compute: (s) => balance(s, (b) => pctOf(b.loc, b.totalAssets)) },
  { key: 'otherCurrentLiabilities', label: 'Other current liabilities', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Other current liabilities'], higherIsBetter: null, compute: (s) => balance(s, (b) => pctOf(b.otherCL, b.totalAssets)) },
  { key: 'longTermDebt', label: 'Long-term debt', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Mort, notes, bonds, 1 yr or more'], higherIsBetter: false, compute: (s) => balance(s, (b) => pctOf(b.ltd, b.totalAssets)) },
  { key: 'netWorth', label: 'Net worth', group: 'BALANCE', unit: 'PCT', tableMetrics: ['Net worth'], higherIsBetter: true, compute: (s) => balance(s, (b) => pctOf(b.totalEquity, b.totalAssets)) },
  { key: 'inventoryTurnover', label: 'Inventory turnover', group: 'RATIO', unit: 'RATIO', tableMetrics: ['Inventory Turnover'], higherIsBetter: true, compute: (s) => balance(s, (b) => ratio(s.income.cogsTotal, b.inventory)) },
  { key: 'receivablesTurnover', label: 'Sales to receivables', group: 'RATIO', unit: 'RATIO', tableMetrics: ['Sales/Receivables'], higherIsBetter: true, compute: (s) => balance(s, (b) => ratio(s.income.revenue, b.ar)) },
  { key: 'payablesTurnover', label: 'Payables turnover', group: 'RATIO', unit: 'RATIO', tableMetrics: ['Payables Turnover'], higherIsBetter: null, compute: (s) => balance(s, (b) => ratio(s.income.cogsTotal, b.ap)) },
  { key: 'salesToWorkingCapital', label: 'Sales to working capital', group: 'RATIO', unit: 'RATIO', tableMetrics: ['Sales/Working Capital'], higherIsBetter: null, compute: (s) => balance(s, (b) => ratio(s.income.revenue, b.tca - b.tcl)) },
  { key: 'fixedToNetWorth', label: 'Fixed assets to net worth', group: 'RATIO', unit: 'RATIO', tableMetrics: ['Fixed Assets/Net Worth'], higherIsBetter: false, compute: (s) => balance(s, (b) => ratio(b.fixedAssets, b.totalEquity)) },
  { key: 'returnOnAssets', label: 'Return on assets', group: 'RATIO', unit: 'PCT', tableMetrics: ['Return on Assets, %'], higherIsBetter: true, compute: (s) => balance(s, (b) => pctOf(s.extra.netIncome, b.totalAssets)) },
  { key: 'returnOnNetWorth', label: 'Return on net worth', group: 'RATIO', unit: 'PCT', tableMetrics: ['Return on Net Worth, %'], higherIsBetter: true, compute: (s) => balance(s, (b) => pctOf(s.extra.netIncome, b.totalEquity)) },
];

/** The Benchmarks page metrics plus the other table lines monthly financials can be compared to. */
export const COMPANY_BENCHMARK_METRICS: CompanyBenchmarkMetric[] = [...BENCHMARK_METRICS, ...EXTRA_METRICS];

export async function loadIndustryTable(code: string | null, sizeBand: string): Promise<IndustryTable> {
  for (const candidate of industryCodeCandidates(code)) {
    const rows = await prisma.industryBenchmark.findMany({
      where: { industryId: candidate, assetSizeCategory: { in: Array.from(new Set([sizeBand, ALL_ASSET_SIZES])) } },
      select: { industryName: true, metricName: true, assetSizeCategory: true, fiveYearValue: true },
    });
    if (rows.length > 0) {
      return {
        industryId: candidate,
        industryName: rows[0].industryName,
        sizeBand,
        rows: rows.map(({ metricName, assetSizeCategory, fiveYearValue }) => ({ metricName, assetSizeCategory, fiveYearValue })),
      };
    }
  }
  return null;
}

function monthKeyOf(value: unknown): string | null {
  const date = value instanceof Date ? value : new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toAmount(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

/** One row per month; when a month has several rows the first one wins, as in the financial reports. */
export function monthlyValuesByMonth(rows: Array<Record<string, unknown>>): Map<string, MonthlyFinancialValues> {
  const byMonth = new Map<string, MonthlyFinancialValues>();
  rows.forEach((row) => {
    const month = monthKeyOf(row.monthDate);
    if (!month || byMonth.has(month)) return;
    const values: Record<string, number> = {};
    Object.entries(row).forEach(([key, value]) => {
      if (key !== 'monthDate' && (typeof value === 'number' || (value !== null && typeof value === 'object' && 'toNumber' in (value as object)))) {
        values[key] = toAmount(value);
      }
    });
    byMonth.set(month, { ...values, month } as MonthlyFinancialValues);
  });
  return byMonth;
}

/**
 * Trailing-12-month flows with balances at `asOfMonth`. With fewer than 12 stored months the
 * flows are annualized so days and turnover ratios stay comparable to the annual table.
 */
export function trailingSummary(asOfMonth: string, rowsByMonth: Map<string, MonthlyFinancialValues>): CompanyBenchmarkSummary | null {
  if (!rowsByMonth.has(asOfMonth)) return null;
  const period = trailingTwelveMonthPeriod(asOfMonth, rowsByMonth.keys());
  const summary = summarizeFiscalPeriod(period, rowsByMonth);
  if (summary.monthCount === 0) return null;
  const rows = period.storedMonths.map((month) => rowsByMonth.get(month)!);
  const sum = (field: string) => rows.reduce((total, row) => total + toAmount(row[field]), 0);
  const income = summary.income;
  const extra = {
    benefits: sum('benefits'),
    marketing: sum('marketing'),
    netIncome: income.revenue - income.cogsTotal - income.expense + income.nonOperatingIncome - income.nonOperatingExpense,
  };
  const scale = summary.monthCount < 12 ? 12 / summary.monthCount : 1;
  if (scale === 1) return { ...summary, extra };
  const scaledIncome = { ...income };
  ([...INCOME_STATEMENT_FIELDS, 'grossProfit', 'operatingIncome', 'ebitda'] as const).forEach((field) => {
    scaledIncome[field] = income[field] * scale;
  });
  return {
    ...summary,
    income: scaledIncome,
    extra: { benefits: extra.benefits * scale, marketing: extra.marketing * scale, netIncome: extra.netIncome * scale },
  };
}

export function companyMetricValue(metric: CompanyBenchmarkMetric, summary: CompanyBenchmarkSummary | null): number | null {
  if (!summary) return null;
  const value = metric.compute(summary);
  return value !== null && Number.isFinite(value) ? value : null;
}

export function sizeBandForTotalAssets(totalAssets: unknown): string {
  const amount = Number(totalAssets);
  return Number.isFinite(amount) && amount > 0 ? assetSizeBand(amount) : DEFAULT_SIZE_BAND;
}

export type BenchmarkComparison = {
  key: string;
  label: string;
  group: BenchmarkGroup;
  unit: BenchmarkUnit;
  tableMetrics: string[];
  higherIsBetter: boolean | null;
  company: number | null;
  industry: number | null;
  industryUsedAllSizes: boolean;
  difference: number | null;
};

export type CompanyBenchmarkContext = {
  industryId: string;
  industryName: string;
  sizeBand: string;
  asOfMonth: string;
  trailingMonths: number;
  comparisons: BenchmarkComparison[];
  /** Every table line for the size band (falling back to all asset sizes), including lines with no company mapping. */
  industryLines: Array<{ metricName: string; value: number; usedAllSizes: boolean }>;
};

/** All table lines for the band, falling back per line to all asset sizes. */
export function industryLinesForBand(table: IndustryTable): CompanyBenchmarkContext['industryLines'] {
  if (!table) return [];
  const names = Array.from(new Set(table.rows.map((row) => row.metricName.replace(/\s+/g, ' ').trim())));
  return names
    .map((metricName) => {
      const resolved = industryTableValue(table, [metricName]);
      return resolved ? { metricName, value: resolved.value, usedAllSizes: resolved.usedAllSizes } : null;
    })
    .filter((line): line is NonNullable<typeof line> => line !== null)
    .sort((a, b) => a.metricName.localeCompare(b.metricName));
}

export function buildBenchmarkComparisons(table: IndustryTable, summary: CompanyBenchmarkSummary | null): BenchmarkComparison[] {
  return COMPANY_BENCHMARK_METRICS.map((metric) => {
    const company = companyMetricValue(metric, summary);
    const resolved = industryTableValue(table, metric.tableMetrics);
    const industry = resolved?.value ?? null;
    return {
      key: metric.key,
      label: metric.label,
      group: metric.group,
      unit: metric.unit,
      tableMetrics: metric.tableMetrics,
      higherIsBetter: metric.higherIsBetter,
      company,
      industry,
      industryUsedAllSizes: resolved?.usedAllSizes ?? false,
      difference: company !== null && industry !== null ? company - industry : null,
    };
  });
}

/**
 * Industry comparison for the company's latest month: the company's NAICS table in the size band
 * of its latest total assets. `rows` are monthly financial rows (any order).
 */
export async function loadCompanyBenchmarkContext(
  industryCode: unknown,
  rows: Array<Record<string, unknown>>,
): Promise<CompanyBenchmarkContext | null> {
  const rowsByMonth = monthlyValuesByMonth(rows);
  const asOfMonth = Array.from(rowsByMonth.keys()).sort().pop();
  if (!asOfMonth) return null;
  const sizeBand = sizeBandForTotalAssets(rowsByMonth.get(asOfMonth)?.totalAssets);
  const code = industryCode === null || industryCode === undefined ? null : String(industryCode);
  const table = await loadIndustryTable(code, sizeBand);
  if (!table) return null;
  const summary = trailingSummary(asOfMonth, rowsByMonth);
  return {
    industryId: table.industryId,
    industryName: table.industryName,
    sizeBand,
    asOfMonth,
    trailingMonths: summary?.monthCount ?? 0,
    comparisons: buildBenchmarkComparisons(table, summary),
    industryLines: industryLinesForBand(table),
  };
}
