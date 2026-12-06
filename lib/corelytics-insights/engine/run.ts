import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { hashCacheParts, readDerivedApiCache, writeDerivedApiCache } from '@/lib/derived-api-cache';
import { formatEstDate } from '@/lib/time/eastern';
import { benchmarkValuesByMonth, isBenchmarkField } from '@/lib/benchmarks/insights-fields';
import { loadCompanyBenchmarkContext } from '@/lib/benchmarks/company-benchmarks';
import { loadPrimaryVendorByItem } from '@/lib/operations/vendor-monthly-forecast-db';
import { loadCustomerGroups, resolveCustomerGroup } from '@/lib/operations/customer-groups';
import { loadItemNamesBySku } from '@/lib/operations/item-names';
import { loadVendorItemOrderHistory } from '@/lib/operations/vendor-item-order-history';
import { normalizeMonthQtyMap } from '@/lib/operations/product-revenue-forecast';
import { resolveThroughMonth } from '@/lib/operations/product-ytd-gap';
import { shiftMonth } from '@/lib/business-valuation/fiscal-years';
import {
  buildDatasetDimensionChartPreview,
  buildDatasetTablePreview,
  buildValues,
  loadMonthlyFinancialContextRows,
} from '@/lib/custom-reports/legacy-preview';
import {
  getCatalogField,
  HUBSPOT_DATASET_IDS,
  INCOME_STATEMENT_BENCHMARK_DATASET_ID,
  PRODUCT_MONTHLY_FORECAST_DATASET_ID,
  PRODUCT_MONTHLY_REVENUE_DATASET_ID,
  CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID,
  VENDOR_DUTIES_TARIFFS_DATASET_ID,
  VENDOR_MONTHLY_FORECAST_DATASET_ID,
  PRODUCT_SHIPMENTS_DATASET_ID,
  PART_MARGIN_DATASET_ID,
  VENDOR_PURCHASE_COSTS_DATASET_ID,
  type CatalogDataset,
  type CatalogField,
} from '../catalog';
import { loadCompanyCatalog } from '../catalog/company';
import { blendMeasureKey, blendSubSpec, isBlendedSpec, primaryOutputKeys, primarySpecOf, specBlends, specCalculations } from '../spec/blend';
import type { AggregateSpec, DetailSpec, SpecCalculation, VisualizationSpec } from '../spec/schema';
import { validateSpec } from '../spec/validate';
import { estTodayAnchor, resolveFixedWindow, resolveRelativeWindow, toYmd, type DateWindow } from './dates';
import { loadFreshness } from './freshness';
import { specToLegacyConfig, usesLegacyBambooHr, usesLegacyProductDimension } from './legacy-bridge';
import {
  AGGREGATE_MAX_LIMIT,
  PERIOD_KEY,
  compileAggregateQuery,
  compileDetailQuery,
  containsNeedle,
  customerGroupSql,
  frequencyProbeQuery,
  maxDateQuery,
  type CompileContext,
} from './sql';
import type { EngineColumn, EngineResult, EngineValue } from './types';

export const CACHE_NAMESPACE = 'corelytics-insights';
// Increment when engine semantics change, so prior result shapes cannot be reused.
const CACHE_SCHEMA_VERSION = '7';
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

function specFieldKeys(spec: VisualizationSpec): Set<string> {
  return new Set([
    ...spec.filters.flatMap((filter) => [filter.field, ...(filter.fields || [])]),
    ...spec.sort.map((item) => item.field),
    ...(spec.mode === 'aggregate' ? [...spec.dimensions, ...spec.measures.map((measure) => measure.field)] : spec.columns),
  ]);
}

/** A copy of the dataset whose computed fields carry this company's query-time SQL. */
async function resolveRuntimeFields(spec: VisualizationSpec, dataset: CatalogDataset, companyId: string): Promise<CatalogDataset> {
  const used = specFieldKeys(spec);
  if (!dataset.fields.some((field) => field.resolver === 'customerGroup' && used.has(field.key))) return dataset;
  const groupSql = customerGroupSql(await loadCustomerGroups(companyId));
  return {
    ...dataset,
    fields: dataset.fields.map((field) => field.resolver === 'customerGroup' ? { ...field, runtimeSql: groupSql } : field),
  };
}

