import type { ReportFieldCatalogItem } from '@/lib/custom-reports/report-data-catalog';
import {
  COMPANY_BENCHMARK_METRICS,
  buildBenchmarkComparisons,
  loadIndustryTable,
  monthlyValuesByMonth,
  sizeBandForTotalAssets,
  trailingSummary,
  type CompanyBenchmarkMetric,
} from './company-benchmarks';

export const BENCHMARK_FIELD_PREFIX = 'bench_';
const INDUSTRY_SUFFIX = '_industry';

const GROUP_SUFFIX: Record<CompanyBenchmarkMetric['group'], string> = {
  INCOME: ' % of revenue',
  BALANCE: ' % of total assets',
  RATIO: '',
};

function suffix(metric: CompanyBenchmarkMetric): string {
  if (metric.group === 'RATIO' && metric.unit === 'PCT') return ' %';
  if (metric.unit === 'DAYS') return ' (days)';
  return GROUP_SUFFIX[metric.group];
}

export const companyBenchmarkField = (key: string) => `${BENCHMARK_FIELD_PREFIX}${key}`;
export const industryBenchmarkField = (key: string) => `${BENCHMARK_FIELD_PREFIX}${key}${INDUSTRY_SUFFIX}`;
export const isIndustryBenchmarkField = (field: string) => field.startsWith(BENCHMARK_FIELD_PREFIX) && field.endsWith(INDUSTRY_SUFFIX);

/** Company and industry columns for every benchmark metric. Percentages are fractions like the other percent fields. */
export const benchmarkReportFields: ReportFieldCatalogItem[] = COMPANY_BENCHMARK_METRICS.flatMap((metric) => {
  const format: ReportFieldCatalogItem['format'] = metric.unit === 'PCT' ? 'percent' : 'number';
  const label = `${metric.label}${suffix(metric)}`;
  return [
    { field: companyBenchmarkField(metric.key), label, source: 'derived', format },
    { field: industryBenchmarkField(metric.key), label: `Industry ${label.charAt(0).toLowerCase()}${label.slice(1)}`, source: 'derived', format },
  ];
});

export function isBenchmarkField(field: string): boolean {
  return field.startsWith(BENCHMARK_FIELD_PREFIX);
}

const toFieldValue = (value: number | null, unit: CompanyBenchmarkMetric['unit']) =>
  value === null ? null : unit === 'PCT' ? value / 100 : value;

/**
 * Benchmark field values for each requested month. `rows` must include the 11 months before the
 * first requested month so trailing-12-month flows are complete. The size band comes from the
 * latest month's total assets, like the Benchmarks page.
 */
export async function benchmarkValuesByMonth(
  industryCode: unknown,
  rows: Array<Record<string, unknown>>,
  months: string[],
): Promise<Map<string, Record<string, number | null>>> {
  const rowsByMonth = monthlyValuesByMonth(rows);
  const latest = Array.from(rowsByMonth.keys()).sort().pop();
  const sizeBand = sizeBandForTotalAssets(latest ? rowsByMonth.get(latest)?.totalAssets : null);
  const code = industryCode === null || industryCode === undefined ? null : String(industryCode);
  const table = await loadIndustryTable(code, sizeBand);
  const result = new Map<string, Record<string, number | null>>();
  months.forEach((month) => {
    const values: Record<string, number | null> = {};
    buildBenchmarkComparisons(table, trailingSummary(month, rowsByMonth)).forEach((comparison) => {
      values[companyBenchmarkField(comparison.key)] = toFieldValue(comparison.company, comparison.unit);
      values[industryBenchmarkField(comparison.key)] = toFieldValue(comparison.industry, comparison.unit);
    });
    result.set(month, values);
  });
  return result;
}
