import { getReportDataCatalog } from '@/lib/custom-reports/report-data-catalog';
import {
  getDatasetColumn,
  getReportDataset,
  normalizeDatasetColumns,
  normalizeDatasetLimit,
  normalizeDatasetSort,
  type ReportDataset,
  type ReportDatasetColumn,
} from '@/lib/custom-reports/report-datasets';
import {
  enhancePreviewConfig,
  getDatasetDimensionColumn,
  getRequestedFields,
  normalizeDatasetDateRange,
  normalizeDatasetFilters,
} from '@/lib/custom-reports/legacy-preview';
import { FINANCIAL_DATASET_ID, getCatalogDataset } from '../catalog';
import { SPEC_VERSION, visualizationTypeSchema, type SpecDateRange, type SpecFilter, type SpecMeasure, type VisualizationSpec } from './schema';
import { validateSpec } from './validate';

export type LegacyConversion =
  | { status: 'converted'; spec: VisualizationSpec }
  | { status: 'needs_review'; reason: string };

const DIMENSION_MAX_LIMIT = 50;
const DIMENSION_DEFAULT_LIMIT = 10;
const TIME_SERIES_LIMIT = 120;

function visualizationType(config: any): VisualizationSpec['visualization']['type'] {
  const normalized = String(config?.chartType || 'line').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const parsed = visualizationTypeSchema.safeParse(normalized);
  return parsed.success ? parsed.data : 'line';
}

function isNumericColumn(column: ReportDatasetColumn | undefined): column is ReportDatasetColumn {
  return Boolean(column && (column.type === 'number' || column.type === 'currency' || column.type === 'percent'));
}

function legacyAggregation(item: any, column: ReportDatasetColumn): 'sum' | 'avg' {
  const raw = String(item?.aggregation || (column.type === 'percent' ? 'average' : 'sum')).toLowerCase();
  return raw === 'average' || raw === 'avg' ? 'avg' : 'sum';
}

function legacyTypeFormat(type: string): SpecMeasure['format'] {
  if (type === 'currency') return 'currency';
  if (type === 'percent') return 'percent';
  return 'number';
}

const MEASURE_FORMATS = new Set(['currency', 'unitCurrency', 'percent', 'number']);

function measureFormat(raw: unknown, fallback: SpecMeasure['format']): SpecMeasure['format'] {
  const value = String(raw || '');
  return MEASURE_FORMATS.has(value) ? (value as SpecMeasure['format']) : fallback;
}

function seriesDisplay(item: any): Pick<SpecMeasure, 'chartType' | 'axis' | 'stackGroup'> {
  const chartType = ['line', 'bar', 'pie', 'table'].includes(String(item?.chartType)) ? item.chartType : undefined;
  return {
    chartType,
    axis: item?.axis === 'right' ? 'right' : item?.axis === 'left' ? 'left' : undefined,
    stackGroup: item?.stackGroup ? String(item.stackGroup).slice(0, 40) : undefined,
  };
}

function datasetMeasure(item: any, column: ReportDatasetColumn): SpecMeasure {
  return {
    field: column.key,
    aggregation: legacyAggregation(item, column),
    label: String(item?.label || column.label || column.key).slice(0, 120),
    format: measureFormat(item?.format, legacyTypeFormat(column.type)),
    ...seriesDisplay(item),
  };
}

function convertFilters(dataset: ReportDataset, rawFilters: unknown): SpecFilter[] {
  return normalizeDatasetFilters(dataset, Array.isArray(rawFilters) ? rawFilters : []).map((filter) => {
    if (filter.operator === 'containsany' && Array.isArray(filter.fields) && filter.fields.length > 0) {
      return { field: filter.field, fields: filter.fields, operator: 'contains_any', value: filter.value };
    }
    const operator = filter.operator === 'equals'
      ? 'eq'
      : filter.operator === 'gte' || filter.operator === 'lte'
        ? filter.operator
        : 'contains';
    return { field: filter.field, operator, value: filter.value };
  });
}

function toYmdString(value: unknown): string | undefined {
  if (!value) return undefined;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
}

function convertDatasetDateRange(dataset: ReportDataset, rawDateRange: any): SpecDateRange | undefined {
  if (!rawDateRange) return undefined;
  const field = getDatasetColumn(dataset, rawDateRange?.field)?.key || dataset.dateField;
  const start = toYmdString(rawDateRange?.startDate || rawDateRange?.start || rawDateRange?.from);
  const end = toYmdString(rawDateRange?.endDate || rawDateRange?.end || rawDateRange?.to);
  if (field && (start || end)) return { type: 'fixed', field, start, end };
  const relative = normalizeDatasetDateRange(dataset, rawDateRange);
  if (!relative) return undefined;
  return { type: 'relative', field: relative.field, amount: relative.amount, unit: relative.unit, anchor: 'latest_data' };
}

function snapshotFrequency(config: any): VisualizationSpec['snapshotFrequency'] {
  const requested = String(config?.frequency || config?.snapshotFrequency || '').trim().toLowerCase();
  return requested === 'daily' || requested === 'weekly' || requested === 'monthly' ? requested : undefined;
}

function presentation(config: any) {
  const question = String(config?.aiReportRequest || config?.sourcePrompt || config?.prompt || '').trim();
  return {
    specVersion: SPEC_VERSION,
    title: String(config?.title || '').trim().replace(/\s+/g, ' ').slice(0, 120) || 'Custom Report',
    description: config?.description ? String(config.description).slice(0, 500) : undefined,
    question: question ? question.slice(0, 2000) : undefined,
  };
}