async function runTableSpec(spec: VisualizationSpec, baseDataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const dataset = await resolveRuntimeFields(spec, baseDataset, companyId);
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

type ProductRevenueMonth = {
  monthDate: Date;
  customerName: string;
  customerGroup: string;
  itemSku: string;
  productionType: string;
  actualRevenue: number;
};

function matchesProductRevenueFilters(row: Record<string, unknown>, spec: AggregateSpec): boolean {
  return spec.filters.every((filter) => {
    const fields = filter.operator === 'contains_any' ? filter.fields || [filter.field] : [filter.field];
    const values = fields.map((field) => row[field]);
    if (filter.operator === 'contains' || filter.operator === 'contains_any') {
      const needle = containsNeedle(filter.field, filter.value).toLowerCase();
      return values.some((value) => String(value ?? '').toLowerCase().includes(needle));
    }
    const value = values[0];
    if (filter.operator === 'eq') return String(value ?? '') === String(filter.value);
    if (filter.operator === 'neq') return String(value ?? '') !== String(filter.value);
    const left = Number(value);
    const right = Number(filter.value);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
    if (filter.operator === 'gt') return left > right;
    if (filter.operator === 'gte') return left >= right;
    if (filter.operator === 'lt') return left < right;
    if (filter.operator === 'lte') return left <= right;
    return true;
  });
}

function aggregateProductRevenue(values: number[], aggregation: AggregateSpec['measures'][number]['aggregation']): number {
  if (aggregation === 'count') return values.length;
  if (aggregation === 'min') return Math.min(...values);
  if (aggregation === 'max') return Math.max(...values);
  if (aggregation === 'avg') return values.reduce((total, value) => total + value, 0) / values.length;
  return values.reduce((total, value) => total + value, 0);
}

async function runProductMonthlyRevenueSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const lines = await prisma.productRevenueLine.findMany({
    where: { companyId },
    select: { year: true, customerName: true, customerGroup: true, itemSku: true, productionType: true, actualRevenue: true },
  });
  const expanded: ProductRevenueMonth[] = [];
  lines.forEach((line) => {
    const months = normalizeMonthQtyMap(line.actualRevenue);
    Object.entries(months).forEach(([month, revenue]) => {
      const number = Number(revenue);
      const monthIndex = Number(month);
      if (!Number.isFinite(number) || !Number.isInteger(monthIndex) || monthIndex < 1 || monthIndex > 12) return;
      expanded.push({
        monthDate: new Date(Date.UTC(line.year, monthIndex - 1, 1)),
        customerName: String(line.customerName || 'Unassigned'),
        customerGroup: String(line.customerGroup || 'Unassigned'),
        itemSku: String(line.itemSku || 'Unassigned'),
        productionType: String(line.productionType || 'Unassigned'),
        actualRevenue: number,
      });
    });
  });
  let window: DateWindow | null = null;
  if (spec.dateRange?.type === 'fixed') window = resolveFixedWindow(spec.dateRange.start, spec.dateRange.end);
  else if (spec.dateRange?.type === 'relative' && expanded.length > 0) {
    const latest = expanded.reduce((latestDate, row) => row.monthDate > latestDate ? row.monthDate : latestDate, expanded[0].monthDate);
    window = resolveRelativeWindow(spec.dateRange.amount, spec.dateRange.unit, spec.dateRange.anchor === 'today' ? estTodayAnchor() : latest);
  }
  let source = expanded.filter((row) =>
    (!window?.start || row.monthDate >= window.start)
    && (!window?.end || row.monthDate <= window.end)
    && matchesProductRevenueFilters(row as unknown as Record<string, unknown>, spec)
  );
  const limit = Math.min(Math.max(spec.limit || dataset.defaults.limit, 1), dataset.defaults.maxLimit);
  const dimension = spec.dimensions[0] as keyof ProductRevenueMonth | undefined;
  if (dimension && spec.timeGrain) {
    const totals = new Map<string, number>();
    source.forEach((row) => totals.set(String(row[dimension]), (totals.get(String(row[dimension])) || 0) + row.actualRevenue));
    const top = new Set(Array.from(totals.entries()).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key]) => key));
    source = source.filter((row) => top.has(String(row[dimension])));
  }
  const groups = new Map<string, ProductRevenueMonth[]>();
  source.forEach((row) => {
    const period = spec.timeGrain ? row.monthDate.toISOString().slice(0, 10) : '';
    const dimensionValue = dimension ? String(row[dimension]) : '';
    const key = `${period}|${dimensionValue}`;
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  });
  const rows = Array.from(groups.values()).map((items) => {
    const row: Record<string, EngineValue> = {};
    if (spec.timeGrain) row[PERIOD_KEY] = items[0].monthDate.toISOString();
    if (dimension) row[String(dimension)] = String(items[0][dimension]);
    spec.measures.forEach((measure) => {
      const values = items.map((item) => Number(item[measure.field as keyof ProductRevenueMonth] || 0));
      row[measure.field] = aggregateProductRevenue(values, measure.aggregation);
    });
    return row;
  }).sort((left, right) => {
    const periodOrder = String(left[PERIOD_KEY] || '').localeCompare(String(right[PERIOD_KEY] || ''));
    return periodOrder || (dimension ? String(left[String(dimension)] || '').localeCompare(String(right[String(dimension)] || '')) : 0);
  });
  const limited = dimension && !spec.timeGrain
    ? rows.sort((left, right) => Number(right[spec.measures[0].field] || 0) - Number(left[spec.measures[0].field] || 0)).slice(0, limit)
    : rows;
  return {
    columns: buildColumns(spec, dataset),
    rows: limited,
    meta: {
      datasetId: dataset.id,
      mode: 'aggregate',
      resolvedDateRange: resolvedRange(window),
      snapshotFrequency: null,
      rowCount: limited.length,
      dataAsOf: null,
      warnings: limited.length === 0 ? ['No product revenue matched this request.'] : [],
    },
  };
}

async function runCustomerGroupOrderHistorySpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const { window } = await resolveTableWindow(dataset, spec, companyId, null);
  const [groups, lines] = await Promise.all([
    loadCustomerGroups(companyId),
    prisma.customerOrderLineFilled.findMany({
      where: {
        companyId,
        orderDate: {
          ...(window?.start ? { gte: window.start } : {}),
          ...(window?.end ? { lte: window.end } : {}),
        },
      },
      select: { orderDate: true, customerId: true, customerName: true, orderId: true, contractValue: true },
    }),
  ]);
  const matches = (row: Record<string, unknown>) => spec.filters.every((filter) => {
    const value = String(row[filter.field] || '').toLowerCase();
    return filter.operator === 'contains' ? value.includes(containsNeedle(filter.field, filter.value).toLowerCase()) : true;
  });
  const grouped = new Map<string, Array<{ orderId: string; contractValue: number }>>();
  lines.forEach((line) => {
    if (!line.orderDate) return;
    const customerGroup = resolveCustomerGroup(groups, line.customerId, line.customerName);
    const row = { customerGroup, customerName: line.customerName, orderId: line.orderId };
    if (!matches(row)) return;
    const period = line.orderDate.toISOString().slice(0, 7);
    const key = `${period}|${customerGroup}`;
    grouped.set(key, [...(grouped.get(key) || []), { orderId: line.orderId, contractValue: Number(line.contractValue || 0) }]);
  });
  const rows = Array.from(grouped.entries()).map(([key, values]) => {
    const [month, customerGroup] = key.split('|');
    const row: Record<string, EngineValue> = { [PERIOD_KEY]: `${month}-01T00:00:00.000Z`, customerGroup };
    spec.measures.forEach((measure) => {
      row[measure.field] = measure.aggregation === 'count_distinct'
        ? new Set(values.map((value) => value.orderId)).size
        : values.reduce((total, value) => total + value.contractValue, 0);
    });
    return row;
  }).sort((left, right) => String(left[PERIOD_KEY]).localeCompare(String(right[PERIOD_KEY])));
  return { columns: buildColumns(spec, dataset), rows, meta: { datasetId: dataset.id, mode: 'aggregate', resolvedDateRange: resolvedRange(window), snapshotFrequency: null, rowCount: rows.length, dataAsOf: null, warnings: rows.length ? [] : ['No completed orders matched this customer group and date range.'] } };
}

