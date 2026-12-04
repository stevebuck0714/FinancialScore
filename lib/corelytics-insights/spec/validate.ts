import { getCatalog, getCatalogField, type CatalogDataset } from '../catalog';
import { visualizationSpecSchema, type VisualizationSpec } from './schema';

export type SpecValidationResult =
  | { ok: true; spec: VisualizationSpec; dataset: CatalogDataset }
  | { ok: false; errors: string[] };

export function validateSpec(input: unknown, catalog: CatalogDataset[] = getCatalog()): SpecValidationResult {
  const parsed = visualizationSpecSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`),
    };
  }
  const spec = parsed.data;
  const dataset = catalog.find((item) => item.id === spec.dataset);
  if (!dataset) return { ok: false, errors: [`dataset: unknown dataset "${spec.dataset}"`] };

  const errors: string[] = [];
  const requireField = (path: string, key: string) => {
    const field = getCatalogField(dataset, key);
    if (!field) errors.push(`${path}: unknown field "${key}" in ${dataset.id}`);
    else if (field.sensitivity !== 'normal') errors.push(`${path}: "${key}" is not available in Insights`);
    return field;
  };

  spec.filters.forEach((filter, index) => {
    requireField(`filters.${index}.field`, filter.field);
    (filter.fields || []).forEach((key, fieldIndex) => requireField(`filters.${index}.fields.${fieldIndex}`, key));
  });

  if (spec.dateRange?.field) {
    const field = requireField('dateRange.field', spec.dateRange.field);
    if (field && field.type !== 'date') errors.push(`dateRange.field: "${field.key}" is not a date field`);
  } else if (spec.dateRange && !dataset.dateField) {
    errors.push(`dateRange: ${dataset.id} has no date field`);
  }

  if (spec.snapshotFrequency && !dataset.frequencyField) {
    errors.push(`snapshotFrequency: ${dataset.id} has no snapshot frequency`);
  }

  if (spec.mode === 'aggregate') {
    if (!dataset.supportsAggregate) errors.push(`mode: ${dataset.id} does not support aggregate charts`);
    if (new Set(spec.measures.map((measure) => measure.field)).size !== spec.measures.length) {
      errors.push('measures: each field can appear once');
    }
    spec.measures.forEach((measure, index) => {
      const field = requireField(`measures.${index}.field`, measure.field);
      if (field && !field.aggregations.includes(measure.aggregation)) {
        errors.push(`measures.${index}.aggregation: "${measure.aggregation}" is not allowed for ${field.key}`);
      }
    });
    spec.dimensions.forEach((key, index) => {
      const field = requireField(`dimensions.${index}`, key);
      if (field && field.role === 'measure') errors.push(`dimensions.${index}: "${key}" is a measure`);
      if (spec.measures.some((measure) => measure.field === key)) {
        errors.push(`dimensions.${index}: "${key}" is also used as a measure`);
      }
    });
    if (spec.timeGrain && !dataset.dateField) errors.push(`timeGrain: ${dataset.id} has no date field`);
    if (dataset.kind === 'financial') {
      if (spec.dimensions.length > 0) errors.push('dimensions: financial metrics are monthly totals only');
      if (spec.timeGrain && spec.timeGrain !== 'month') errors.push('timeGrain: financial metrics support month only');
    }
    if (spec.dimensions.length === 0 && !spec.timeGrain && dataset.kind !== 'financial') {
      errors.push('aggregate: add a dimension or a timeGrain');
    }
    const outputKeys = new Set([
      ...spec.measures.map((measure) => measure.field),
      ...spec.dimensions,
      ...(spec.timeGrain ? ['period'] : []),
    ]);
    spec.sort.forEach((item, index) => {
      if (!outputKeys.has(item.field)) errors.push(`sort.${index}.field: "${item.field}" is not in the chart output`);
    });
  } else {
    if (!dataset.supportsDetail) errors.push(`mode: ${dataset.id} does not support detail tables`);
    spec.columns.forEach((key, index) => requireField(`columns.${index}`, key));
    spec.sort.forEach((item, index) => requireField(`sort.${index}.field`, item.field));
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, spec, dataset };
}
