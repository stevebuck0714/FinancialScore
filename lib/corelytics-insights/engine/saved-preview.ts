import { FINANCIAL_DATASET_ID, getCatalogDataset } from '../catalog';
import { loadCompanyCatalog, loadCompanyCatalogDataset } from '../catalog/company';
import { loadFreshness } from './freshness';
import { savedInsightSpec } from '../spec/saved';
import { toLegacyPreviewPayload } from './legacy-payload';
import { runSpec } from './run';

/**
 * Builds the Custom Reports preview from the report's saved Insights spec.
 * Returns null when the report has no current spec or the engine fails, so the
 * caller falls back to the legacy preview.
 */
export async function buildSavedSpecPreview(companyId: string, config: unknown): Promise<Record<string, unknown> | null> {
  const catalog = await loadCompanyCatalog(companyId);
  const spec = savedInsightSpec(config, catalog);
  if (!spec) return null;
  const dataset = catalog.find((item) => item.id === spec.dataset);
  if (!dataset) return null;
  try {
    const result = await runSpec(companyId, spec);
    return {
      ...toLegacyPreviewPayload(spec, dataset, result),
      dataAsOf: result.meta.dataAsOf,
      warnings: result.meta.warnings,
    };
  } catch (error) {
    console.warn('[corelytics-insights] saved spec preview failed; using legacy preview', error);
    return null;
  }
}

/** When the data behind a legacy Custom Reports config was last loaded. */
export async function legacyConfigDataAsOf(companyId: string, config: unknown): Promise<string | null> {
  const record = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>;
  const dataset = await loadCompanyCatalogDataset(companyId, String(record.dataset || '')) || getCatalogDataset(FINANCIAL_DATASET_ID);
  if (!dataset) return null;
  try {
    return (await loadFreshness(dataset, companyId)).dataAsOf;
  } catch {
    return null;
  }
}