type ProductForecastMonth = {
  monthDate: Date;
  customerName: string;
  customerGroup: string;
  itemSku: string;
  productionType: string;
  statusFlag: string;
  forecastQty: number;
  sgpForecastQty: number;
  adjustedQty: number;
  actualQty: number;
};

async function runProductMonthlyForecastSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const lines = await prisma.productRevenueForecastLine.findMany({
    where: { companyId },
    select: { year: true, customerName: true, customerGroup: true, itemSku: true, productionType: true, statusFlag: true, forecastQty: true, sgpForecastQty: true, adjustedQty: true, actualQty: true },
  });
  const source = lines.flatMap((line) => {
    const forecastQty = normalizeMonthQtyMap(line.forecastQty);
    const sgpForecastQty = normalizeMonthQtyMap(line.sgpForecastQty);
    const adjustedQty = normalizeMonthQtyMap(line.adjustedQty);
    const actualQty = normalizeMonthQtyMap(line.actualQty);
    const months = new Set([
      ...Object.keys(forecastQty),
      ...Object.keys(sgpForecastQty),
      ...Object.keys(adjustedQty),
      ...Object.keys(actualQty),
    ]);
    return Array.from(months).map((month) => {
    const monthIndex = Number(month);
    const value = (map: Record<string, number>) => map[month] || 0;
    return {
      monthDate: new Date(Date.UTC(line.year, monthIndex - 1, 1)),
      customerName: String(line.customerName || 'Unassigned'),
      customerGroup: String(line.customerGroup || 'Unassigned'),
      itemSku: String(line.itemSku || 'Unassigned'),
      productionType: String(line.productionType || 'Unassigned'),
      statusFlag: String(line.statusFlag || 'Unassigned'),
      forecastQty: value(forecastQty),
      sgpForecastQty: value(sgpForecastQty),
      adjustedQty: value(adjustedQty),
      actualQty: value(actualQty),
    } satisfies ProductForecastMonth;
    });
  });
  const comparesToActual = !spec.timeGrain
    && spec.measures.some((measure) => measure.field === 'actualQty')
    && spec.measures.some((measure) => measure.field !== 'actualQty');
  if (!comparesToActual) return aggregateMonthRows(spec, dataset, source, 'No product forecast matched this request.');

  // Same rule as the YTD gap report: totals stop at the last month with complete actuals.
  type ForecastSettings = { year: number; dataThru: Date | null };
  const settings: ForecastSettings[] = await prisma.$queryRaw<ForecastSettings[]>`
    SELECT "year", "dataThru" FROM "ProductRevenueForecastSettings" WHERE "companyId" = ${companyId}
  `.catch((): ForecastSettings[] => []);
  const dataThruByYear = new Map(settings.map((row) => [Number(row.year), row.dataThru ? row.dataThru.toISOString().slice(0, 10) : null]));
  const throughMonthByYear = new Map<number, number>();
  const throughMonth = (year: number) => {
    if (!throughMonthByYear.has(year)) throughMonthByYear.set(year, resolveThroughMonth({ year, dataThru: dataThruByYear.get(year) ?? null }));
    return throughMonthByYear.get(year)!;
  };
  const complete = source.filter((row) => row.monthDate.getUTCMonth() + 1 <= throughMonth(row.monthDate.getUTCFullYear()));
  const result = aggregateMonthRows(spec, dataset, complete, 'No product forecast matched this request.');
  const cutoffs = Array.from(throughMonthByYear.entries()).filter(([, month]) => month < 12 && month > 0);
  cutoffs.forEach(([year, month]) => {
    result.meta.warnings.push(`${year} forecast and actual quantities are compared through ${MONTH_NAMES[month - 1]} ${year}, the last month with complete actuals.`);
  });
  return result;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

type MonthRow = { monthDate: Date } & Record<string, unknown>;

/** A measure computed per group as SUM(numerator) / SUM(denominator), whatever aggregation is requested. */
type RatioMeasures = Record<string, { numerator: string; denominator: string }>;

/** A measure left blank for a group whose named field sums to zero (for example, margin with no cost on file). */
type RequiredFields = Record<string, string>;

/** A measure computed from all of a group's rows, whatever aggregation is requested. */
type CustomMeasures = Record<string, (items: MonthRow[]) => number | null>;

