import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { hashCacheParts, readDerivedApiCache, writeDerivedApiCache } from '@/lib/derived-api-cache';
import { formatEstDate } from '@/lib/time/eastern';
import { benchmarkValuesByMonth, isBenchmarkField } from '@/lib/benchmarks/insights-fields';
import { loadCompanyBenchmarkContext } from '@/lib/benchmarks/company-benchmarks';
import { loadPrimaryVendorByItem } from '@/lib/operations/vendor-monthly-forecast-db';
import { loadCustomerGroups, resolveCustomerGroup } from '@/lib/operations/customer-groups';
import { normalizeMonthQtyMap } from '@/lib/operations/product-revenue-forecast';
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
  type CatalogDataset,
  type CatalogField,
} from '../catalog';
import { loadCompanyCatalog } from '../catalog/company';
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
const CACHE_SCHEMA_VERSION = '6';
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
      const needle = String(filter.value).toLowerCase();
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
    return filter.operator === 'contains' ? value.includes(String(filter.value).toLowerCase()) : true;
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
  return aggregateMonthRows(spec, dataset, source, 'No product forecast matched this request.');
}

type MonthRow = { monthDate: Date } & Record<string, unknown>;

/** A measure computed per group as SUM(numerator) / SUM(denominator), whatever aggregation is requested. */
type RatioMeasures = Record<string, { numerator: string; denominator: string }>;

/** Aggregates rows already expanded to one row per month (forecast reports store a month map per line). */
function aggregateMonthRows(spec: AggregateSpec, dataset: CatalogDataset, source: MonthRow[], emptyWarning: string, ratios: RatioMeasures = {}): EngineResult {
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
  const measureKey = spec.measures[0]?.field;
  const ranked = dimension && spec.timeGrain
    ? new Set(Array.from(filtered.reduce((totals, row) => totals.set(String(row[dimension]), (totals.get(String(row[dimension])) || 0) + Number(row[measureKey] || 0)), new Map<string, number>()).entries()).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key]) => key))
    : null;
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
      const ratio = ratios[measure.field];
      if (ratio) {
        const denominator = items.reduce((total, item) => total + Number(item[ratio.denominator] || 0), 0);
        const numerator = items.reduce((total, item) => total + Number(item[ratio.numerator] || 0), 0);
        row[measure.field] = denominator ? numerator / denominator : null;
        return;
      }
      row[measure.field] = aggregateProductRevenue(items.map((item) => Number(item[measure.field] || 0)), measure.aggregation);
    });
    return row;
  }).sort((left, right) => String(left[PERIOD_KEY] || '').localeCompare(String(right[PERIOD_KEY] || '')) || (dimension ? String(left[dimension] || '').localeCompare(String(right[dimension] || '')) : 0));
  const limited = dimension && !spec.timeGrain ? rows.sort((left, right) => Number(right[spec.measures[0].field] || 0) - Number(left[spec.measures[0].field] || 0)).slice(0, limit) : rows;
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

async function runProductShipmentsSpec(spec: AggregateSpec, dataset: CatalogDataset, companyId: string): Promise<EngineResult> {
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
  const source = lines.map((line): MonthRow => ({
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
  return aggregateMonthRows(spec, dataset, source, 'No shipments matched this request.', {
    avgUnitPrice: { numerator: 'shippedValue', denominator: 'pricedQty' },
  });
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
  if (dataset.id in HUBSPOT_DATASET_KEYS) return runHubSpotSpec(spec as AggregateSpec, dataset, companyId);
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
  const catalog = await loadCompanyCatalog(companyId);
  const validation = validateSpec(input, catalog);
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