function finalize(candidate: unknown): LegacyConversion {
  const validation = validateSpec(candidate);
  if ('errors' in validation) return { status: 'needs_review', reason: validation.errors.join('; ') };
  return { status: 'converted', spec: validation.spec };
}

function convertDatasetConfig(config: any, dataset: ReportDataset): LegacyConversion {
  const catalogDataset = getCatalogDataset(dataset.id);
  if (!catalogDataset) return { status: 'needs_review', reason: `Dataset ${dataset.id} is not in the catalog` };
  const base = {
    ...presentation(config),
    dataset: dataset.id,
    filters: convertFilters(dataset, config?.filters),
    dateRange: convertDatasetDateRange(dataset, config?.dateRange),
    snapshotFrequency: dataset.frequencyField ? snapshotFrequency(config) : undefined,
    visualization: { type: visualizationType(config) },
  };
  const series = Array.isArray(config?.series) ? config.series : [];

  const dimensionColumn = getDatasetDimensionColumn(dataset, config);
  const firstMetric = series
    .map((item: any) => ({ item, column: getDatasetColumn(dataset, item?.field) }))
    .find((entry: { column?: ReportDatasetColumn }) => isNumericColumn(entry.column));
  if (dimensionColumn && firstMetric) {
    if (catalogDataset.kind !== 'table') {
      return { status: 'needs_review', reason: `${dataset.id} does not support grouped charts (this report could not render before)` };
    }
    const measure = datasetMeasure(firstMetric.item, firstMetric.column as ReportDatasetColumn);
    const limit = Math.min(Math.max(Number(config?.limit) || DIMENSION_DEFAULT_LIMIT, 1), DIMENSION_MAX_LIMIT);
    return finalize({
      ...base,
      mode: 'aggregate',
      measures: [measure],
      dimensions: [dimensionColumn.key],
      sort: [{ field: measure.field, direction: 'desc' }],
      limit,
    });
  }

  if (String(config?.chartType || '').toLowerCase() === 'table') {
    return finalize({
      ...base,
      mode: 'detail',
      columns: normalizeDatasetColumns(dataset, Array.isArray(config?.columns) ? config.columns : []).map((column) => column.key),
      sort: normalizeDatasetSort(dataset, Array.isArray(config?.sort) ? config.sort : []),
      limit: normalizeDatasetLimit(dataset, config?.limit),
    });
  }

  const seen = new Set<string>();
  const measures = series
    .map((item: any) => ({ item, column: getDatasetColumn(dataset, item?.field) }))
    .filter((entry: { column?: ReportDatasetColumn }) => isNumericColumn(entry.column))
    .filter((entry: { column: ReportDatasetColumn }) => {
      if (seen.has(entry.column.key)) return false;
      seen.add(entry.column.key);
      return true;
    })
    .map((entry: { item: any; column: ReportDatasetColumn }) => datasetMeasure(entry.item, entry.column));
  if (measures.length === 0) return { status: 'needs_review', reason: 'No chartable metric fields for this dataset' };
  if (catalogDataset.kind !== 'table' || !dataset.dateField) {
    return { status: 'needs_review', reason: `${dataset.id} does not support trend charts (this report could not render before)` };
  }
  return finalize({
    ...base,
    mode: 'aggregate',
    measures,
    dimensions: [],
    timeGrain: 'month',
    sort: [],
    limit: TIME_SERIES_LIMIT,
  });
}

function convertFinancialConfig(config: any, sectorCategory: string | null): LegacyConversion {
  const fieldCatalog = getReportDataCatalog(sectorCategory);
  const fields = getRequestedFields(config, fieldCatalog);
  if (fields.length === 0) return { status: 'needs_review', reason: 'Report config has no supported series fields' };
  if (fields.some((field) => field.startsWith('op.'))) {
    return { status: 'needs_review', reason: 'Uses operational module fields that only run on mock data' };
  }
  const series = Array.isArray(config?.series) ? config.series : [];
  const measures: SpecMeasure[] = fields.map((field) => {
    const item = series.find((entry: any) => String(entry?.field || '').trim() === field);
    const meta = fieldCatalog.find((entry) => entry.field === field);
    return {
      field,
      aggregation: 'sum',
      label: String(item?.label || meta?.label || field).slice(0, 120),
      format: measureFormat(item?.format, meta?.format),
      ...seriesDisplay(item),
    };
  });
  const start = toYmdString(config?.dateRange?.startDate || config?.dateRange?.start || config?.dateRange?.from);
  const end = toYmdString(config?.dateRange?.endDate || config?.dateRange?.end || config?.dateRange?.to);
  return finalize({
    ...presentation(config),
    dataset: FINANCIAL_DATASET_ID,
    filters: [],
    dateRange: start || end ? { type: 'fixed', start, end } : undefined,
    visualization: { type: visualizationType(config) },
    mode: 'aggregate',
    measures,
    dimensions: [],
    timeGrain: 'month',
    sort: [],
  });
}

/**
 * Converts a saved Custom Reports config into a v1 spec that produces the same
 * preview. Filters and date ranges the old preview inferred from prompt text at
 * render time are frozen into the spec.
 */
export function convertLegacyConfig(config: any, sectorCategory: string | null): LegacyConversion {
  if (!config || typeof config !== 'object') return { status: 'needs_review', reason: 'Config is empty' };
  const enhanced = enhancePreviewConfig(config, getReportDataCatalog(sectorCategory));
  const dataset = getReportDataset(enhanced?.dataset || enhanced?.datasetId);
  if (dataset) return convertDatasetConfig(enhanced, dataset);
  return convertFinancialConfig(enhanced, sectorCategory);
}