/** Aggregates rows already expanded to one row per month (forecast reports store a month map per line). */
function aggregateMonthRows(spec: AggregateSpec, dataset: CatalogDataset, source: MonthRow[], emptyWarning: string, ratios: RatioMeasures = {}, required: RequiredFields = {}, custom: CustomMeasures = {}): EngineResult {
  let window: DateWindow | null = null;
  if (spec.dateRange?.type === 'fixed') window = resolveFixedWindow(spec.dateRange.start, spec.dateRange.end);
  else if (spec.dateRange?.type === 'relative' && source.length > 0) {
    const latest = source.reduce((latestDate, row) => row.monthDate > latestDate ? row.monthDate : latestDate, source[0].monthDate);
    window = resolveRelativeWindow(spec.dateRange.amount, spec.dateRange.unit, spec.dateRange.anchor === 'today' ? estTodayAnchor() : latest);
  }
  const filtered = source.filter((row) =>
    (!window?.start || row.monthDate >= window.start)
    && (!window?.end || row.monthDate <= window.end)
    && matchesProductRevenueFilters(row, spec)
  );
  const limit = Math.min(Math.max(spec.limit || dataset.defaults.limit, 1), dataset.defaults.maxLimit);
  const dimension = spec.dimensions[0];
  const measureValue = (field: string, aggregation: AggregateSpec['measures'][number]['aggregation'], items: MonthRow[]): number | null => {
    const requiredField = required[field];
    if (requiredField && !items.some((item) => Number(item[requiredField] || 0) !== 0)) return null;
    const compute = custom[field];
    if (compute) return compute(items);
    const ratio = ratios[field];
    if (ratio) {
      const denominator = items.reduce((total, item) => total + Number(item[ratio.denominator] || 0), 0);
      const numerator = items.reduce((total, item) => total + Number(item[ratio.numerator] || 0), 0);
      return denominator ? numerator / denominator : null;
    }
    return aggregateProductRevenue(items.map((item) => Number(item[field] || 0)), aggregation);
  };
  const sortMeasure = spec.measures.find((measure) => measure.field === spec.sort?.[0]?.field) || spec.measures[0];
  const sortDirection = sortMeasure && sortMeasure.field === spec.sort?.[0]?.field && spec.sort[0].direction === 'asc' ? 1 : -1;
  const compareValues = (left: number | null, right: number | null) => {
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    return (left - right) * sortDirection;
  };
  let ranked: Set<string> | null = null;
  if (dimension && spec.timeGrain && sortMeasure) {
    const byEntity = new Map<string, MonthRow[]>();
    filtered.forEach((row) => byEntity.set(String(row[dimension]), [...(byEntity.get(String(row[dimension])) || []), row]));
    ranked = new Set(Array.from(byEntity.entries())
      .map(([key, items]) => [key, measureValue(sortMeasure.field, sortMeasure.aggregation, items)] as const)
      .sort((a, b) => compareValues(a[1], b[1]))
      .slice(0, limit)
      .map(([key]) => key));
  }
  const periodStart = (date: Date): Date => {
    if (spec.timeGrain === 'year') return new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    if (spec.timeGrain === 'quarter') return new Date(Date.UTC(date.getUTCFullYear(), Math.floor(date.getUTCMonth() / 3) * 3, 1));
    return date;
  };
  const groups = new Map<string, MonthRow[]>();
  filtered.filter((row) => !ranked || ranked.has(String(row[dimension!]))).forEach((row) => {
    const key = `${spec.timeGrain ? periodStart(row.monthDate).toISOString().slice(0, 10) : ''}|${dimension ? String(row[dimension]) : ''}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  });
  const rows = Array.from(groups.values()).map((items) => {
    const row: Record<string, EngineValue> = {};
    if (spec.timeGrain) row[PERIOD_KEY] = periodStart(items[0].monthDate).toISOString();
    if (dimension) row[dimension] = String(items[0][dimension]);
    spec.measures.forEach((measure) => {
      row[measure.field] = measureValue(measure.field, measure.aggregation, items);
    });
    return row;
  }).sort((left, right) => String(left[PERIOD_KEY] || '').localeCompare(String(right[PERIOD_KEY] || '')) || (dimension ? String(left[dimension] || '').localeCompare(String(right[dimension] || '')) : 0));
  const cell = (row: Record<string, EngineValue>) => {
    const value = row[sortMeasure.field];
    return value === null || value === undefined ? null : Number(value);
  };
  const limited = dimension && !spec.timeGrain && sortMeasure ? rows.sort((left, right) => compareValues(cell(left), cell(right))).slice(0, limit) : rows;
  return { columns: buildColumns(spec, dataset), rows: limited, meta: { datasetId: dataset.id, mode: 'aggregate', resolvedDateRange: resolvedRange(window), snapshotFrequency: null, rowCount: limited.length, dataAsOf: null, warnings: limited.length ? [] : [emptyWarning] } };
}

async function runVendorMonthlyForecastSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const lines = await prisma.vendorMonthlyForecastLine.findMany({
    where: { companyId },
    select: { year: true, vendorName: true, customerName: true, customerGroup: true, itemSku: true, productionType: true, statusFlag: true, forecastQty: true, actualQty: true },
  });
  const source = lines.flatMap((line) => {
    const forecastQty = normalizeMonthQtyMap(line.forecastQty);
    const actualQty = normalizeMonthQtyMap(line.actualQty);
    const months = new Set([...Object.keys(forecastQty), ...Object.keys(actualQty)]);
    return Array.from(months).map((month): MonthRow => ({
      monthDate: new Date(Date.UTC(line.year, Number(month) - 1, 1)),
      vendorName: String(line.vendorName || 'Unassigned'),
      customerName: String(line.customerName || 'Unassigned'),
      customerGroup: String(line.customerGroup || 'Unassigned'),
      itemSku: String(line.itemSku || 'Unassigned'),
      productionType: String(line.productionType || 'Unassigned'),
      statusFlag: String(line.statusFlag || 'Unassigned'),
      forecastQty: forecastQty[month] || 0,
      actualQty: actualQty[month] || 0,
    }));
  });
  return aggregateMonthRows(spec, dataset, source, 'No vendor forecast matched this request.');
}

type ShipmentMonth = MonthRow & {
  customerName: string;
  customerGroup: string;
  itemSku: string;
  customerPartNumber: string;
  qtyShipped: number;
  qtyReturned: number;
  netQty: number;
  shippedValue: number;
  pricedQty: number;
};

async function loadShipmentMonths(companyId: string): Promise<ShipmentMonth[]> {
  const [groups, lines] = await Promise.all([
    loadCustomerGroups(companyId),
    prisma.$queryRaw<Array<{
      monthDate: Date;
      customerId: string | null;
      customerName: string;
      itemSku: string;
      customerPartNumber: string;
      qtyShipped: number;
      qtyReturned: number;
      shippedValue: number;
      pricedQty: number;
    }>>`
      SELECT date_trunc('month', "shipDate")::date AS "monthDate",
             "customerId", "customerName", "itemSku", "customerPartNumber",
             SUM("qtyShipped")::float8 AS "qtyShipped",
             SUM("qtyReturned")::float8 AS "qtyReturned",
             SUM(("qtyShipped" - "qtyReturned") * COALESCE("price", 0))::float8 AS "shippedValue",
             SUM(CASE WHEN "price" IS NOT NULL THEN "qtyShipped" - "qtyReturned" ELSE 0 END)::float8 AS "pricedQty"
      FROM "InforShipmentFact"
      WHERE "companyId" = ${companyId}
      GROUP BY 1, 2, 3, 4, 5
    `,
  ]);
  return lines.map((line): ShipmentMonth => ({
    monthDate: line.monthDate,
    customerName: String(line.customerName || 'Unassigned'),
    customerGroup: resolveCustomerGroup(groups, line.customerId, line.customerName) || 'Unassigned',
    itemSku: String(line.itemSku || 'Unassigned'),
    customerPartNumber: String(line.customerPartNumber || 'Unassigned'),
    qtyShipped: Number(line.qtyShipped || 0),
    qtyReturned: Number(line.qtyReturned || 0),
    netQty: Number(line.qtyShipped || 0) - Number(line.qtyReturned || 0),
    shippedValue: Number(line.shippedValue || 0),
    pricedQty: Number(line.pricedQty || 0),
  }));
}

async function runProductShipmentsSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const source = await loadShipmentMonths(companyId);
  return aggregateMonthRows(spec, dataset, source, 'No shipments matched this request.', {
    avgUnitPrice: { numerator: 'shippedValue', denominator: 'pricedQty' },
  });
}

/** Latest-year contract price per customer group and SKU; the blank group is the price for every group. */
async function loadContractPrices(companyId: string): Promise<(group: string, sku: string) => number | null> {
  const prices = await prisma.productRevenuePrice.findMany({
    where: { companyId, contractPrice: { not: null } },
    select: { year: true, customerGroup: true, itemSku: true, contractPrice: true },
    orderBy: { year: 'asc' },
  });
  const byKey = new Map<string, number>();
  prices.forEach((price) => byKey.set(`${price.customerGroup.trim().toLowerCase()}|${price.itemSku.trim().toUpperCase()}`, Number(price.contractPrice)));
  return (group, sku) => {
    const item = sku.trim().toUpperCase();
    return byKey.get(`${group.trim().toLowerCase()}|${item}`) ?? byKey.get(`|${item}`) ?? null;
  };
}

/** Current unit cost from each item's primary vendor, or the first vendor with a cost when no primary is known. */
async function loadVendorUnitCosts(companyId: string): Promise<Map<string, number>> {
  const [costs, primaryVendorByItem] = await Promise.all([
    prisma.vendorItemPrice.findMany({
      where: { companyId, currentCost: { not: null } },
      select: { itemSku: true, vendorId: true, currentCost: true },
      orderBy: [{ itemSku: 'asc' }, { vendorId: 'asc' }],
    }),
    loadPrimaryVendorByItem(companyId),
  ]);
  const byItem = new Map<string, number>();
  costs.forEach((cost) => {
    const item = cost.itemSku.trim().toUpperCase();
    const primary = primaryVendorByItem.get(item)?.vendorId;
    if (!byItem.has(item) || (primary && primary === cost.vendorId)) byItem.set(item, Number(cost.currentCost));
  });
  return byItem;
}

async function runPartMarginSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const [shipments, contractPriceFor, vendorCosts] = await Promise.all([
    loadShipmentMonths(companyId),
    loadContractPrices(companyId),
    loadVendorUnitCosts(companyId),
  ]);
  const source = shipments.map((row): MonthRow => {
    const unitCost = vendorCosts.get(row.itemSku.trim().toUpperCase()) ?? null;
    const contractPrice = contractPriceFor(row.customerGroup, row.itemSku);
    const costedQty = unitCost === null ? 0 : row.netQty;
    const vendorCost = unitCost === null ? 0 : row.netQty * unitCost;
    const costedRevenue = unitCost === null ? 0 : row.shippedValue;
    const both = unitCost !== null && contractPrice !== null;
    return {
      ...row,
      costedQty,
      vendorCost,
      costedRevenue,
      grossMargin: costedRevenue - vendorCost,
      contractQty: contractPrice === null ? 0 : row.netQty,
      contractValue: contractPrice === null ? 0 : row.netQty * contractPrice,
      contractCostedValue: both ? row.netQty * contractPrice! : 0,
      contractMargin: both ? row.netQty * (contractPrice! - unitCost!) : 0,
    };
  });
  return aggregateMonthRows(spec, dataset, source, 'No shipped parts matched this request.', {
    grossMarginPct: { numerator: 'grossMargin', denominator: 'costedRevenue' },
    avgUnitPrice: { numerator: 'shippedValue', denominator: 'pricedQty' },
    contractPrice: { numerator: 'contractValue', denominator: 'contractQty' },
    vendorUnitCost: { numerator: 'vendorCost', denominator: 'costedQty' },
    contractMarginPct: { numerator: 'contractMargin', denominator: 'contractCostedValue' },
  }, {
    vendorCost: 'costedQty',
    grossMargin: 'costedQty',
  });
}

type PurchaseCostRow = MonthRow & {
  orderDate: string;
  itemSku: string;
  vendorName: string;
  customerGroup: string;
  orderedQty: number;
  purchaseAmount: number;
  costedQty: number;
  poLines: number;
  unitCost: number | null;
};

/** Customer groups that buy each part, from all shipments. */
async function loadCustomerGroupsBySku(companyId: string, groups: Map<string, string>): Promise<Map<string, Set<string>>> {
  const rows = await prisma.$queryRaw<Array<{ itemSku: string; customerId: string | null; customerName: string }>>`
    SELECT DISTINCT "itemSku", "customerId", "customerName"
    FROM "InforShipmentFact"
    WHERE "companyId" = ${companyId} AND "itemSku" <> ''
  `;
  const bySku = new Map<string, Set<string>>();
  rows.forEach((row) => {
    const group = resolveCustomerGroup(groups, row.customerId, row.customerName);
    if (!group) return;
    const sku = row.itemSku.trim().toUpperCase();
    bySku.set(sku, (bySku.get(sku) || new Set<string>()).add(group));
  });
  return bySku;
}

/** Quantity-weighted unit cost on the earliest (or latest) order date among a group's costed PO lines. */
function unitCostAtEdge(items: MonthRow[], edge: 'first' | 'latest'): number | null {
  const costed = (items as PurchaseCostRow[]).filter((item) => item.unitCost !== null);
  if (!costed.length) return null;
  const date = costed.reduce((best, item) => (edge === 'first' ? item.orderDate < best : item.orderDate > best) ? item.orderDate : best, costed[0].orderDate);
  const onDate = costed.filter((item) => item.orderDate === date);
  const qty = onDate.reduce((total, item) => total + item.costedQty, 0);
  return qty
    ? onDate.reduce((total, item) => total + item.costedQty * item.unitCost!, 0) / qty
    : onDate.reduce((total, item) => total + item.unitCost!, 0) / onDate.length;
}

async function runVendorPurchaseCostsSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const usesGroup = spec.dimensions.includes('customerGroup') || spec.filters.some((filter) => filter.field === 'customerGroup');
  const [history, groups] = await Promise.all([
    loadVendorItemOrderHistory(companyId),
    usesGroup ? loadCustomerGroups(companyId) : Promise.resolve(new Map<string, string>()),
  ]);
  const groupsBySku = usesGroup ? await loadCustomerGroupsBySku(companyId, groups) : new Map<string, Set<string>>();
  const vendorNames = new Map((history?.vendors || []).map((vendor) => [vendor.vendorId, vendor.vendorName]));
  const source: PurchaseCostRow[] = [];
  Object.entries(history?.itemsByVendor || {}).forEach(([vendorKey, items]) => {
    const vendorName = vendorNames.get(vendorKey) || vendorKey;
    items.forEach((item) => item.orders.forEach((order) => {
      if (!order.orderDate) return;
      const quantity = Number(order.quantity || 0);
      const unitCost = order.unitPrice !== null && order.unitPrice > 0 ? order.unitPrice : null;
      const base = {
        monthDate: new Date(`${order.orderDate.slice(0, 7)}-01T00:00:00.000Z`),
        orderDate: order.orderDate,
        itemSku: item.itemSku,
        vendorName,
        customerGroup: '',
        orderedQty: quantity,
        purchaseAmount: unitCost === null ? 0 : quantity * unitCost,
        costedQty: unitCost === null ? 0 : quantity,
        poLines: 1,
        unitCost,
      };
      if (!usesGroup) {
        source.push(base);
        return;
      }
      const buyers = new Set(groupsBySku.get(item.itemSku.trim().toUpperCase()) || []);
      const [customerId, ...nameParts] = order.customer.split(/\s+-\s+/);
      if (order.customer) buyers.add(resolveCustomerGroup(groups, nameParts.length ? customerId : null, nameParts.join(' - ') || order.customer));
      buyers.forEach((customerGroup) => customerGroup && source.push({ ...base, customerGroup }));
    }));
  });
  const first = (items: MonthRow[]) => unitCostAtEdge(items, 'first');
  const latest = (items: MonthRow[]) => unitCostAtEdge(items, 'latest');
  const result = aggregateMonthRows(spec, dataset, source, history ? 'No purchase order lines matched this request.' : 'No purchase orders have been imported for this company.', {
    avgUnitCost: { numerator: 'purchaseAmount', denominator: 'costedQty' },
  }, {}, {
    firstUnitCost: first,
    latestUnitCost: latest,
    unitCostChange: (items) => {
      const [start, end] = [first(items), latest(items)];
      return start === null || end === null ? null : end - start;
    },
    unitCostChangePct: (items) => {
      const [start, end] = [first(items), latest(items)];
      return start === null || end === null || start === 0 ? null : (end - start) / start;
    },
  });
  if (history) result.meta.dataAsOf = history.builtAt;
  return result;
}

const HUBSPOT_DATASET_KEYS: Record<string, string> = {
  [HUBSPOT_DATASET_IDS.deals]: 'hubspot.deals',
  [HUBSPOT_DATASET_IDS.companies]: 'hubspot.companies',
  [HUBSPOT_DATASET_IDS.contacts]: 'hubspot.contacts',
  [HUBSPOT_DATASET_IDS.activities]: 'hubspot.activities',
};

async function runHubSpotSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  const datasetKey = HUBSPOT_DATASET_KEYS[dataset.id];
  const source = await prisma.operationalDataset.findUnique({
    where: { companyId_datasetKey: { companyId, datasetKey } },
    select: { id: true },
  });
  if (!source) return { columns: buildColumns(spec, dataset), rows: [], meta: { datasetId: dataset.id, mode: 'aggregate', resolvedDateRange: null, snapshotFrequency: null, rowCount: 0, dataAsOf: null, warnings: ['No synced HubSpot data is available for this company.'] } };
  const records = await prisma.operationalRecord.findMany({
    where: { companyId, datasetId: source.id },
    select: { recordDate: true, dimensions: true, measures: true },
  });
  const latest = records.reduce<Date | null>((value, row) => !value || row.recordDate > value ? row.recordDate : value, null);
  let window: DateWindow | null = null;
  if (spec.dateRange?.type === 'fixed') window = resolveFixedWindow(spec.dateRange.start, spec.dateRange.end);
  else if (spec.dateRange?.type === 'relative' && latest) window = resolveRelativeWindow(spec.dateRange.amount, spec.dateRange.unit, spec.dateRange.anchor === 'today' ? estTodayAnchor() : latest);
  const rows = records.map((record) => ({ recordDate: record.recordDate, ...((record.dimensions || {}) as Record<string, unknown>), ...((record.measures || {}) as Record<string, unknown>) }))
    .filter((row) => (!window?.start || row.recordDate >= window.start) && (!window?.end || row.recordDate <= window.end) && matchesProductRevenueFilters(row, spec));
  const dimension = spec.dimensions[0];
  const groups = new Map<string, Array<Record<string, unknown>>>();
  rows.forEach((row) => {
    const period = spec.timeGrain ? (row.recordDate as Date).toISOString().slice(0, 10) : '';
    const key = `${period}|${dimension ? String(row[dimension] ?? 'Unassigned') : ''}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  });
  const resultRows = Array.from(groups.values()).map((items) => {
    const row: Record<string, EngineValue> = {};
    if (spec.timeGrain) row[PERIOD_KEY] = (items[0].recordDate as Date).toISOString();
    if (dimension) row[dimension] = String(items[0][dimension] ?? 'Unassigned');
    spec.measures.forEach((measure) => row[measure.field] = aggregateProductRevenue(items.map((item) => Number(item[measure.field] || 0)), measure.aggregation));
    return row;
  });
  const limit = Math.min(Math.max(spec.limit || dataset.defaults.limit, 1), dataset.defaults.maxLimit);
  const limited = dimension && !spec.timeGrain ? resultRows.sort((left, right) => Number(right[spec.measures[0].field] || 0) - Number(left[spec.measures[0].field] || 0)).slice(0, limit) : resultRows;
  return { columns: buildColumns(spec, dataset), rows: limited, meta: { datasetId: dataset.id, mode: 'aggregate', resolvedDateRange: resolvedRange(window), snapshotFrequency: null, rowCount: limited.length, dataAsOf: latest?.toISOString() || null, warnings: limited.length ? [] : ['No HubSpot records matched this request.'] } };
}

