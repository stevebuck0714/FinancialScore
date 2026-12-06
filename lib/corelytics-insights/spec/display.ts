import { getCatalogDataset, getCatalogField, type CatalogDataset } from '../catalog';
import type { EngineResult } from '../engine/types';
import { blendMeasureKey, specBlends, specCalculations } from './blend';
import type { SpecCalculation, SpecFilter, SpecMeasure, VisualizationSpec } from './schema';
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
function findDataset(catalog: CatalogDataset[] | undefined, id: string): CatalogDataset | undefined {
  return (catalog || []).find((item) => item.id === id) || getCatalogDataset(id);
}

export function specToReportConfig(spec: VisualizationSpec, dataset: CatalogDataset, question: string, catalog?: CatalogDataset[]): Record<string, unknown> {
  const toSeries = (source: CatalogDataset | undefined, key: string, measure: SpecMeasure) => {
    const field = source ? getCatalogField(source, measure.field) : undefined;
    return {
      field: key,
      label: measure.label || field?.label || measure.field,
      format: measure.format || field?.format || 'number',
      aggregation: measure.aggregation,
      ...(measure.chartType ? { chartType: measure.chartType } : {}),
      axis: measure.axis || 'left',
      ...(measure.stackGroup ? { stackGroup: measure.stackGroup } : {}),
    };
  };
  const series = spec.mode === 'aggregate'
    ? [
        ...spec.measures.map((measure) => toSeries(dataset, measure.field, measure)),
        ...specBlends(spec).flatMap((blend) => {
          const source = findDataset(catalog, blend.dataset);
          return blend.measures.map((measure) => toSeries(source, blendMeasureKey(measure), measure));
        }),
        ...specCalculations(spec).map((calculation) => ({
          field: calculation.key,
          label: calculation.label,
          format: calculation.format || 'number',
          aggregation: 'sum',
          ...(calculation.chartType ? { chartType: calculation.chartType } : {}),
          axis: calculation.axis || 'left',
          ...(calculation.stackGroup ? { stackGroup: calculation.stackGroup } : {}),
        })),
      ]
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

const CALCULATION_SYMBOLS: Record<SpecCalculation['operator'], string> = {
  add: '+',
  subtract: '−',
  multiply: '×',
  divide: '÷',
};

function describeFilter(dataset: CatalogDataset, filter: SpecFilter): string {
  const fields = filter.operator === 'contains_any' && filter.fields?.length
    ? filter.fields.map((key) => fieldLabel(dataset, key)).join(' or ')
    : fieldLabel(dataset, filter.field);
  return `${fields} ${OPERATOR_LABELS[filter.operator]} "${filter.value}"`;
}

export function describeSpec(spec: VisualizationSpec, dataset: CatalogDataset, result: EngineResult, catalog?: CatalogDataset[]): ShowYourWork {
  const range = result.meta.resolvedDateRange;
  const start = formatCalendarDate(range?.start || null);
  const end = formatCalendarDate(range?.end || null);
  const dateRange = start && end ? `${start} – ${end}` : start ? `From ${start}` : end ? `Through ${end}` : 'All available dates';
  const blends = specBlends(spec).map((blend) => ({ blend, source: findDataset(catalog, blend.dataset) }));
  const outputLabel = (key: string) => result.columns.find((column) => column.key === key)?.label || key;
  return {
    dataset: [dataset.label, ...blends.map(({ blend, source }) => source?.label || blend.dataset)].join(' + '),
    measures: spec.mode === 'aggregate'
      ? [
          ...spec.measures.map((measure) => `${AGGREGATION_LABELS[measure.aggregation] || measure.aggregation} of ${fieldLabel(dataset, measure.field)}`),
          ...blends.flatMap(({ blend, source }) => blend.measures.map((measure) => {
            const label = source ? fieldLabel(source, measure.field) : measure.field;
            const joinField = spec.mode === 'aggregate' && spec.dimensions[0] ? blend.joinOn || spec.dimensions[0] : null;
            const matchedOn = joinField
              ? (source ? fieldLabel(source, joinField) : joinField)
              : (spec.mode === 'aggregate' && spec.timeGrain ? GRAIN_LABELS[spec.timeGrain] : 'Month');
            return `${AGGREGATION_LABELS[measure.aggregation] || measure.aggregation} of ${label} (${source?.label || blend.dataset}, matched on ${matchedOn})`;
          })),
          ...specCalculations(spec).map((calculation) => {
            const right = typeof calculation.right === 'number' ? String(calculation.right) : outputLabel(calculation.right);
            return `${calculation.label} = ${outputLabel(calculation.left)} ${CALCULATION_SYMBOLS[calculation.operator]} ${right}`;
          }),
        ]
      : [],
    columns: spec.mode === 'detail'
      ? spec.columns.map((key) => fieldLabel(dataset, key))
      : (spec.attributes || []).map((key) => `${outputLabel(key)} (looked up by ${fieldLabel(dataset, spec.dimensions[0] || '')})`),
    groupedBy: spec.mode === 'aggregate' && spec.dimensions[0] ? fieldLabel(dataset, spec.dimensions[0]) : null,
    timeGrain: spec.mode === 'aggregate' && spec.timeGrain ? GRAIN_LABELS[spec.timeGrain] : null,
    filters: [
      ...spec.filters.map((filter) => describeFilter(dataset, filter)),
      ...blends.flatMap(({ blend, source }) => source ? blend.filters.map((filter) => `${source.label}: ${describeFilter(source, filter)}`) : []),
    ],
    dateRange,
    snapshotFrequency: result.meta.snapshotFrequency,
    rowCount: result.meta.rowCount,
    dataAsOf: result.meta.dataAsOf,
    warnings: result.meta.warnings,
  };
}
