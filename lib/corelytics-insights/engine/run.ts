import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { hashCacheParts, readDerivedApiCache, writeDerivedApiCache } from '@/lib/derived-api-cache';
import { formatEstDate } from '@/lib/time/eastern';
import { benchmarkValuesByMonth, isBenchmarkField } from '@/lib/benchmarks/insights-fields';
import { loadCompanyBenchmarkContext } from '@/lib/benchmarks/company-benchmarks';
import { loadPrimaryVendorByItem } from '@/lib/operations/vendor-monthly-forecast-db';
import { shiftMonth } from '@/lib/business-valuation/fiscal-years';
import {
  buildDatasetDimensionChartPreview,
  buildDatasetTablePreview,
  buildValues,
  loadMonthlyFinancialContextRows,
} from '@/lib/custom-reports/legacy-preview';
import {
  getCatalogField,
  INCOME_STATEMENT_BENCHMARK_DATASET_ID,
  VENDOR_DUTIES_TARIFFS_DATASET_ID,
  type CatalogDataset,
  type CatalogField,
} from '../catalog';
import type { AggregateSpec, DetailSpec, VisualizationSpec } from '../spec/schema';
import { validateSpec } from '../spec/validate';
import { estTodayAnchor, resolveFixedWindow, resolveRelativeWindow, toYmd, type DateWindow } from './dates';
import { loadFreshness } from './freshness';
import { specToLegacyConfig, usesLegacyBambooHr, usesLegacyProductDimension } from './legacy-bridge';
import {
  PERIOD_KEY,
  compileAggregateQuery,
  compileDetailQuery,
  frequencyProbeQuery,
  maxDateQuery,
  type CompileContext,
} from './sql';
import type { EngineColumn, EngineResult, EngineValue } from './types';

export const CACHE_NAMESPACE = 'corelytics-insights';
// Increment when engine semantics change, so prior result shapes cannot be reused.
const CACHE_SCHEMA_VERSION = '3';
const CACHE_TTL_SECONDS = 6 * 60 * 60;
const STATEMENT_TIMEOUT_MS = 10_000;

export class SpecValidationError extends Error {
  constructor(public readonly errors: string[]) {
    super(`Invalid visualization spec: ${errors.join('; ')}`);
  }
}