async function dispatch(spec: VisualizationSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
  if (dataset.kind === 'financial') return runFinancialSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === INCOME_STATEMENT_BENCHMARK_DATASET_ID) return runIncomeStatementBenchmarkSpec(dataset, companyId);
  if (dataset.id === VENDOR_DUTIES_TARIFFS_DATASET_ID) return runVendorDutiesTariffsSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === PRODUCT_MONTHLY_REVENUE_DATASET_ID) return runProductMonthlyRevenueSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID) return runCustomerGroupOrderHistorySpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === PRODUCT_MONTHLY_FORECAST_DATASET_ID) return runProductMonthlyForecastSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === VENDOR_MONTHLY_FORECAST_DATASET_ID) return runVendorMonthlyForecastSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === PRODUCT_SHIPMENTS_DATASET_ID) return runProductShipmentsSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === PART_MARGIN_DATASET_ID) return runPartMarginSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id === VENDOR_PURCHASE_COSTS_DATASET_ID) return runVendorPurchaseCostsSpec(spec as AggregateSpec, dataset, companyId);
  if (dataset.id in HUBSPOT_DATASET_KEYS) return runHubSpotSpec(spec as AggregateSpec, dataset, companyId);
  if (usesLegacyBambooHr(dataset)) return runLegacyBambooHrSpec(spec as DetailSpec, dataset, companyId);
  if (usesLegacyProductDimension(spec, dataset)) return runLegacyProductSpec(spec as AggregateSpec, dataset, companyId);
  return runTableSpec(spec, dataset, companyId);
}

