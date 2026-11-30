import type { CatalogDataset } from '../catalog';
import type { SpecDateRange, SpecFilter, VisualizationSpec } from '../spec/schema';
import { estTodayAnchor, resolveRelativeWindow, toYmd } from './dates';

const PRODUCT_DIMENSIONS = new Set(['itemName', 'sku', 'itemId']);

/**
 * Product-by-item charts on ProductSalesSnapshot depend on order-line revenue,
 * Platos Closet category facts, and company-scoped product display names. Those
 * paths run through the original Custom Reports builders until they are
 * expressed as catalog datasets.
 */
export function usesLegacyProductDimension(spec: VisualizationSpec, dataset: CatalogDataset): boolean {
  return (
    spec.mode === 'aggregate' &&
    dataset.table === 'ProductSalesSnapshot' &&
    !spec.timeGrain &&
    spec.dimensions.length === 1 &&
    PRODUCT_DIMENSIONS.has(spec.dimensions[0]) &&
    spec.measures.length === 1 &&
    (spec.measures[0].aggregation === 'sum' || spec.measures[0].aggregation === 'avg')
  );
}

export function usesLegacyBambooHr(dataset: CatalogDataset): boolean {
  return dataset.kind === 'bamboohr_roster' || dataset.kind === 'bamboohr_departments' || dataset.kind === 'bamboohr_hiring';
}

function legacyFilter(filter: SpecFilter) {
  const operator = filter.operator === 'eq'
    ? 'equals'
    : filter.operator === 'contains_any'
      ? 'containsany'
      : filter.operator;
  return {
    field: filter.field,
    fields: filter.operator === 'contains_any' ? filter.fields : undefined,
    operator,
    value: String(filter.value),
  };
}

function legacyDateRange(dateRange: SpecDateRange | undefined, dataset: CatalogDataset) {
  if (!dateRange) return undefined;
  const field = dateRange.field || dataset.dateField;
  if (dateRange.type === 'fixed') {
    return { field, startDate: dateRange.start, endDate: dateRange.end };
  }
  if (dateRange.anchor === 'latest_data') {
    return { field, preset: 'last', amount: dateRange.amount, unit: dateRange.unit };
  }
  const window = resolveRelativeWindow(dateRange.amount, dateRange.unit, estTodayAnchor());
  return { field, startDate: toYmd(window.start), endDate: toYmd(window.end) };
}

export function specToLegacyConfig(spec: VisualizationSpec, dataset: CatalogDataset, companyId: string) {
  const base = {
    companyId,
    dataset: dataset.id,
    title: spec.title,
    filters: spec.filters.map(legacyFilter),
    dateRange: legacyDateRange(spec.dateRange, dataset),
    frequency: spec.snapshotFrequency,
    sort: spec.sort,
    limit: spec.limit,
  };
  if (spec.mode === 'detail') {
    return { ...base, chartType: 'table', columns: spec.columns };
  }
  return {
    ...base,
    chartType: spec.visualization.type,
    dimension: spec.dimensions[0],
    series: spec.measures.map((measure) => ({
      field: measure.field,
      aggregation: measure.aggregation === 'avg' ? 'average' : measure.aggregation,
      label: measure.label,
      format: measure.format,
    })),
  };
}
