import type { AggregateSpec, SpecBlend, SpecCalculation, VisualizationSpec } from './schema';

export function specBlends(spec: VisualizationSpec): SpecBlend[] {
  return spec.mode === 'aggregate' ? spec.blends || [] : [];
}

export function specCalculations(spec: VisualizationSpec): SpecCalculation[] {
  return spec.mode === 'aggregate' ? spec.calculations || [] : [];
}

export function isBlendedSpec(spec: VisualizationSpec): spec is AggregateSpec {
  return specBlends(spec).length > 0 || specCalculations(spec).length > 0;
}

export function blendMeasureKey(measure: SpecBlend['measures'][number]): string {
  return measure.as || measure.field;
}

/** The single-dataset spec that fetches one blend, grouped by the chart's period and join field. */
export function blendSubSpec(spec: AggregateSpec, blend: SpecBlend, limit?: number): AggregateSpec {
  return {
    specVersion: spec.specVersion,
    title: spec.title,
    dataset: blend.dataset,
    mode: 'aggregate',
    measures: blend.measures.map(({ as: _as, ...measure }) => measure),
    dimensions: spec.dimensions.length ? [blend.joinOn || spec.dimensions[0]] : [],
    timeGrain: spec.timeGrain,
    filters: blend.filters,
    dateRange: blend.dateRange,
    visualization: { type: 'table' },
    sort: [],
    ...(limit ? { limit } : {}),
  };
}

/** Output keys produced by the main dataset (period, dimension, and its measures). */
export function primaryOutputKeys(spec: AggregateSpec): Set<string> {
  return new Set([...(spec.timeGrain ? ['period'] : []), ...spec.dimensions, ...spec.measures.map((measure) => measure.field)]);
}

/** The spec without blends, calculations, or sorts on their columns: what the main dataset runs. */
export function primarySpecOf(spec: AggregateSpec, limit?: number): AggregateSpec {
  const keys = primaryOutputKeys(spec);
  const { blends: _blends, calculations: _calculations, ...rest } = spec;
  return { ...rest, sort: spec.sort.filter((item) => keys.has(item.field)), ...(limit ? { limit } : {}) };
}