function blendJoinKey(row: Record<string, EngineValue>, period: boolean, dimension: string | null): string {
  const rawPeriod = period ? row[PERIOD_KEY] : null;
  const periodKey = rawPeriod === null || rawPeriod === undefined ? '' : new Date(String(rawPeriod)).toISOString().slice(0, 10);
  const dimensionKey = dimension ? String(row[dimension] ?? '').trim().toUpperCase() : '';
  return `${periodKey}|${dimensionKey}`;
}

function calculate(operator: SpecCalculation['operator'], left: EngineValue | undefined, right: EngineValue | undefined): number | null {
  if (left === null || left === undefined || right === null || right === undefined) return null;
  const a = Number(left);
  const b = Number(right);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (operator === 'add') return a + b;
  if (operator === 'subtract') return a - b;
  if (operator === 'multiply') return a * b;
  return b === 0 ? null : a / b;
}

function calculationType(format: SpecCalculation['format']): EngineColumn['type'] {
  if (format === 'currency' || format === 'unitCurrency') return 'currency';
  if (format === 'percent') return 'percent';
  return 'number';
}

/**
 * Runs the main dataset, then each blend grouped by the same period or dimension,
 * and left-joins the blends onto the main rows before applying calculations.
 */
async function runBlendedSpec(spec: AggregateSpec, dataset: CatalogDataset, catalog: CatalogDataset[], companyId: string): Promise<EngineResult> {
  const blends = specBlends(spec);
  const calculations = specCalculations(spec);
  const primaryKeys = primaryOutputKeys(spec);
  const sortsOnBlend = spec.sort.some((item) => !primaryKeys.has(item.field));
  const primaryLimit = sortsOnBlend ? Math.min(AGGREGATE_MAX_LIMIT, dataset.defaults.maxLimit) : undefined;
  const blendDatasets = blends.map((blend) => catalog.find((item) => item.id === blend.dataset)!);
  const [primary, ...blendResults] = await Promise.all([
    dispatch(primarySpecOf(spec, primaryLimit), dataset, companyId),
    ...blends.map((blend, index) => {
      const blendDataset = blendDatasets[index];
      return dispatch(blendSubSpec(spec, blend, Math.min(AGGREGATE_MAX_LIMIT, blendDataset.defaults.maxLimit)), blendDataset, companyId);
    }),
  ]);

  const usesPeriod = Boolean(spec.timeGrain) || dataset.kind === 'financial';
  const dimension = spec.dimensions[0] || null;
  const columns = [...primary.columns];
  const warnings = [...primary.meta.warnings];
  let rows = primary.rows.map((row) => ({ ...row }));
  blends.forEach((blend, index) => {
    const blendDataset = blendDatasets[index];
    const result = blendResults[index];
    const joinField = dimension ? blend.joinOn || dimension : null;
    const byKey = new Map(result.rows.map((row) => [blendJoinKey(row, usesPeriod, joinField), row]));
    blend.measures.forEach((measure) => {
      const field = getCatalogField(blendDataset, measure.field);
      columns.push({
        key: blendMeasureKey(measure),
        label: measure.label || field?.label || measure.field,
        role: 'measure',
        type: field?.type || 'number',
        format: measure.format || field?.format,
      });
    });
    let matched = 0;
    rows.forEach((row) => {
      const match = byKey.get(blendJoinKey(row, usesPeriod, dimension));
      blend.measures.forEach((measure) => {
        row[blendMeasureKey(measure)] = match ? match[measure.field] ?? null : null;
      });
      if (blend.measures.some((measure) => row[blendMeasureKey(measure)] !== null)) matched += 1;
    });
    if (rows.length > 0 && matched === 0) warnings.push(`${blendDataset.label} has no values for the rows in this chart.`);
  });

  calculations.forEach((calculation) => {
    columns.push({ key: calculation.key, label: calculation.label, role: 'measure', type: calculationType(calculation.format), format: calculation.format });
    rows.forEach((row) => {
      const right = typeof calculation.right === 'number' ? calculation.right : row[calculation.right];
      row[calculation.key] = calculate(calculation.operator, row[calculation.left], right);
    });
  });

  if (sortsOnBlend) {
    const compare = (left: EngineValue | undefined, right: EngineValue | undefined): number => {
      const leftMissing = left === null || left === undefined;
      const rightMissing = right === null || right === undefined;
      if (leftMissing || rightMissing) return leftMissing === rightMissing ? 0 : leftMissing ? 1 : -1;
      if (typeof left === 'number' && typeof right === 'number') return left - right;
      return String(left).localeCompare(String(right), undefined, { numeric: true });
    };
    rows.sort((left, right) => {
      for (const item of spec.sort) {
        const leftValue = left[item.field];
        const rightValue = right[item.field];
        const missing = leftValue === null || leftValue === undefined || rightValue === null || rightValue === undefined;
        const order = compare(leftValue, rightValue);
        if (order !== 0) return missing || item.direction === 'asc' ? order : -order;
      }
      return 0;
    });
    rows = rows.slice(0, Math.min(spec.limit || dataset.defaults.limit, AGGREGATE_MAX_LIMIT));
  }

  return {
    columns,
    rows,
    meta: {
      ...primary.meta,
      rowCount: rows.length,
      warnings,
      blendedDatasets: blendDatasets.map((item) => item.label),
    },
  };
}

