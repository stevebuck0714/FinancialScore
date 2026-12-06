import { createHash } from 'crypto';
import type { CatalogDataset } from '../catalog';
import type { VisualizationSpec } from './schema';
import { validateSpec } from './validate';

export const INSIGHT_SPEC_KEY = 'insightSpec';
export const INSIGHT_SPEC_SOURCE_KEY = 'insightSpecSource';
export const INSIGHT_EXPLANATION_KEY = 'insightExplanation';

/** Keys that do not change the data a report returns. */
const FINGERPRINT_IGNORED_KEYS = new Set([INSIGHT_SPEC_KEY, INSIGHT_SPEC_SOURCE_KEY, INSIGHT_EXPLANATION_KEY, 'title', 'description']);

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Identifies the Custom Reports config a saved spec was converted from. */
export function legacyConfigFingerprint(config: Record<string, unknown>): string {
  const relevant = Object.fromEntries(
    Object.entries(config || {}).filter(([key]) => !FINGERPRINT_IGNORED_KEYS.has(key))
  );
  return createHash('sha256').update(stableStringify(relevant)).digest('hex');
}

/**
 * Returns the stored spec while the source config is unchanged for reports converted
 * from the legacy builder. Reports authored by Insights treat the spec as canonical:
 * their compatibility fields may be reshaped by the legacy UI, but must never cause
 * a fallback to a renderer that cannot understand an Insights-only dataset.
 */
export function savedInsightSpec(config: unknown, catalog?: CatalogDataset[]): VisualizationSpec | null {
  if (!config || typeof config !== 'object') return null;
  const record = config as Record<string, unknown>;
  const stored = record[INSIGHT_SPEC_KEY];
  const source = record[INSIGHT_SPEC_SOURCE_KEY];
  if (!stored || typeof source !== 'string') return null;
  const generatedByInsights = record.generatedBy === 'corelytics-insights';
  if (!generatedByInsights && source !== legacyConfigFingerprint(record)) return null;
  const validation = validateSpec(stored, catalog);
  return validation.ok ? validation.spec : null;
}
