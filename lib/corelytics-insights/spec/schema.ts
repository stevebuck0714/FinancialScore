import { z } from 'zod';

export const SPEC_VERSION = 1 as const;

const fieldKey = z.string().trim().min(1).max(80).regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Invalid field key');
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const visualizationTypeSchema = z.enum([
  'line',
  'multi_line',
  'bar',
  'grouped_bar',
  'stacked_bar',
  'combo',
  'pie',
  'table',
]);

export const aggregationSchema = z.enum(['sum', 'avg', 'min', 'max', 'count', 'count_distinct']);

export const measureSchema = z.object({
  field: fieldKey,
  aggregation: aggregationSchema,
  label: z.string().max(120).optional(),
  format: z.enum(['currency', 'unitCurrency', 'percent', 'number']).optional(),
  chartType: z.enum(['line', 'bar', 'pie', 'table']).optional(),
  axis: z.enum(['left', 'right']).optional(),
  stackGroup: z.string().max(40).optional(),
});

export const filterSchema = z.object({
  field: fieldKey,
  /** For `contains_any`: match the value in any of these fields. */
  fields: z.array(fieldKey).max(6).optional(),
  operator: z.enum(['eq', 'neq', 'contains', 'contains_any', 'gt', 'gte', 'lt', 'lte']),
  value: z.union([z.string().max(200), z.number()]),
});

export const dateRangeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('relative'),
    field: fieldKey.optional(),
    amount: z.number().int().min(1).max(120),
    unit: z.enum(['day', 'week', 'month', 'quarter', 'year']),
    /**
     * `latest_data`: the window ends at the newest row in the dataset (matches the
     * original Custom Reports behavior). `today`: ends today in EST.
     */
    anchor: z.enum(['latest_data', 'today']),
  }),
  z.object({
    type: z.literal('fixed'),
    field: fieldKey.optional(),
    start: ymd.optional(),
    end: ymd.optional(),
  }),
]);

export const sortSchema = z.object({
  field: fieldKey,
  direction: z.enum(['asc', 'desc']),
});

const baseSpec = {
  specVersion: z.literal(SPEC_VERSION),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  question: z.string().max(2000).optional(),
  dataset: fieldKey,
  filters: z.array(filterSchema).max(8).default([]),
  dateRange: dateRangeSchema.optional(),
  snapshotFrequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
  visualization: z.object({ type: visualizationTypeSchema }),
};

export const aggregateSpecSchema = z.object({
  ...baseSpec,
  mode: z.literal('aggregate'),
  measures: z.array(measureSchema).min(1).max(6),
  dimensions: z.array(fieldKey).max(1).default([]),
  timeGrain: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional(),
  sort: z.array(sortSchema).max(4).default([]),
  limit: z.number().int().min(1).max(5000).optional(),
});

export const detailSpecSchema = z.object({
  ...baseSpec,
  mode: z.literal('detail'),
  columns: z.array(fieldKey).min(1).max(16),
  sort: z.array(sortSchema).max(4).default([]),
  limit: z.number().int().min(1).max(500).optional(),
});

export const visualizationSpecSchema = z.discriminatedUnion('mode', [aggregateSpecSchema, detailSpecSchema]);

export type VisualizationSpec = z.infer<typeof visualizationSpecSchema>;
export type AggregateSpec = z.infer<typeof aggregateSpecSchema>;
export type DetailSpec = z.infer<typeof detailSpecSchema>;
export type SpecMeasure = z.infer<typeof measureSchema>;
export type SpecFilter = z.infer<typeof filterSchema>;
export type SpecDateRange = z.infer<typeof dateRangeSchema>;
export type SpecSort = z.infer<typeof sortSchema>;