const ATTRIBUTE_LABELS: Record<string, string> = { itemName: 'Item name' };

/** Adds looked-up descriptive columns (item name for a SKU) right after the dimension column. */
async function addAttributes(spec: AggregateSpec, result: EngineResult, companyId: string): Promise<void> {
  const attributes = spec.attributes || [];
  const dimension = spec.dimensions[0];
  if (!attributes.length || !dimension) return;
  const names = await loadItemNamesBySku(companyId, result.rows.map((row) => String(row[dimension] ?? '')));
  const dimensionIndex = result.columns.findIndex((column) => column.key === dimension);
  result.columns.splice(dimensionIndex + 1, 0, ...attributes.map((key): EngineColumn => ({ key, label: ATTRIBUTE_LABELS[key] || key, role: 'attribute', type: 'text' })));
  result.rows.forEach((row) => {
    row.itemName = names.get(String(row[dimension] ?? '').trim().toUpperCase()) || null;
  });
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
  const catalog = await loadCompanyCatalog(companyId);
  const validation = validateSpec(input, catalog);
  if ('errors' in validation) throw new SpecValidationError(validation.errors);
  const { spec, dataset } = validation;
  const useCache = options.cache !== false;

  const blendDatasets = specBlends(spec).map((blend) => catalog.find((item) => item.id === blend.dataset)!);
  const [primaryFreshness, ...blendFreshness] = await Promise.all([dataset, ...blendDatasets].map((item) => loadFreshness(item, companyId)));
  const freshness = blendFreshness.length
    ? { dataAsOf: primaryFreshness.dataAsOf, dataVersion: [primaryFreshness, ...blendFreshness].map((item) => item.dataVersion).join('+') }
    : primaryFreshness;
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

  const result = isBlendedSpec(spec)
    ? await runBlendedSpec(spec, dataset, catalog, companyId)
    : await dispatch(spec, dataset, companyId);
  if (spec.mode === 'aggregate') await addAttributes(spec, result, companyId);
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
