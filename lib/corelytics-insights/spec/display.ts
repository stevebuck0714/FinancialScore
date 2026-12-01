import { getCatalogField, type CatalogDataset } from '../catalog';
import type { EngineResult } from '../engine/types';
import type { SpecFilter, VisualizationSpec } from './schema';
import { INSIGHT_SPEC_KEY, INSIGHT_SPEC_SOURCE_KEY, legacyConfigFingerprint } from './saved';

const AGGREGATION_LABELS: Record<string, string> = {
  sum: 'Sum',
  avg: 'Average',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count',
  count_distinct: 'Distinct count',
};

const OPERATOR_LABELS: Record<SpecFilter['operator'], string> = {
  eq: 'is',
  neq: 'is not',
  contains: 'contains',
  contains_any: 'contains',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
};

const GRAIN_LABELS: Record<string, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fieldLabel(dataset: CatalogDataset, key: string): string {
  return getCatalogField(dataset, key)?.label || key;
}

/** Formats a stored calendar date (YYYY-MM-DD) without shifting it through a time zone. */
function formatCalendarDate(value: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}

/**
 * The saved Custom Reports config for a spec: the display fields the existing
 * report UI reads, plus the spec and its fingerprint so previews use the engine.
 */
export function specToReportConfig(spec: VisualizationSpec, dataset: CatalogDataset, question: string): Record<string, unknown> {
  const series = spec.mode === 'aggregate'
    ? spec.measures.map((measure) => {
        const field = getCatalogField(dataset, measure.field);
        return {
          field: measure.field,
          label: measure.label || field?.label || measure.field,
          format: measure.format || field?.format || 'number',
          aggregation: measure.aggregation,
          ...(measure.chartType ? { chartType: measure.chartType } : {}),
          axis: measure.axis || 'left',
          ...(measure.stackGroup ? { stackGroup: measure.stackGroup } : {}),
        };
      })
    : [];
  const config: Record<string, unknown> = {
    title: spec.title,
    description: spec.description || '',
    chartType: spec.visualization.type,
    dataSource: dataset.kind === 'financial' ? 'monthlyFinancial' : 'operational',
    ...(dataset.kind === 'financial' ? {} : { dataset: spec.dataset }),
    series,
    sourcePrompt: question,
    aiReportRequest: question,
    generatedBy: 'corelytics-insights',
  };
  config[INSIGHT_SPEC_KEY] = spec;
  config[INSIGHT_SPEC_SOURCE_KEY] = legacyConfigFingerprint(config);
  return config;
}

export type ShowYourWork = {
  dataset: string;
  measures: string[];
  columns: string[];
  groupedBy: string | null;
  timeGrain: string | null;
  filters: string[];
  dateRange: string;
  snapshotFrequency: string | null;
  rowCount: number;
  dataAsOf: string | null;
  warnings: string[];
};

export function describeSpec(spec: VisualizationSpec, dataset: CatalogDataset, result: EngineResult): ShowYourWork {
  const range = result.meta.resolvedDateRange;
  const start = formatCalendarDate(range?.start || null);
  const end = formatCalendarDate(range?.end || null);
  const dateRange = start && end ? `${start} – ${end}` : start ? `From ${start}` : end ? `Through ${end}` : 'All available dates';
  return {
    dataset: dataset.label,
    measures: spec.mode === 'aggregate'
      ? spec.measures.map((measure) => `${AGGREGATION_LABELS[measure.aggregation] || measure.aggregation} of ${fieldLabel(dataset, measure.field)}`)
      : [],
    columns: spec.mode === 'detail' ? spec.columns.map((key) => fieldLabel(dataset, key)) : [],
    groupedBy: spec.mode === 'aggregate' && spec.dimensions[0] ? fieldLabel(dataset, spec.dimensions[0]) : null,
    timeGrain: spec.mode === 'aggregate' && spec.timeGrain ? GRAIN_LABELS[spec.timeGrain] : null,
    filters: spec.filters.map((filter) => {
      const fields = filter.operator === 'contains_any' && filter.fields?.length
        ? filter.fields.map((key) => fieldLabel(dataset, key)).join(' or ')
        : fieldLabel(dataset, filter.field);
      return `${fields} ${OPERATOR_LABELS[filter.operator]} "${filter.value}"`;
    }),
    dateRange,
    snapshotFrequency: result.meta.snapshotFrequency,
    rowCount: result.meta.rowCount,
    dataAsOf: result.meta.dataAsOf,
    warnings: result.meta.warnings,
  };
}