async function runQuery(sql: Prisma.Sql): Promise<Array<Record<string, unknown>>> {
  const [, rows] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`),
    prisma.$queryRaw<Array<Record<string, unknown>>>(sql),
  ]);
  return rows;
}

function isNumericField(field: CatalogField): boolean {
  return field.type === 'number' || field.type === 'currency' || field.type === 'percent';
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toCellValue(field: CatalogField, value: unknown): EngineValue {
  if (isNumericField(field)) return toNumberOrNull(value);
  if (field.type === 'date') return toIsoOrNull(value);
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function requireField(dataset: CatalogDataset, key: string): CatalogField {
  const field = getCatalogField(dataset, key);
  if (!field) throw new SpecValidationError([`Unknown field "${key}" in ${dataset.id}`]);
  return field;
}

export function buildColumns(spec: VisualizationSpec, dataset: CatalogDataset): EngineColumn[] {
  if (spec.mode === 'detail') {
    return spec.columns.map((key) => {
      const field = requireField(dataset, key);
      return { key, label: field.label, role: 'column', type: field.type, format: field.format };
    });
  }
  const columns: EngineColumn[] = [];
  if (spec.timeGrain || dataset.kind === 'financial') {
    columns.push({ key: PERIOD_KEY, label: 'Period', role: 'period', type: 'date' });
  }
  spec.dimensions.forEach((key) => {
    const field = requireField(dataset, key);
    columns.push({ key, label: field.label, role: 'dimension', type: field.type });
  });
  spec.measures.forEach((measure) => {
    const field = requireField(dataset, measure.field);
    columns.push({
      key: measure.field,
      label: measure.label || field.label,
      role: 'measure',
      type: field.type,
      format: measure.format || field.format,
    });
  });
  return columns;
}

async function resolveFrequency(dataset: CatalogDataset, companyId: string, spec: VisualizationSpec): Promise<string | null> {
  if (!dataset.frequencyField) return null;
  if (spec.snapshotFrequency) return spec.snapshotFrequency;
  const probe = frequencyProbeQuery(dataset, companyId);
  if (!probe) return null;
  const rows = await runQuery(probe);
  return rows[0]?.frequency ? String(rows[0].frequency) : null;
}

async function resolveTableWindow(
  dataset: CatalogDataset,
  spec: VisualizationSpec,
  companyId: string,
  frequency: string | null
): Promise<{ window: DateWindow | null; field: CatalogField | null }> {
  const range = spec.dateRange;
  if (!range) return { window: null, field: null };
  const field = requireField(dataset, range.field || dataset.dateField || '');
  if (range.type === 'fixed') return { window: resolveFixedWindow(range.start, range.end), field };
  if (range.anchor === 'today') {
    return { window: resolveRelativeWindow(range.amount, range.unit, estTodayAnchor()), field };
  }
  const rows = await runQuery(maxDateQuery(dataset, field, companyId, frequency));
  const maxDate = toIsoOrNull(rows[0]?.maxDate);
  const anchor = maxDate ? new Date(maxDate) : new Date();
  return { window: resolveRelativeWindow(range.amount, range.unit, anchor), field };
}

function resolvedRange(window: DateWindow | null) {
  return window ? { start: toYmd(window.start), end: toYmd(window.end) } : null;
}

async function runTableSpec(spec: VisualizationSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const frequency = await resolveFrequency(dataset, companyId, spec);
  const { window, field } = await resolveTableWindow(dataset, spec, companyId, frequency);
  const context: CompileContext = { companyId, window, windowField: field, frequency };
  const sql = spec.mode === 'aggregate'
    ? compileAggregateQuery(spec, dataset, context)
    : compileDetailQuery(spec, dataset, context);
  const rawRows = await runQuery(sql);
  const columns = buildColumns(spec, dataset);
  const rows = rawRows.map((raw) => {
    const row: Record<string, EngineValue> = {};
    columns.forEach((column) => {
      if (column.role === 'period') {
        row[column.key] = toIsoOrNull(raw[column.key]);
      } else if (column.role === 'dimension') {
        row[column.key] = raw[column.key] === null || raw[column.key] === undefined ? null : String(raw[column.key]);
      } else {
        row[column.key] = toCellValue(requireField(dataset, column.key), raw[column.key]);
      }
    });
    return row;
  });
  return {
    columns,
    rows,
    meta: {
      datasetId: dataset.id,
      mode: spec.mode,
      resolvedDateRange: resolvedRange(window),
      snapshotFrequency: frequency,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: [],
    },
  };
}

async function runLegacyProductSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const payload: any = await buildDatasetDimensionChartPreview(specToLegacyConfig(spec, dataset, companyId));
  const dimensionKey = spec.dimensions[0];
  const measureKey = spec.measures[0].field;
  const rows = (Array.isArray(payload?.tableRows) ? payload.tableRows : []).map((row: any) => ({
    [dimensionKey]: row?.name === undefined || row?.name === null ? null : String(row.name),
    [measureKey]: toNumberOrNull(row?.values?.[measureKey]),
  }));
  return {
    columns: buildColumns(spec, dataset),
    rows,
    meta: {
      datasetId: dataset.id,
      mode: 'aggregate',
      resolvedDateRange: null,
      snapshotFrequency: spec.snapshotFrequency || null,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: [],
      legacySource: { tableName: payload?.dataset?.tableName, source: payload?.dataset?.source },
    },
  };
}

async function runLegacyBambooHrSpec(spec: DetailSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const payload: any = await buildDatasetTablePreview(specToLegacyConfig(spec, dataset, companyId));
  const columns = buildColumns(spec, dataset);
  const rows = (Array.isArray(payload?.tableRows) ? payload.tableRows : []).map((tableRow: any) => {
    const row: Record<string, EngineValue> = {};
    columns.forEach((column) => {
      const field = requireField(dataset, column.key);
      const value = isNumericField(field) ? tableRow?.values?.[column.key] : tableRow?.[column.key];
      row[column.key] = toCellValue(field, value);
    });
    return row;
  });
  return {
    columns,
    rows,
    meta: {
      datasetId: dataset.id,
      mode: 'detail',
      resolvedDateRange: null,
      snapshotFrequency: null,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: [],
    },
  };
}

function utcMonthKey(value: Date): string {
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Loads the 11 months before the first month too, so each month's trailing-12-month values are complete. */
async function loadBenchmarkValues(companyId: string, monthKeys: string[]) {
  if (monthKeys.length === 0) return new Map<string, Record<string, number | null>>();
  const sorted = monthKeys.slice().sort();
  const [lastYear, lastMonth] = sorted[sorted.length - 1].split('-').map(Number);
  const [company, sourceRows] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { industrySector: true } }),
    loadMonthlyFinancialContextRows(companyId, {
      startDate: `${shiftMonth(sorted[0], -11)}-01`,
      endDate: toYmd(new Date(Date.UTC(lastYear, lastMonth, 0))) || undefined,
    }),
  ]);
  return benchmarkValuesByMonth(company?.industrySector ?? null, sourceRows, monthKeys);
}

async function runFinancialSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const range = spec.dateRange;
  let loaderRange: { startDate?: string; endDate?: string } | undefined;
  let latestDataRange: { amount: number; unit: 'day' | 'week' | 'month' | 'quarter' | 'year' } | null = null;
  if (range?.type === 'fixed') {
    loaderRange = { startDate: range.start, endDate: range.end };
  } else if (range?.type === 'relative' && range.anchor === 'today') {
    const window = resolveRelativeWindow(range.amount, range.unit, estTodayAnchor());
    loaderRange = { startDate: toYmd(window.start) || undefined, endDate: toYmd(window.end) || undefined };
  } else if (range?.type === 'relative') {
    const today = estTodayAnchor();
    loaderRange = {
      startDate: `${today.getUTCFullYear() - 10}-01-01`,
      endDate: toYmd(today) || undefined,
    };
    latestDataRange = { amount: range.amount, unit: range.unit };
  }

  const sourceRows: any[] = await loadMonthlyFinancialContextRows(companyId, loaderRange);
  const byMonth = new Map<string, { monthDate: Date; values: Record<string, number> }>();
  sourceRows
    .slice()
    .reverse()
    .forEach((row) => {
      byMonth.set(utcMonthKey(row.monthDate), { monthDate: row.monthDate, values: buildValues(row) as Record<string, number> });
    });
  let months = Array.from(byMonth.values()).sort((a, b) => a.monthDate.toISOString().localeCompare(b.monthDate.toISOString()));

  let window: DateWindow | null = loaderRange ? resolveFixedWindow(loaderRange.startDate, loaderRange.endDate) : null;
  if (latestDataRange && months.length > 0) {
    const anchor = months[months.length - 1].monthDate;
    const relative = resolveRelativeWindow(latestDataRange.amount, latestDataRange.unit, anchor);
    months = months.filter((month) => month.monthDate >= relative.start && month.monthDate <= relative.end);
    window = relative;
  }

  const benchmarks = spec.measures.some((measure) => isBenchmarkField(measure.field))
    ? await loadBenchmarkValues(companyId, months.map((month) => utcMonthKey(month.monthDate)))
    : null;

  const rows = months.map((month) => {
    const row: Record<string, EngineValue> = { [PERIOD_KEY]: month.monthDate.toISOString() };
    const monthBenchmarks = benchmarks?.get(utcMonthKey(month.monthDate));
    spec.measures.forEach((measure) => {
      row[measure.field] = isBenchmarkField(measure.field)
        ? monthBenchmarks?.[measure.field] ?? null
        : toNumberOrNull(month.values[measure.field]);
    });
    return row;
  });
  return {
    columns: buildColumns(spec, dataset),
    rows,
    meta: {
      datasetId: dataset.id,
      mode: 'aggregate',
      resolvedDateRange: resolvedRange(window),
      snapshotFrequency: null,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: [],
    },
  };
}

function assessment(company: number | null, industry: number | null, higherIsBetter: boolean | null): string {
  if (company === null || industry === null) return 'No industry comparison available';
  if (higherIsBetter === null) return 'Review in context';
  const difference = company - industry;
  if (Math.abs(difference) < 0.01) return 'In line with industry';
  const favorable = higherIsBetter ? difference > 0 : difference < 0;
  return favorable ? 'Favorable to industry' : 'Unfavorable to industry';
}

/** One readable row per income-statement metric, rather than an unreadable 14-series chart. */
async function runIncomeStatementBenchmarkSpec(dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const [company, sourceRows] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { industrySector: true } }),
    loadMonthlyFinancialContextRows(companyId),
  ]);
  const context = await loadCompanyBenchmarkContext(company?.industrySector ?? null, sourceRows);
  const comparisons = (context?.comparisons || []).filter((comparison) => comparison.group === 'INCOME');
  const rows = comparisons.map((comparison) => ({
    line: comparison.label,
    company: comparison.company === null ? null : comparison.company / 100,
    industry: comparison.industry === null ? null : comparison.industry / 100,
    difference: comparison.difference === null ? null : comparison.difference / 100,
    assessment: assessment(comparison.company, comparison.industry, comparison.higherIsBetter),
  }));
  return {
    columns: [
      { key: 'line', label: 'Income statement line', role: 'dimension', type: 'text' },
      { key: 'company', label: 'Company % of revenue', role: 'measure', type: 'percent', format: 'percent' },
      { key: 'industry', label: 'Industry % of revenue', role: 'measure', type: 'percent', format: 'percent' },
      { key: 'difference', label: 'Difference', role: 'measure', type: 'percent', format: 'percent' },
      { key: 'assessment', label: 'Assessment', role: 'dimension', type: 'text' },
    ],
    rows,
    meta: {
      datasetId: dataset.id,
      mode: 'detail',
      resolvedDateRange: context ? { start: `${context.asOfMonth}-01`, end: `${context.asOfMonth}-01` } : null,
      snapshotFrequency: null,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: context ? [] : ['No financial data is available for this benchmark comparison.'],
    },
  };
}

async function runVendorDutiesTariffsSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const { window } = await resolveTableWindow(dataset, spec, companyId, null);
  const [applications, primaryVendorByItem] = await Promise.all([
    prisma.companyItemDutyApplication.findMany({
      where: {
        companyId,
        ...(window?.start || window?.end
          ? { eventDate: { ...(window.start ? { gte: window.start } : {}), ...(window.end ? { lte: window.end } : {}) } }
          : {}),
      },
      select: { itemSku: true, quantity: true, dutyAmount: true, tariffAmount: true },
    }),
    loadPrimaryVendorByItem(companyId),
  ]);
  const byVendor = new Map<string, { vendorName: string; quantity: number; dutyAmount: number; tariffAmount: number }>();
  applications.forEach((application) => {
    const vendor = primaryVendorByItem.get(String(application.itemSku || '').trim().toUpperCase());
    const vendorName = String(vendor?.vendorName || vendor?.vendorId || 'Unassigned').trim() || 'Unassigned';
    const row = byVendor.get(vendorName) || { vendorName, quantity: 0, dutyAmount: 0, tariffAmount: 0 };
    row.quantity += Number(application.quantity || 0);
    row.dutyAmount += Number(application.dutyAmount || 0);
    row.tariffAmount += Number(application.tariffAmount || 0);
    byVendor.set(vendorName, row);
  });
  const rankingMeasure = spec.measures.find((measure) => measure.field === 'quantity')?.field || 'quantity';
  const limit = Math.min(Math.max(spec.limit || dataset.defaults.limit, 1), dataset.defaults.maxLimit);
  const rows = Array.from(byVendor.values())
    .sort((left, right) => Number(right[rankingMeasure as keyof typeof right] || 0) - Number(left[rankingMeasure as keyof typeof left] || 0))
    .slice(0, limit)
    .map((row) => {
      const result: Record<string, EngineValue> = { vendorName: row.vendorName };
      spec.measures.forEach((measure) => {
        result[measure.field] = Number(row[measure.field as keyof typeof row] || 0);
      });
      return result;
    });
  return {
    columns: buildColumns(spec, dataset),
    rows,
    meta: {
      datasetId: dataset.id,
      mode: 'aggregate',
      resolvedDateRange: resolvedRange(window),
      snapshotFrequency: null,
      rowCount: rows.length,
      dataAsOf: null,
      warnings: rows.length === 0 ? ['No duty or tariff applications matched this request.'] : [],
    },
  };
}

async function dispatch(spec: VisualizationSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  if (dataset.kind === 'financial') return runFinancialSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === INCOME_STATEMENT_BENCHMARK_DATASET_ID) return runIncomeStatementBenchmarkSpec(dataset, companyId);
  if (dataset.id === VENDOR_DUTIES_TARIFFS_DATASET_ID) return runVendorDutiesTariffsSpec(spec as AggregateSpec, dataset, companyId);
  if (usesLegacyBambooHr(dataset)) return runLegacyBambooHrSpec(spec as DetailSpec, dataset, companyId);
  if (usesLegacyProductDimension(spec, dataset)) return runLegacyProductSpec(spec as AggregateSpec, dataset, companyId);
  return runTableSpec(spec, dataset, companyId);
}

export function specCacheKey(companyId: string, spec: VisualizationSpec, now: Date = new Date()): string {
  return hashCacheParts([CACHE_SCHEMA_VERSION, companyId, spec, formatEstDate(now)]);
}

/**
 * Runs a visualization spec for one company. `companyId` must come from the
 * authenticated request; the spec never carries it.
 */
export async function runSpec(
  companyId: string,
  input: unknown,
  options: { cache?: boolean } = {}
): Promise<EngineResult> {
  const validation = validateSpec(input);
  if ('errors' in validation) throw new SpecValidationError(validation.errors);
  const { spec, dataset } = validation;
  const useCache = options.cache !== false;

  const freshness = await loadFreshness(dataset, companyId);
  const cacheKey = specCacheKey(companyId, spec);
  if (useCache) {
    try {
      const cached = await readDerivedApiCache<EngineResult>({
        namespace: CACHE_NAMESPACE,
        cacheKey,
        dataVersion: freshness.dataVersion,
      });
      if (cached) return { ...cached, meta: { ...cached.meta, cache: 'hit' } };
    } catch (error) {
      console.warn('Corelytics Insights cache read failed:', error);
    }
  }

  const result = await dispatch(spec, dataset, companyId);
  result.meta.dataAsOf = freshness.dataAsOf;
  if (!freshness.dataAsOf) result.meta.warnings.push('No data has been loaded for this dataset yet.');
  else if (result.rows.length === 0) result.meta.warnings.push('No rows matched this chart\'s filters and date range.');
  result.meta.cache = useCache ? 'miss' : 'bypass';

  if (useCache) {
    try {
      await writeDerivedApiCache({
        namespace: CACHE_NAMESPACE,
        cacheKey,
        dataVersion: freshness.dataVersion,
        payload: result,
        ttlSeconds: CACHE_TTL_SECONDS,
      });
    } catch (error) {
      console.warn('Corelytics Insights cache write failed:', error);
    }
  }
  return result;
}
